import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { isDailyQuotaError, type Embedder } from "../../src/ingestion/embedder.js";
import { PoliteCrawler } from "../../src/ingestion/crawler.js";
import { runSource, type SourceDefinition } from "../../src/ingestion/pipeline.js";
import { SupabaseAgriWriter } from "../../src/ingestion/supabaseWriter.js";
import type { EventChunk, ParsedAgriDocument } from "../../src/ingestion/types.js";
import {
  agriContentHash, SupabaseAgriRepository, type NewAgriRow, type StoredAgriRow,
} from "../../src/repositories/supabase_agri_repository.js";

/** In-memory agri_documents with the same (content_hash, source_url) uniqueness as Postgres. */
class MemoryRepository {
  public rows: Array<StoredAgriRow & { content: string }> = [];
  public uploads: string[] = [];
  private nextId = 1;

  async rowsForSource(url: string) {
    return this.rows.filter((row) => row.metadata.source_url === url);
  }
  async hasSource(url: string) {
    return this.rows.some((row) => row.metadata.source_url === url);
  }
  async insertRows(rows: NewAgriRow[]) {
    let inserted = 0;
    for (const row of rows) {
      const hash = agriContentHash(row.content);
      if (this.rows.some((stored) => stored.contentHash === hash && stored.metadata.source_url === row.metadata.source_url)) continue;
      this.rows.push({ id: this.nextId++, contentHash: hash, content: row.content, metadata: row.metadata });
      inserted += 1;
    }
    return inserted;
  }
  async deleteIds(ids: number[]) {
    this.rows = this.rows.filter((row) => !ids.includes(row.id));
    return ids.length;
  }
  public metadataUpdates = 0;
  async updateMetadata(id: number, metadata: StoredAgriRow["metadata"]) {
    this.metadataUpdates += 1;
    this.rows = this.rows.map((row) => (row.id === id ? { ...row, metadata } : row));
  }
  async rowsForEvent(key: string) {
    return this.rows.filter((row) => row.metadata.event_key === key);
  }
  async expiredWarningIds(before: string) {
    return this.rows.filter((row) => row.metadata.doc_type === "disaster_warning" && (row.metadata.valid_until ?? "9") < before).map((row) => row.id);
  }
  public states: unknown[] = [];
  async getState() {
    return undefined;
  }
  async saveState(state: unknown) {
    this.states.push(state);
  }
  async uploadImage(path: string) {
    this.uploads.push(path);
    return `https://example.supabase.co/storage/v1/object/public/agri-images/${path}`;
  }
}

function fakeEmbedder(): Embedder & { calls: number } {
  const embedder = {
    provider: "fake", model: "fake", dimensions: 3, calls: 0,
    async embedDocuments(texts: string[]) {
      embedder.calls += texts.length;
      return texts.map(() => [1, 0, 0]);
    },
    async embedQuery() {
      return [1, 0, 0];
    },
  };
  return embedder;
}

/** A 200x200 PNG header padded past the 20 KB minimum. */
function png(): Uint8Array {
  const bytes = new Uint8Array(30 * 1024);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 200, 0, 0, 0, 200]);
  return bytes;
}

const paragraph = (topic: string) => Array.from({ length: 12 }, (_, i) => `${topic} step ${i} tells the farmer what to do this week in the field.`).join(" ");

function guide(text = paragraph("Weevil")): ParsedAgriDocument {
  return {
    url: "https://slgap.doa.gov.lk/files/Banana%20Guide.pdf",
    title: "කෙසෙල් වගා මාර්ගෝපදේශය",
    language: "si",
    publishedDate: "2025-06-01",
    sections: [{ heading: "Pest control", text, page: 4 }, { heading: "Harvest", text: paragraph("Harvest"), page: 5 }],
    images: [{ sourceUrl: "https://slgap.doa.gov.lk/img/weevil.png", bytes: png(), page: 4, caption: "රූපය 3. කෙසෙල් ගොබ ගුල්ලා" }],
    quality: "ok",
    warnings: [],
  };
}

const defaults = { source_name: "DOA SL-GAP", crop: "banana", district: null, doc_type: "guide" as const };

describe("SupabaseAgriWriter documents", () => {
  it("stores chunks with full metadata and images under {source}/{slug}/{n}.{ext}", async () => {
    const repo = new MemoryRepository();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, fakeEmbedder());
    const stats = await writer.writeDocument("slgap", guide(), defaults);
    expect(stats.inserted).toBe(stats.chunks);
    expect(stats.images).toBe(1);
    expect(repo.uploads[0]).toMatch(/^slgap\/banana-guide-[0-9a-f]{6}\/1\.png$/);
    const meta = repo.rows[0].metadata;
    expect(meta).toMatchObject({
      source_name: "DOA SL-GAP", source_url: guide().url, doc_title: "කෙසෙල් වගා මාර්ගෝපදේශය", crop: "banana",
      district: null, language: "si", published_date: "2025-06-01", doc_type: "guide", page: 4, quality: "ok",
    });
    expect(meta.image_urls).toEqual([expect.stringContaining("/agri-images/slgap/")]);
    const harvest = repo.rows.find((row) => row.metadata.page === 5)!;
    expect(harvest.metadata.image_urls).toEqual([]);
  });

  it("creates no duplicates and no new embeddings when the same document is ingested again", async () => {
    const repo = new MemoryRepository();
    const embedder = fakeEmbedder();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, embedder);
    const first = await writer.writeDocument("slgap", guide(), defaults);
    const calls = embedder.calls;
    const second = await writer.writeDocument("slgap", guide(), defaults);
    expect(second).toMatchObject({ inserted: 0, unchanged: first.chunks, deleted: 0 });
    expect(embedder.calls).toBe(calls);
    expect(repo.rows).toHaveLength(first.chunks);
  });

  it("replaces only the chunks that changed", async () => {
    const repo = new MemoryRepository();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, fakeEmbedder());
    const first = await writer.writeDocument("slgap", guide(), defaults);
    const second = await writer.writeDocument("slgap", guide(paragraph("Thrips")), defaults);
    expect(second.inserted).toBeGreaterThan(0);
    expect(second.deleted).toBe(second.inserted);
    expect(second.unchanged).toBe(first.chunks - second.inserted);
    expect(repo.rows.some((row) => row.content.includes("Weevil"))).toBe(false);
  });

  it("links newly kept pictures to unchanged chunks without embedding them again, once", async () => {
    const repo = new MemoryRepository();
    const embedder = fakeEmbedder();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, embedder);
    const first = await writer.writeDocument("slgap", { ...guide(), images: [] }, defaults);
    expect(repo.rows.every((row) => row.metadata.image_urls.length === 0)).toBe(true);
    const calls = embedder.calls;

    const second = await writer.writeDocument("slgap", guide(), defaults);
    expect(second).toMatchObject({ inserted: 0, unchanged: first.chunks, images: 1, relinked: first.chunks });
    expect(embedder.calls).toBe(calls);
    const pest = repo.rows.find((row) => row.metadata.page === 4)!;
    expect(pest.metadata.image_urls).toEqual([expect.stringMatching(/\/agri-images\/slgap\/.+\/1\.png\?v=[0-9a-f]{12}$/)]);
    expect(pest.metadata.image_sources).toEqual(["https://slgap.doa.gov.lk/img/weevil.png"]);
    expect(pest.metadata.image_topics).toEqual(["weevil"]);
    expect(repo.rows.find((row) => row.metadata.page === 5)!.metadata.image_urls).toEqual([]);

    const uploads = repo.uploads.length;
    const updates = repo.metadataUpdates;
    const third = await writer.writeDocument("slgap", guide(), defaults);
    expect(third).toMatchObject({ inserted: 0, images: 0 });
    expect(third.relinked).toBeUndefined();
    expect(repo.uploads).toHaveLength(uploads);
    expect(repo.metadataUpdates).toBe(updates);
  });

  it("drops the old links when a document no longer has any usable picture", async () => {
    const repo = new MemoryRepository();
    const embedder = fakeEmbedder();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, embedder);
    await writer.writeDocument("slgap", guide(), defaults);
    expect(repo.rows.some((row) => row.metadata.image_urls.length)).toBe(true);
    const calls = embedder.calls;
    const stats = await writer.writeDocument("slgap", { ...guide(), images: [] }, defaults);
    expect(stats.inserted).toBe(0);
    expect(embedder.calls).toBe(calls);
    expect(repo.rows.every((row) => !row.metadata.image_urls.length && !row.metadata.image_topics && !row.metadata.image_sources)).toBe(true);
    const again = await writer.writeDocument("slgap", { ...guide(), images: [] }, defaults);
    expect(again.relinked).toBeUndefined();
  });

  it("links a picture only to chunks about the pest its caption names", async () => {
    const repo = new MemoryRepository();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, fakeEmbedder());
    const aphids = Array.from({ length: 12 }, (_, i) => `කුඩිත්තන් පාලනය පියවර ${i}: පත්‍ර මුල බලා කෘමි නාශකය යොදන්න.`).join(" ");
    const planting = Array.from({ length: 12 }, (_, i) => `පැළ සිටුවීම පියවර ${i}: වළ හාරා කොම්පෝස්ට් යොදන්න.`).join(" ");
    const doc: ParsedAgriDocument = {
      ...guide(),
      sections: [{ heading: "කුඩිත්තා", text: aphids, page: 4 }, { heading: "සිටුවීම", text: planting, page: 4 }],
      images: [
        { sourceUrl: "https://slgap.doa.gov.lk/a.pdf#page=4", bytes: png(), page: 4, caption: "රූපය 20. කෙසෙල් ගොබ ගුල්ලා" },
        { sourceUrl: "https://slgap.doa.gov.lk/a.pdf#page=4", bytes: png(), page: 4, caption: "රූපය 21. කෙසෙල් කුඩිත්තා ජනපදය" },
        { sourceUrl: "https://slgap.doa.gov.lk/a.pdf#page=4", bytes: png(), page: 4, caption: "රූපය 22. පටක රෝපිත පැළ" },
      ],
    };
    await writer.writeDocument("slgap", doc, defaults);
    const aphidRow = repo.rows.find((row) => row.content.includes("කුඩිත්තන්"))!;
    const plantingRow = repo.rows.find((row) => row.content.includes("පැළ සිටුවීම"))!;
    expect(aphidRow.metadata.image_urls).toEqual([expect.stringContaining("/2.png")]);
    expect(aphidRow.metadata.image_topics).toEqual(["aphid"]);
    expect(plantingRow.metadata.image_urls).toEqual([expect.stringContaining("/3.png")]);
    expect(plantingRow.metadata.image_topics).toEqual([""]);
  });
});

function warning(key: string, issued: string, content: string, validUntil = "2099-01-01T00:00:00.000Z"): EventChunk {
  return { content, metadata: { event_key: key, event_type: "landslide_warning", issued_at: issued, valid_until: validUntil, district: "Badulla" } };
}

describe("SupabaseAgriWriter disaster events", () => {
  const eventDefaults = { source_name: "NBRO via DMC", crop: null, district: null, doc_title: "Landslide warning", source_url: "https://www.dmc.gov.lk/l.pdf" };

  it("keeps one live row per event and lets a newer bulletin replace it", async () => {
    const repo = new MemoryRepository();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, fakeEmbedder());
    await writer.writeEvents([warning("landslide:badulla", "2026-12-19T10:00:00.000Z", "Level 1 for Badulla")], eventDefaults);
    const stats = await writer.writeEvents([warning("landslide:badulla", "2026-12-20T10:00:00.000Z", "Level 2 for Badulla")], eventDefaults);
    expect(stats).toMatchObject({ inserted: 1, deleted: 1 });
    expect(repo.rows.map((row) => row.content)).toEqual(["Level 2 for Badulla"]);
    expect(repo.rows[0].metadata).toMatchObject({ doc_type: "disaster_warning", district: "Badulla", published_date: "2026-12-20" });
  });

  it("ignores an older or identical bulletin", async () => {
    const repo = new MemoryRepository();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, fakeEmbedder());
    await writer.writeEvents([warning("landslide:badulla", "2026-12-20T10:00:00.000Z", "Level 2 for Badulla")], eventDefaults);
    const older = await writer.writeEvents([warning("landslide:badulla", "2026-12-18T10:00:00.000Z", "Level 1 for Badulla")], eventDefaults);
    const same = await writer.writeEvents([warning("landslide:badulla", "2026-12-20T10:00:00.000Z", "Level 2 for Badulla")], eventDefaults);
    expect(older).toMatchObject({ inserted: 0, unchanged: 1 });
    expect(same).toMatchObject({ inserted: 0, unchanged: 1 });
    expect(repo.rows).toHaveLength(1);
  });

  it("drops warnings that expired more than two days ago", async () => {
    const repo = new MemoryRepository();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, fakeEmbedder());
    await writer.writeEvents([warning("landslide:kegalle", "2020-01-01T00:00:00.000Z", "Old Kegalle warning", "2020-01-02T00:00:00.000Z")], eventDefaults);
    expect(repo.rows).toHaveLength(0);
  });
});

function mockClient() {
  const rpc = vi.fn().mockResolvedValue({
    data: [{ id: "7", content: "Banana weevil control", metadata: { crop: "banana", image_urls: ["https://x/1.png"] }, similarity: 0.8, lexical_rank: 0.2, score: 0.62 }],
    error: null,
  });
  const upserts: Array<{ rows: unknown[]; options: unknown }> = [];
  const from = vi.fn(() => ({
    upsert: (rows: unknown[], options: unknown) => {
      upserts.push({ rows, options });
      return { select: async () => ({ data: rows.map((_, i) => ({ id: i })), error: null }) };
    },
  }));
  const upload = vi.fn().mockResolvedValue({ error: null });
  const storage = { from: vi.fn(() => ({ upload, getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn/${path}` } }) })) };
  return { client: { rpc, from, storage } as unknown as SupabaseClient, rpc, upserts, upload };
}

describe("SupabaseAgriRepository", () => {
  it("calls match_documents with the embedding, text and only non-empty filters", async () => {
    const { client, rpc } = mockClient();
    const repo = new SupabaseAgriRepository(() => client);
    const hits = await repo.matchDocuments([0.1, 0.2], "කෙසෙල් පළිබෝධ", 5, {
      crop: "banana", district: "Badulla", doc_type: "disaster_warning", language: "si", published_after: "2026-12-13",
    });
    expect(rpc).toHaveBeenCalledWith("match_documents", {
      query_embedding: "[0.1,0.2]",
      query_text: "කෙසෙල් පළිබෝධ",
      match_count: 5,
      filter: { crop: "banana", district: "Badulla", doc_type: "disaster_warning", language: "si", published_after: "2026-12-13" },
    });
    expect(hits).toEqual([{ id: 7, content: "Banana weevil control", metadata: { crop: "banana", image_urls: ["https://x/1.png"] }, similarity: 0.8, lexicalRank: 0.2, score: 0.62 }]);
  });

  it("retries match_documents once after a statement timeout", async () => {
    const { client, rpc } = mockClient();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
    const repo = new SupabaseAgriRepository(() => client);
    const hits = await repo.matchDocuments([0.1, 0.2], "මිරිස් වගාව", 8, {});
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(hits).toHaveLength(1);
  });

  it("gives up after a second statement timeout", async () => {
    const { client, rpc } = mockClient();
    const timeout = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
    rpc.mockResolvedValueOnce(timeout).mockResolvedValueOnce(timeout);
    const repo = new SupabaseAgriRepository(() => client);
    await expect(repo.matchDocuments([0.1, 0.2], "මිරිස් වගාව", 8, {})).rejects.toThrow(/AGRI_MATCH_FAILED/);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("inserts in batches of 100 and ignores rows that already exist", async () => {
    const { client, upserts } = mockClient();
    const repo = new SupabaseAgriRepository(() => client);
    const rows = Array.from({ length: 250 }, (_, i) => ({ content: `c${i}`, metadata: { source_url: "u" } as never, embedding: [i] }));
    expect(await repo.insertRows(rows)).toBe(250);
    expect(upserts.map((call) => call.rows.length)).toEqual([100, 100, 50]);
    expect(upserts[0].options).toEqual({ onConflict: "content_hash,source_url", ignoreDuplicates: true });
  });

  it("uploads images with upsert so reruns keep the same public URL", async () => {
    const { client, upload } = mockClient();
    const repo = new SupabaseAgriRepository(() => client);
    const url = await repo.uploadImage("slgap/banana-guide-abc123/1.png", new Uint8Array([1]), "image/png");
    expect(url).toBe("https://cdn/slgap/banana-guide-abc123/1.png");
    expect(upload).toHaveBeenCalledWith("slgap/banana-guide-abc123/1.png", expect.any(Uint8Array), expect.objectContaining({ upsert: true, contentType: "image/png" }));
  });
});

describe("daily embedding quota", () => {
  const quotaError = new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"quotaId":"EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier"}]}}');

  it("is told apart from a per-minute limit", () => {
    expect(isDailyQuotaError(quotaError)).toBe(true);
    expect(isDailyQuotaError(new Error('429 RESOURCE_EXHAUSTED "quotaId":"EmbedContentRequestsPerMinutePerProject"'))).toBe(false);
  });

  it("stops the source after the first document instead of failing every remaining one", async () => {
    const repo = new MemoryRepository();
    const embedder = { ...fakeEmbedder(), embedDocuments: vi.fn().mockRejectedValue(new Error("EMBEDDING_DAILY_QUOTA: EmbedContentRequestsPerDay exhausted")) };
    const source: SourceDefinition = {
      key: "test", label: "test", cadence: "weekly",
      discover: async () => [1, 2, 3].map((n) => ({
        url: `https://example.org/${n}`, title: `Doc ${n}`, format: "custom" as const, docType: "guide" as const, sourceName: "Test",
        load: async () => ({ ...guide(), url: `https://example.org/${n}`, images: [] }),
      })),
    };
    const result = await runSource(source, { crawler: new PoliteCrawler(), refresh: true, ocr: false, images: false, dryRun: false, log: () => undefined }, repo as unknown as SupabaseAgriRepository, embedder);
    expect(result).toMatchObject({ processed: 0, failed: 1, stopped: "EMBEDDING_DAILY_QUOTA" });
    expect(embedder.embedDocuments).toHaveBeenCalledOnce();
    expect(repo.states).toHaveLength(1);
  });

  it("skips institute-guides HTTP 404s so the run can record success", async () => {
    const repo = new MemoryRepository();
    const source: SourceDefinition = {
      key: "institute-guides", label: "institutes", cadence: "weekly",
      discover: async () => [
        {
          url: "https://dea.gov.lk/technicalbooks/Coffee.pdf", title: "Coffee", format: "custom" as const, docType: "guide" as const, sourceName: "DEA",
          load: async () => { throw new Error("HTTP_404"); },
        },
        {
          url: "https://example.org/1", title: "Doc 1", format: "custom" as const, docType: "guide" as const, sourceName: "Test",
          load: async () => ({ ...guide(), url: "https://example.org/1", images: [] }),
        },
      ],
    };
    const result = await runSource(source, { crawler: new PoliteCrawler(), refresh: true, ocr: false, images: false, dryRun: false, log: () => undefined }, repo as unknown as SupabaseAgriRepository, fakeEmbedder());
    expect(result).toMatchObject({ processed: 1, skipped: 1, failed: 0, errors: [] });
    expect((repo.states[0] as { lastSuccessAt?: string }).lastSuccessAt).toBeTruthy();
  });

  it("records the embedding requests and texts each source used, in the result and the saved state", async () => {
    const repo = new MemoryRepository();
    const base = fakeEmbedder();
    const usage = { requests: 4, texts: 50, tokens: 900 };
    const embedder: Embedder = {
      ...base, usage,
      async embedDocuments(texts: string[]) {
        usage.requests += 1;
        usage.texts += texts.length;
        usage.tokens += texts.length * 10;
        return base.embedDocuments(texts);
      },
    };
    const source: SourceDefinition = {
      key: "test", label: "test", cadence: "weekly",
      discover: async () => [{ url: "https://example.org/1", title: "Doc 1", format: "custom" as const, docType: "guide" as const, sourceName: "Test",
        load: async () => ({ ...guide(), url: "https://example.org/1", images: [] }) }],
    };
    const result = await runSource(source, { crawler: new PoliteCrawler(), refresh: true, ocr: false, images: false, dryRun: false, log: () => undefined }, repo as unknown as SupabaseAgriRepository, embedder);
    expect(result.embedding).toEqual({ requests: usage.requests - 4, texts: usage.texts - 50, tokens: usage.tokens - 900 });
    expect(result.embedding!.texts).toBe(result.totals.inserted);
    expect((repo.states[0] as { lastStats: { embedding: unknown } }).lastStats.embedding).toEqual(result.embedding);
  });

  it("stops before embedding when the remaining daily budget is smaller than the next document, and keeps earlier rows", async () => {
    const repo = new MemoryRepository();
    const embedder = fakeEmbedder();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, embedder);
    await writer.writeDocument("slgap", guide(), defaults);
    const kept = repo.rows.length;
    const calls = embedder.calls;
    const source: SourceDefinition = {
      key: "test", label: "test", cadence: "weekly",
      discover: async () => [{
        url: "https://example.org/next", title: "Next", format: "custom" as const, docType: "guide" as const, sourceName: "Test",
        load: async () => ({ ...guide(), url: "https://example.org/next", images: [] }),
      }],
    };
    const result = await runSource(source, {
      crawler: new PoliteCrawler(), refresh: true, ocr: false, images: false, dryRun: false, embeddingTextLimit: 1, log: () => undefined,
    }, repo as unknown as SupabaseAgriRepository, embedder);
    expect(result.stopped).toBe("EMBEDDING_DAILY_QUOTA_GUARD");
    expect(embedder.calls).toBe(calls);
    expect(repo.rows).toHaveLength(kept);
  });

  it("does not embed a disaster bulletin that would exceed the remaining daily budget", async () => {
    const repo = new MemoryRepository();
    const embedder = fakeEmbedder();
    const writer = new SupabaseAgriWriter(repo as unknown as SupabaseAgriRepository, embedder, {
      allowEmbeddings: (count) => count <= 0,
    });
    await expect(writer.writeEvents(
      [warning("landslide:badulla", "2026-12-20T10:00:00.000Z", "Level 2 for Badulla")],
      { source_name: "NBRO", crop: null, district: null, doc_title: "Warning", source_url: "https://example.org/warning" },
    )).rejects.toThrow(/EMBEDDING_DAILY_QUOTA_GUARD/);
    expect(embedder.calls).toBe(0);
    expect(repo.rows).toHaveLength(0);
  });
});
