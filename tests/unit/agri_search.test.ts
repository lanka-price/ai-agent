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
vi.mock("../../src/tools/weather/index.js", () => ({
  WeatherTool: {
    getWeatherData: vi.fn(async ({ location }: { location: string }) => ({
      status: "OK",
      current: { location, source: "Weather fixture", observedAt: "2026-12-20T05:00:00Z", condition: "Rain" },
    })),
  },
}));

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
      hit(2, 0.58, { image_urls: ["https://cdn/c.png", "https://cdn/d.png"], video_url: "https://www.youtube.com/watch?v=x", thumbnail_url: "https://i.ytimg.com/vi/x/hqdefault.jpg", video_duration_seconds: 95 }),
      hit(3, 0.5, { video_url: "https://www.youtube.com/watch?v=y" }),
      hit(4, 0.49, {}),
    ]));
    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(outcome.blocks).toHaveLength(3);
    expect(outcome.blocks[0]).toMatchObject({ id: "agri:1", url: "https://slgap.doa.gov.lk/files/Banana%20Guide.pdf", source: "DOA SL-GAP", relevanceType: "direct" });
    expect(outcome.blocks.flatMap((block) => block.image_urls ?? [])).toEqual(["https://cdn/a.png", "https://cdn/b.png", "https://cdn/c.png"]);
    expect(outcome.blocks.filter((block) => block.video_url)).toHaveLength(1);
    expect(outcome.blocks[1]).toMatchObject({
      video_url: "https://www.youtube.com/watch?v=x",
      video_title: "කෙසෙල් වගාව",
      thumbnail_url: "https://i.ytimg.com/vi/x/hqdefault.jpg",
      video_duration_seconds: 95,
    });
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

  it("passes supported filters to match_documents for pest and current-warning searches", async () => {
    const match = vi.fn(async () => []);
    const filteredDeps: AgriSearchDeps = { embedQuery: async () => [1], match, now: () => Date.parse("2026-12-20T06:00:00Z") };
    await realSearch("කෙසෙල් කුඩිත්තන් පාලනය", need("banana"), undefined, filteredDeps);
    expect(match.mock.calls[0][3]).toMatchObject({ crop: "banana" });

    await realSearch("is there a landslide warning today in Badulla", { ...need(undefined, "Badulla"), task: "weather" }, undefined, filteredDeps);
    expect(match.mock.calls[1][3]).toMatchObject({
      doc_type: "disaster_warning",
      district: "Badulla",
      published_after: "2026-12-13",
    });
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

  it("excludes a warning that expired recently even when it was issued within 72 hours", async () => {
    const recentlyExpired = hit(9, 0.7, {
      doc_type: "disaster_warning",
      crop: null,
      issued_at: "2026-12-20T04:00:00Z",
      valid_until: "2026-12-20T05:00:00Z",
    });
    const outcome = await realSearch("is there a landslide warning today in Badulla", undefined, undefined, deps([recentlyExpired]));
    expect(outcome).toMatchObject({ kind: "fallback", reason: "FRESH_DATA_NEEDED" });
  });

  it("answers a current-conditions question from a warning that is still valid", async () => {
    const live = hit(9, 0.7, { doc_type: "disaster_warning", crop: null, issued_at: "2026-12-20T00:00:00Z", valid_until: "2026-12-21T00:00:00Z" });
    const outcome = await realSearch("is there a landslide warning today in Badulla", undefined, undefined, deps([live]));
    expect(outcome.kind).toBe("hit");
    if (outcome.kind === "hit") expect(outcome.blocks[0]).toMatchObject({ valid_until: "2026-12-21T00:00:00Z" });
  });

  it("treats a warning without valid_until as fresh only within 72 hours of issue", async () => {
    const recent = hit(9, 0.7, { doc_type: "disaster_warning", crop: null, issued_at: "2026-12-19T20:00:00Z" });
    const recentOutcome = await realSearch("is there a landslide warning today in Badulla", undefined, undefined, deps([recent]));
    expect(recentOutcome.kind).toBe("hit");
    if (recentOutcome.kind === "hit") expect(recentOutcome.blocks[0]).toMatchObject({ issued_at: "2026-12-19T20:00:00Z" });

    const old = hit(9, 0.7, { doc_type: "disaster_warning", crop: null, issued_at: "2026-12-16T00:00:00Z" });
    const oldOutcome = await realSearch("is there a landslide warning today in Badulla", undefined, undefined, deps([old]));
    expect(oldOutcome).toMatchObject({ kind: "fallback", reason: "FRESH_DATA_NEEDED" });
  });

  it("does not add a crop filter to a disaster-warning search even when the farmer also named a pest and crop", async () => {
    const match = vi.fn(async () => []);
    const filteredDeps: AgriSearchDeps = { embedQuery: async () => [1], match, now: () => Date.parse("2026-12-20T06:00:00Z") };
    await realSearch(
      "flood warning today banana කුඩිත්තන්",
      { ...need("banana"), task: "weather" },
      undefined,
      filteredDeps,
    );
    expect(match.mock.calls[0][3]).toMatchObject({ doc_type: "disaster_warning" });
    expect(match.mock.calls[0][3]?.crop).toBeUndefined();
  });

  it("drops hits the relevance judge calls background", async () => {
    const judge = vi.fn().mockResolvedValue([{ id: "agri:1", relevant: true, relevanceType: "background", matchedEntities: [], matchedNeeds: [] }]);
    const outcome = await realSearch("කෙසෙල් පළිබෝධ", need("banana"), judge, deps([hit(1, 0.6, {})]));
    expect(outcome).toMatchObject({ kind: "fallback", reason: "JUDGED_IRRELEVANT" });
  });

  it("keeps a retrieved video when untagged guides fill the first blocks", async () => {
    const outcome = await realSearch("මිරිස් වගාව", need("chilli"), undefined, deps([
      hit(1, 0.7, { crop: null, doc_title: "Vegetable Cultivation Solutions" }),
      hit(2, 0.68, { crop: null, doc_title: "Agricultural technology information sheets" }),
      hit(3, 0.66, { crop: null, doc_title: "DOA techno guide" }),
      hit(4, 0.64, { crop: "chilli", doc_type: "video_transcript", doc_title: "මිරිස් වගාව", video_url: "https://www.youtube.com/watch?v=chilli", thumbnail_url: "https://i.ytimg.com/vi/chilli/hqdefault.jpg" }),
    ]));
    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(outcome.blocks.some((block) => block.video_url === "https://www.youtube.com/watch?v=chilli" && block.thumbnail_url)).toBe(true);
  });

  it("keeps a crop video ranked below the guide hits when the farmer asked for a video", async () => {
    const guides = Array.from({ length: 10 }, (_, i) => hit(i + 1, 0.7 - i * 0.01, { crop: null, doc_title: "DOA guide" }));
    const video = hit(40, 0.55, { crop: "chilli", doc_type: "video_transcript", doc_title: "මිරිස් වගාව", video_url: "https://www.youtube.com/watch?v=chilli", thumbnail_url: "https://i.ytimg.com/vi/chilli/hqdefault.jpg" });
    const asked = { ...need("chilli"), originalMessage: "මිරිස් වගාව ගැන සිංහල වීඩියෝවක් තියෙනවද?", query: "මිරිස් වගාව රෝපණය පාලනය" };
    const outcome = await realSearch("මිරිස් වගාව රෝපණය පාලනය", asked, undefined, deps([...guides, video]));
    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(outcome.blocks.some((block) => block.video_url === "https://www.youtube.com/watch?v=chilli" && block.thumbnail_url)).toBe(true);
  });

  it("keeps a video the relevance judge called background", async () => {
    const judge = vi.fn().mockResolvedValue([
      { id: "agri:1", relevant: true, relevanceType: "direct", matchedEntities: [], matchedNeeds: [] },
      { id: "agri:2", relevant: false, relevanceType: "background", matchedEntities: [], matchedNeeds: [] },
    ]);
    const outcome = await realSearch("මිරිස් වගාව", need("chilli"), judge, deps([
      hit(1, 0.7, { crop: "chilli", doc_title: "මිරිස් වගාව" }),
      hit(2, 0.66, { crop: "chilli", doc_type: "video_transcript", doc_title: "මිරිස් වගාව", video_url: "https://www.youtube.com/watch?v=chilli", thumbnail_url: "https://i.ytimg.com/vi/chilli/hqdefault.jpg" }),
    ]));
    expect(outcome.kind).toBe("hit");
    if (outcome.kind !== "hit") return;
    expect(outcome.blocks.some((block) => block.video_url === "https://www.youtube.com/watch?v=chilli")).toBe(true);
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
      blocks: [{ id: "agri:1", title: "කෙසෙල් වගාව — පළිබෝධ", source: "DOA SL-GAP", text: "ගොබ ගුල්ලා පාලනය", url: "https://slgap.doa.gov.lk/a.pdf", relevanceType: "direct", image_urls: ["https://cdn/agri-images/slgap/a/1.png"], video_url: "https://www.youtube.com/watch?v=x", video_title: "කෙසෙල් ගොවිතැන", thumbnail_url: "https://i.ytimg.com/vi/x/hqdefault.jpg", video_duration_seconds: 120 }],
    });
    const envelope = await productionTools.call("search_rag", { query: "කෙසෙල් පළිබෝධ" }, ctx("කෙසෙල් පළිබෝධ පාලනය 1", "banana"));
    expect(envelope.status).toBe("OK");
    expect(envelope.evidenceRefs).toEqual(["agri:1"]);
    expect(mocks.ragSearch).not.toHaveBeenCalled();
    const blocks = (envelope.data as { blocks: Array<Record<string, unknown>> }).blocks;
    expect(blocks[0]).toMatchObject({
      url: "https://slgap.doa.gov.lk/a.pdf",
      image_urls: ["https://cdn/agri-images/slgap/a/1.png"],
      video_url: "https://www.youtube.com/watch?v=x",
      video_title: "කෙසෙල් ගොවිතැන",
      thumbnail_url: "https://i.ytimg.com/vi/x/hqdefault.jpg",
      video_duration_seconds: 120,
    });
    expect([...imageUrlsIn(envelope.data)]).toEqual(["https://cdn/agri-images/slgap/a/1.png"]);
  });

  it("adds only active corpus warnings for the resolved weather district", async () => {
    const now = Date.now();
    mocks.corpus.mockResolvedValue({
      kind: "hit", topScore: 0.7,
      blocks: [
        { id: "agri:active", title: "Landslide warning", url: "https://nbro.gov.lk/warning.pdf", district: "Badulla", event_type: "landslide_warning", issued_at: new Date(now - 3600_000).toISOString(), valid_until: new Date(now + 3600_000).toISOString() },
        { id: "agri:expired", title: "Expired flood warning", url: "https://dmc.gov.lk/old.pdf", district: "Badulla", event_type: "flood_warning", issued_at: new Date(now - 2 * 3600_000).toISOString(), valid_until: new Date(now - 3600_000).toISOString() },
      ],
    });
    const envelope = await productionTools.call("get_weather_data", { location: "Badulla" }, ctx("weather in Badulla"));
    expect(envelope.status).toBe("OK");
    const data = envelope.data as { activeWarnings: Array<Record<string, unknown>> };
    expect(data.activeWarnings).toHaveLength(1);
    expect(data.activeWarnings[0]).toMatchObject({
      title: "Landslide warning",
      district: "Badulla",
      source_url: "https://nbro.gov.lk/warning.pdf",
    });
    expect(mocks.corpus).toHaveBeenCalledWith(
      expect.stringContaining("Badulla"),
      expect.objectContaining({ district: "Badulla" }),
      undefined,
    );
  });

  it("keeps a district warning without valid_until only when it was issued within 72 hours", async () => {
    const now = Date.now();
    mocks.corpus.mockResolvedValue({
      kind: "hit", topScore: 0.7,
      blocks: [
        { id: "agri:recent", title: "Recent flood warning", url: "https://dmc.gov.lk/recent.pdf", district: "Badulla", event_type: "flood_warning", doc_type: "disaster_warning", issued_at: new Date(now - 3600_000).toISOString() },
        { id: "agri:undated-old", title: "Old undated warning", url: "https://dmc.gov.lk/old.pdf", district: "Badulla", event_type: "flood_warning", doc_type: "disaster_warning", issued_at: new Date(now - 5 * 24 * 3600_000).toISOString() },
      ],
    });
    const envelope = await productionTools.call("get_weather_data", { location: "Badulla" }, ctx("weather in Badulla"));
    expect(envelope.status).toBe("OK");
    const data = envelope.data as { activeWarnings: Array<Record<string, unknown>> };
    expect(data.activeWarnings).toHaveLength(1);
    expect(data.activeWarnings[0]).toMatchObject({ title: "Recent flood warning", district: "Badulla" });
  });

  it("omits the warning section when the corpus has no active warning match", async () => {
    mocks.corpus.mockResolvedValue({ kind: "fallback", reason: "FRESH_DATA_NEEDED" });
    const envelope = await productionTools.call("get_weather_data", { location: "Badulla" }, ctx("weather in Badulla"));
    expect(envelope.status).toBe("OK");
    expect(envelope.data).not.toHaveProperty("activeWarnings");
  });

  it("falls back to the existing archive search and records why", async () => {
    mocks.corpus.mockResolvedValue({ kind: "fallback", reason: "LOW_SCORE", topScore: 0.2 });
    mocks.ragSearch.mockResolvedValue([{ evidenceId: "rag_1", title: "Banana weevil", text: "Clean suckers before planting to control the banana weevil.", sourceOrganization: "DOA", url: "https://doa.gov.lk/banana" }]);
    const envelope = await productionTools.call("search_rag", { query: "banana weevil" }, { ...ctx("banana weevil control 2"), need: undefined });
    expect(mocks.ragSearch).toHaveBeenCalledOnce();
    expect(envelope.status).toBe("OK");
    expect(envelope.evidenceRefs).toEqual(["rag_1"]);
  });

  it("keeps archive video metadata when the corpus times out twice", async () => {
    mocks.corpus.mockResolvedValue({ kind: "fallback", reason: "UNAVAILABLE" });
    mocks.ragSearch.mockResolvedValue([{
      evidenceId: "rag_video",
      title: "කෙසෙල් වගාව",
      text: "කෙසෙල් පැළ සිටුවීමට පෙර අල පිරිසිදු කරන්න.",
      sourceOrganization: "DOA",
      url: "https://www.youtube.com/watch?v=archive1",
      metadata: {
        video_url: "https://www.youtube.com/watch?v=archive1",
        video_title: "කෙසෙල් වගා වීඩියෝව",
        thumbnail_url: "https://i.ytimg.com/vi/archive1/hqdefault.jpg",
      },
    }]);
    const envelope = await productionTools.call("search_rag", { query: "banana planting" }, { ...ctx("banana planting video", "banana"), need: undefined });
    expect(envelope.status).toBe("OK");
    expect(envelope.meta).toMatchObject({ corpusMiss: "UNAVAILABLE" });
    const blocks = (envelope.data as { blocks: Array<Record<string, unknown>> }).blocks;
    expect(blocks[0]).toMatchObject({
      video_url: "https://www.youtube.com/watch?v=archive1",
      video_title: "කෙසෙල් වගා වීඩියෝව",
      thumbnail_url: "https://i.ytimg.com/vi/archive1/hqdefault.jpg",
    });
  });

  it("reports the corpus miss when the archive has nothing either", async () => {
    mocks.corpus.mockResolvedValue({ kind: "fallback", reason: "NO_MATCH_FOR_CROP", topScore: 0.5 });
    mocks.ragSearch.mockResolvedValue([]);
    const envelope = await productionTools.call("search_rag", { query: "tomato blight" }, ctx("tomato blight 3", "tomato"));
    expect(envelope.status).toBe("NO_DATA");
    expect(envelope.meta).toMatchObject({ corpusMiss: "NO_MATCH_FOR_CROP" });
  });
});
