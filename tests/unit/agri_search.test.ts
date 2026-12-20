import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgriSearchDeps } from "../../src/graphs/farmer/agri-search.js";
import { imageUrlsIn } from "../../src/graphs/farmer/presentation.js";
import type { RetrievalNeed } from "../../src/graphs/farmer/relevance.js";
import { DEFAULT_BUDGETS, type ToolContext } from "../../src/graphs/farmer/types.js";
import type { AgriMatch } from "../../src/repositories/supabase_agri_repository.js";

const mocks = vi.hoisted(() => ({ corpus: vi.fn(), ragSearch: vi.fn() }));

vi.mock("../../src/graphs/farmer/agri-search.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/graphs/farmer/agri-search.js")>(),
  searchAgriCorpus: mocks.corpus,
}));
vi.mock("../../src/tools/rag/index.js", () => ({ RAGService: class { search = mocks.ragSearch; } }));

const realSearch = (await vi.importActual<typeof import("../../src/graphs/farmer/agri-search.js")>("../../src/graphs/farmer/agri-search.js")).searchAgriCorpus;
const { productionTools } = await import("../../src/graphs/farmer/production-tools.js");

function hit(id: number, score: number, metadata: Partial<AgriMatch["metadata"]>): AgriMatch {
  return {
    id, score, similarity: score, lexicalRank: 0,
    content: `කෙසෙල් ගොබ ගුල්ලා පාලනය සඳහා පැළ සිටුවීමට පෙර අල පිරිසිදු කරන්න. ${id}`,
    metadata: {
      source_name: "DOA SL-GAP", source_url: "https://slgap.doa.gov.lk/files/Banana%20Guide.pdf", doc_title: "කෙසෙල් වගාව",
      crop: "banana", district: null, language: "si", published_date: "2025-06-01", doc_type: "guide", image_urls: [],
      ...metadata,
    } as AgriMatch["metadata"],
  };
}

function deps(hits: AgriMatch[], now = Date.parse("2026-12-20T06:00:00Z")): AgriSearchDeps {
  return { embedQuery: async () => [1, 0, 0], match: async () => hits, now: () => now };
}

const need = (crop?: string, district?: string): RetrievalNeed => ({
  task: "pest_control", crop, district, query: "කෙසෙල් පළිබෝධ", informationNeeds: ["pest control"], originalMessage: "කෙසෙල් වල පළිබෝධ පාලනය කරන්නේ කොහොමද?",
});

describe("searchAgriCorpus", () => {
  it("returns cited blocks with at most three images and one video", async () => {
    const outcome = await realSearch("කෙසෙල් පළිබෝධ පාලනය", need("banana"), undefined, deps([
      hit(1, 0.62, { image_urls: ["https://cdn/a.png", "https://cdn/b.png"] }),
      hit(2, 0.58, { image_urls: ["https://cdn/c.png", "https://cdn/d.png"], video_url: "https://www.youtube.com/watch?v=x", thumbnail_url: "https://i.ytimg.com/vi/x/hqdefault.jpg" }),
      hit(3, 0.5, { video_url: "https://www.youtube.com/watch?v=y" }),
      hit(4, 0.49, {}),
    ]));
    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(outcome.blocks).toHaveLength(3);
    expect(outcome.blocks[0]).toMatchObject({ id: "agri:1", url: "https://slgap.doa.gov.lk/files/Banana%20Guide.pdf", source: "DOA SL-GAP", relevanceType: "direct" });
    expect(outcome.blocks.flatMap((block) => block.image_urls ?? [])).toEqual(["https://cdn/a.png", "https://cdn/b.png", "https://cdn/c.png"]);
    expect(outcome.blocks.filter((block) => block.video_url)).toHaveLength(1);
    expect(outcome.blocks[1].video_url).toBe("https://www.youtube.com/watch?v=x");
  });

  it("falls back when the best blended score is under 0.35", async () => {
    const outcome = await realSearch("tractor loans", undefined, undefined, deps([hit(1, 0.33, {})]));
    expect(outcome).toEqual({ kind: "fallback", reason: "LOW_SCORE", topScore: 0.33 });
  });

  it("falls back when every hit is about another crop", async () => {
    const outcome = await realSearch("තක්කාලි පළිබෝධ", need("tomato"), undefined, deps([hit(1, 0.6, { crop: "banana" })]));
    expect(outcome).toMatchObject({ kind: "fallback", reason: "NO_MATCH_FOR_CROP" });
  });

  it("draws a wider pool when a crop is named so other crops' word matches cannot crowd it out", async () => {
    const pool = [
      ...Array.from({ length: 10 }, (_, i) => hit(100 + i, 0.7, { crop: "beans" })),
      hit(1, 0.6, {}),
    ];
    const match = vi.fn(async (_e: number[], _q: string, count: number) => pool.slice(0, count));
    const outcome = await realSearch("කෙසෙල් කුඩිත්තන්", need("banana"), undefined, { embedQuery: async () => [1], match });
    expect(match.mock.calls[0][2]).toBe(24);
    expect(outcome).toMatchObject({ kind: "hit" });
    if (outcome.kind === "hit") expect(outcome.blocks.map((block) => block.id)).toEqual(["agri:1"]);

    await realSearch("how to store grain", undefined, undefined, { embedQuery: async () => [1], match });
    expect(match.mock.calls[1][2]).toBe(8);
  });

  it("shows only pictures of the pest the farmer asked about", async () => {
    const pictures = {
      image_urls: ["https://cdn/weevil.png", "https://cdn/aphid.png", "https://cdn/field.png"],
      image_topics: ["weevil", "aphid,bunchy_top", ""],
    };
    const aphidNeed = { ...need("banana"), originalMessage: "කෙසෙල් ගස්වල කුඩිත්තන් පාලනය කරන්නේ කොහොමද?" };
    const asked = await realSearch("කෙසෙල් කුඩිත්තා පාලනය", aphidNeed, undefined, deps([
      hit(1, 0.62, pictures),
      hit(2, 0.6, { image_urls: ["https://cdn/untagged.png"] }),
    ]));
    expect(asked.kind).toBe("hit");
    if (asked.kind === "hit") expect(asked.blocks.flatMap((block) => block.image_urls ?? [])).toEqual(["https://cdn/aphid.png"]);

    const general = await realSearch("කෙසෙල් වගාව", { ...need("banana"), originalMessage: "කෙසෙල් වගා කරන්නේ කොහොමද?" }, undefined, deps([hit(1, 0.62, pictures)]));
    if (general.kind === "hit") expect(general.blocks[0].image_urls).toHaveLength(3);
  });

  it("leaves price questions to the price lane", async () => {
    const match = vi.fn();
    const outcome = await realSearch("කෙසෙල් මිල කීයද", undefined, undefined, { embedQuery: async () => [1], match });
    expect(outcome).toEqual({ kind: "fallback", reason: "PRICE_QUESTION" });
    expect(match).not.toHaveBeenCalled();
  });

  it("asks for fresh data when only an expired warning matches a current-conditions question", async () => {
    const expired = hit(9, 0.7, { doc_type: "disaster_warning", crop: null, issued_at: "2026-12-01T00:00:00Z", valid_until: "2026-12-02T00:00:00Z" });
    const outcome = await realSearch("is there a landslide warning today in Badulla", undefined, undefined, deps([expired]));
    expect(outcome).toMatchObject({ kind: "fallback", reason: "FRESH_DATA_NEEDED" });
  });

  it("answers a current-conditions question from a warning that is still valid", async () => {
    const live = hit(9, 0.7, { doc_type: "disaster_warning", crop: null, issued_at: "2026-12-20T00:00:00Z", valid_until: "2026-12-21T00:00:00Z" });
    const outcome = await realSearch("is there a landslide warning today in Badulla", undefined, undefined, deps([live]));
    expect(outcome.kind).toBe("hit");
    if (outcome.kind === "hit") expect(outcome.blocks[0]).toMatchObject({ valid_until: "2026-12-21T00:00:00Z" });
  });

  it("drops hits the relevance judge calls background", async () => {
    const judge = vi.fn().mockResolvedValue([{ id: "agri:1", relevant: true, relevanceType: "background", matchedEntities: [], matchedNeeds: [] }]);
    const outcome = await realSearch("කෙසෙල් පළිබෝධ", need("banana"), judge, deps([hit(1, 0.6, {})]));
    expect(outcome).toMatchObject({ kind: "fallback", reason: "JUDGED_IRRELEVANT" });
  });
});

const ctx = (message: string, crop?: string): ToolContext => ({
  prior: [], language: "si", budgets: DEFAULT_BUDGETS, webSearches: 0, fetches: 0,
  need: { ...need(crop), originalMessage: message, query: message },
});

describe("search_rag tool", () => {
  beforeEach(() => {
    mocks.corpus.mockReset();
    mocks.ragSearch.mockReset();
  });

  it("answers from the vector corpus first and passes image and video URLs through", async () => {
    mocks.corpus.mockResolvedValue({
      kind: "hit", topScore: 0.6,
      blocks: [{ id: "agri:1", title: "කෙසෙල් වගාව — පළිබෝධ", source: "DOA SL-GAP", text: "ගොබ ගුල්ලා පාලනය", url: "https://slgap.doa.gov.lk/a.pdf", relevanceType: "direct", image_urls: ["https://cdn/agri-images/slgap/a/1.png"], video_url: "https://www.youtube.com/watch?v=x" }],
    });
    const envelope = await productionTools.call("search_rag", { query: "කෙසෙල් පළිබෝධ" }, ctx("කෙසෙල් පළිබෝධ පාලනය 1", "banana"));
    expect(envelope.status).toBe("OK");
    expect(envelope.evidenceRefs).toEqual(["agri:1"]);
    expect(mocks.ragSearch).not.toHaveBeenCalled();
    const blocks = (envelope.data as { blocks: Array<Record<string, unknown>> }).blocks;
    expect(blocks[0]).toMatchObject({ url: "https://slgap.doa.gov.lk/a.pdf", image_urls: ["https://cdn/agri-images/slgap/a/1.png"], video_url: "https://www.youtube.com/watch?v=x" });
    expect([...imageUrlsIn(envelope.data)]).toEqual(["https://cdn/agri-images/slgap/a/1.png"]);
  });

  it("falls back to the existing archive search and records why", async () => {
    mocks.corpus.mockResolvedValue({ kind: "fallback", reason: "LOW_SCORE", topScore: 0.2 });
    mocks.ragSearch.mockResolvedValue([{ evidenceId: "rag_1", title: "Banana weevil", text: "Clean suckers before planting to control the banana weevil.", sourceOrganization: "DOA", url: "https://doa.gov.lk/banana" }]);
    const envelope = await productionTools.call("search_rag", { query: "banana weevil" }, { ...ctx("banana weevil control 2"), need: undefined });
    expect(mocks.ragSearch).toHaveBeenCalledOnce();
    expect(envelope.status).toBe("OK");
    expect(envelope.evidenceRefs).toEqual(["rag_1"]);
  });

  it("reports the corpus miss when the archive has nothing either", async () => {
    mocks.corpus.mockResolvedValue({ kind: "fallback", reason: "NO_MATCH_FOR_CROP", topScore: 0.5 });
    mocks.ragSearch.mockResolvedValue([]);
    const envelope = await productionTools.call("search_rag", { query: "tomato blight" }, ctx("tomato blight 3", "tomato"));
    expect(envelope.status).toBe("NO_DATA");
    expect(envelope.meta).toMatchObject({ corpusMiss: "NO_MATCH_FOR_CROP" });
  });
});
