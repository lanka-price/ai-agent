import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "../../src/config/index.js";
import { searchAgriCorpus } from "../../src/graphs/farmer/agri-search.js";
import { archiveEmbeddingProvider } from "../../src/infrastructure/embeddings/provider.js";
import {
  CachedQueryEmbedder, COHERE_EMBED_URL, CohereEmbedder, createEmbedder, GeminiEmbedder, retryAfterMs, type Embedder,
} from "../../src/ingestion/embedder.js";
import { embeddingText, estimateReembed, reembedCorpus, type ProgressStore, type ReembedProgress } from "../../src/ingestion/reembed.js";
import { agriRepository, SupabaseAgriRepository, type PendingEmbeddingRow } from "../../src/repositories/supabase_agri_repository.js";

const vector = (value = 0.5) => Array.from({ length: 1024 }, () => value);

function ok(count: number): Response {
  return new Response(JSON.stringify({ embeddings: { float: Array.from({ length: count }, (_, i) => vector(i)) } }), { status: 200 });
}

function harness(responses: Array<(body: { texts: string[] }) => Response> = []) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: { model: string; texts: string[]; input_type: string; embedding_types: string[] } }> = [];
  const waits: number[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, headers: init.headers as Record<string, string>, body });
    const next = responses.shift();
    return next ? next(body) : ok(body.texts.length);
  }) as unknown as typeof fetch;
  const embedder = new CohereEmbedder("cohere-test", undefined, { fetch: fetcher, wait: async (ms) => { waits.push(ms); } });
  return { embedder, calls, waits };
}

const saved = { embeddingProvider: config.embeddingProvider, cohereApiKey: config.cohereApiKey, agriEmbeddingModel: config.agriEmbeddingModel };
afterEach(() => {
  Object.assign(config, saved);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("CohereEmbedder", () => {
  it("uses search_document for ingestion and search_query for queries", async () => {
    const { embedder, calls } = harness();
    const docs = await embedder.embedDocuments(["කෙසෙල් වගාව"]);
    const query = await embedder.embedQuery("කෙසෙල්");
    expect(calls.map((call) => call.body.input_type)).toEqual(["search_document", "search_query"]);
    expect(calls[0].url).toBe(COHERE_EMBED_URL);
    expect(calls[0].body).toMatchObject({ model: "embed-multilingual-v3.0", embedding_types: ["float"] });
    expect(docs[0]).toHaveLength(1024);
    expect(query).toHaveLength(1024);
  });

  it("splits documents into requests of at most 96 texts and keeps their order", async () => {
    const { embedder, calls } = harness();
    const texts = Array.from({ length: 193 }, (_, i) => `t${i}`);
    const out = await embedder.embedDocuments(texts);
    expect(calls.map((call) => call.body.texts.length)).toEqual([96, 96, 1]);
    expect(calls.flatMap((call) => call.body.texts)).toEqual(texts);
    expect(out).toHaveLength(193);
    expect(out[96][0]).toBe(0);
    expect(embedder.usage).toMatchObject({ requests: 3, texts: 193 });
  });

  it("sends nothing for no texts and caps a larger configured batch", async () => {
    const { embedder, calls } = harness();
    expect(await embedder.embedDocuments([])).toEqual([]);
    expect(calls).toHaveLength(0);
    const sizes: number[] = [];
    const capped = new CohereEmbedder("k", undefined, {
      batchSize: 500,
      fetch: (async (_url: string, init: RequestInit) => {
        const { texts } = JSON.parse(String(init.body));
        sizes.push(texts.length);
        return ok(texts.length);
      }) as unknown as typeof fetch,
    });
    await capped.embedDocuments(Array.from({ length: 100 }, () => "x"));
    expect(sizes).toEqual([96, 4]);
  });

  it("backs off exponentially on 429 and honours Retry-After", async () => {
    const limited = (headers: Record<string, string> = {}) => () => new Response('{"message":"rate limit"}', { status: 429, headers });
    const { embedder, calls, waits } = harness([limited(), limited(), limited({ "retry-after": "7" })]);
    await embedder.embedDocuments(["a"]);
    expect(waits).toEqual([2_000, 4_000, 7_000]);
    expect(calls).toHaveLength(4);
    expect(embedder.usage.texts).toBe(1);
  });

  it("parses Retry-After dates", () => {
    const now = Date.parse("2026-12-28T00:00:00Z");
    expect(retryAfterMs("Mon, 28 Dec 2026 00:00:05 GMT", now)).toBe(5_000);
    expect(retryAfterMs(null, now)).toBeUndefined();
  });

  it("stops after repeated 429s and on the monthly cap", async () => {
    const always = Array.from({ length: 10 }, () => () => new Response("{}", { status: 429 }));
    const { embedder, calls } = harness(always);
    await expect(embedder.embedDocuments(["a"])).rejects.toThrow("EMBEDDING_RATE_LIMITED");
    expect(calls).toHaveLength(6);
    const monthly = harness([() => new Response('{"message":"limited to 1000 API calls / month"}', { status: 429 })]);
    await expect(monthly.embedder.embedDocuments(["a"])).rejects.toThrow("EMBEDDING_DAILY_QUOTA");
    expect(monthly.calls).toHaveLength(1);
  });

  it("does not retry client errors or echo the key or request", async () => {
    const { embedder, calls } = harness([() => new Response('{"message":"bad secret-text cohere-test"}', { status: 400 })]);
    const error = await embedder.embedDocuments(["secret-text"]).catch((caught: Error) => caught);
    expect(calls).toHaveLength(1);
    expect((error as Error).message).toBe("EMBEDDING_FAILED: Cohere embed HTTP_400.");
  });

  it("rejects vectors of the wrong size", async () => {
    const { embedder } = harness([() => new Response(JSON.stringify({ embeddings: { float: [[1, 2]] } }), { status: 200 })]);
    await expect(embedder.embedDocuments(["a"])).rejects.toThrow("EMBEDDING_DIMENSION_MISMATCH");
  });
});

describe("embedding provider selection", () => {
  it("uses the Cohere key and model even when callers pass Gemini settings", async () => {
    Object.assign(config, { embeddingProvider: "cohere", cohereApiKey: "cohere-test", agriEmbeddingModel: "gemini-embedding-001" });
    const fetcher = vi.fn(async () => ok(1));
    vi.stubGlobal("fetch", fetcher);
    const embedder = createEmbedder({ apiKey: "gemini-key" });
    expect(embedder).toBeInstanceOf(CohereEmbedder);
    expect(embedder.model).toBe("embed-multilingual-v3.0");
    await embedder.embedDocuments(["a"]);
    const init = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer cohere-test");
    expect(archiveEmbeddingProvider()).toBe("google");
  });

  it("requires COHERE_API_KEY and keeps Gemini by default", () => {
    Object.assign(config, { embeddingProvider: "cohere", cohereApiKey: undefined });
    expect(() => createEmbedder({ apiKey: "gemini-key" })).toThrow("COHERE_API_KEY");
    Object.assign(config, { embeddingProvider: "google", agriEmbeddingModel: undefined });
    expect(createEmbedder({ apiKey: "gemini-key" })).toBeInstanceOf(GeminiEmbedder);
  });
});

describe("query path", () => {
  it("embeds repository queries with search_query", async () => {
    const { embedder, calls } = harness();
    const repo = new SupabaseAgriRepository(() => ({}) as SupabaseClient, () => embedder);
    expect(await repo.embedQuery("කෙසෙල් කුඩිත්තා")).toHaveLength(1024);
    expect(calls[0].body).toMatchObject({ input_type: "search_query", texts: ["කෙසෙල් කුඩිත්තා"] });
  });

  it("agri search matches with the repository's query embedding", async () => {
    const query = vector();
    const embed = vi.spyOn(agriRepository, "embedQuery").mockResolvedValue(query);
    const match = vi.spyOn(agriRepository, "matchDocuments").mockResolvedValue([]);
    await searchAgriCorpus("how to store grain", undefined, undefined);
    expect(embed).toHaveBeenCalledWith("how to store grain");
    expect(match.mock.calls[0][0]).toBe(query);
  });

  it("caches query embeddings briefly and never caches failures", async () => {
    let now = 0;
    const embedQuery = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue([1]);
    const cached = new CachedQueryEmbedder({ embedQuery } as unknown as Embedder, 1_000, 10, () => now);
    await expect(cached.embedQuery("q")).rejects.toThrow("down");
    await cached.embedQuery("q");
    await cached.embedQuery("q");
    expect(embedQuery).toHaveBeenCalledTimes(2);
    now = 1_000;
    await cached.embedQuery("q");
    expect(embedQuery).toHaveBeenCalledTimes(3);
  });

  it("writes Gemini vectors to embedding_gemini after the migration", async () => {
    const writes: Array<Record<string, unknown>> = [];
    const client = {
      from: () => ({
        upsert: (rows: Array<Record<string, unknown>>) => {
          writes.push(rows[0]);
          return { select: async () => ("embedding" in rows[0]
            ? { data: null, error: { message: "expected 1024 dimensions, not 768" } }
            : { data: [{ id: 1 }], error: null }) };
        },
      }),
    } as unknown as SupabaseClient;
    const repo = new SupabaseAgriRepository(() => client);
    const row = { content: "c", metadata: { source_url: "u" } as never, embedding: Array.from({ length: 768 }, () => 0) };
    expect(await repo.insertRows([row])).toBe(1);
    expect(await repo.insertRows([row])).toBe(1);
    expect(writes.map((write) => ("embedding_gemini" in write ? "gemini" : "embedding"))).toEqual(["embedding", "gemini", "gemini"]);
  });
});

describe("reembedCorpus", () => {
  function corpus(size: number) {
    const rows = Array.from({ length: size }, (_, i) => ({ id: i + 1, content: `c${i + 1}`, docTitle: "Guide", docType: "guide", done: false }));
    const repo = {
      assertCohereSchema: async () => undefined,
      countRows: async (pending = false) => rows.filter((row) => !pending || !row.done).length,
      pendingEmbeddingRows: async (after: number, limit: number): Promise<PendingEmbeddingRow[]> =>
        rows.filter((row) => !row.done && row.id > after).slice(0, limit),
      setEmbeddings: async (items: Array<{ id: number }>) => {
        for (const item of items) rows[item.id - 1].done = true;
        return items.length;
      },
    };
    let progress: ReembedProgress | undefined;
    const store: ProgressStore = { load: async () => progress, save: async (next) => { progress = next; } };
    return { rows, repo, store, progress: () => progress };
  }

  it("stops on a rate limit and resumes after the last processed id", async () => {
    const { repo, store, progress } = corpus(200);
    const first = harness([(body) => ok(body.texts.length), () => new Response("limited per month", { status: 429 })]);
    const stopped = await reembedCorpus(repo, first.embedder, store);
    expect(stopped).toMatchObject({ embedded: 96, lastId: 96, remaining: 104 });
    expect(stopped.failures).toHaveLength(1);
    expect(progress()?.lastId).toBe(96);

    const second = harness();
    const resumed = await reembedCorpus(repo, second.embedder, store);
    expect(second.calls[0].body.texts[0]).toBe("Guide\nc97");
    expect(second.calls.every((call) => call.body.input_type === "search_document")).toBe(true);
    expect(resumed).toMatchObject({ embedded: 104, remaining: 0, failures: [] });

    const third = harness();
    expect((await reembedCorpus(repo, third.embedder, store)).embedded).toBe(0);
    expect(third.calls).toHaveLength(0);
  });

  it("embeds disaster warnings as stored and estimates trial usage", () => {
    expect(embeddingText({ id: 1, content: "flood", docTitle: "Bulletin", docType: "disaster_warning" })).toBe("flood");
    expect(estimateReembed(3_600)).toMatchObject({ requests: 38, minimumMinutes: 2 });
  });

  it("migration keeps the Gemini vectors and leaves price tables alone", () => {
    const sql = readFileSync(new URL("../../docs/sql/73_embedding_cohere.sql", import.meta.url), "utf8");
    expect(sql).toMatch(/\bbegin\s*;[\s\S]*\bcommit\s*;/i);
    expect(sql).toContain("rename column embedding to embedding_gemini");
    expect(sql).toContain("embedding extensions.vector(1024)");
    expect(sql).toContain("using hnsw (embedding extensions.vector_cosine_ops)");
    expect(sql).not.toMatch(/drop column|drop table|\bprice\b/i);
  });
});
