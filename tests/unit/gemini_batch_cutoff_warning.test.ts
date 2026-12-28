import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "../../src/config/index.js";
import { agriMinScore, searchAgriCorpus } from "../../src/graphs/farmer/agri-search.js";
import type { ToolExecutionRecord } from "../../src/graphs/farmer/types.js";
import {
  askedWarnings, districtInText, findSituationFallback, situationFallbackFor, situationFallbackIn, situationFallbackText, withSituationFallback,
} from "../../src/graphs/farmer/warning-fallback.js";
import { GEMINI_MAX_BATCH, GeminiEmbedder } from "../../src/ingestion/embedder.js";
import type { AgriChunkMetadata } from "../../src/ingestion/types.js";
import { logger } from "../../src/observability/logger.js";
import { AnswerResponseSchema } from "../../src/schemas/response.js";

afterEach(() => vi.restoreAllMocks());

function gemini(tokensPerMinute = 1_000_000) {
  const embedder = new GeminiEmbedder("test-key", undefined, GEMINI_MAX_BATCH, tokensPerMinute);
  const batches: string[][] = [];
  const internals = embedder as unknown as { client: { models: { embedContent: unknown } }; budget: unknown; textBudget: unknown };
  internals.budget = internals.textBudget = { take: async () => undefined };
  internals.client.models.embedContent = async ({ contents }: { contents: string[] }) => {
    batches.push(contents);
    return { embeddings: contents.map((text) => ({ values: [Number(text.split(":")[0]) + 1, ...Array.from({ length: 767 }, () => 1)] })) };
  };
  return { embedder, batches };
}

describe("Gemini embedding batches", () => {
  it("sends up to 100 texts per request without losing or repeating any", async () => {
    const { embedder, batches } = gemini();
    const texts = Array.from({ length: 250 }, (_, i) => `${i}:chunk`);
    const vectors = await embedder.embedDocuments(texts);
    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 50]);
    expect(batches.flat()).toEqual(texts);
    expect(vectors.map((vector) => Math.round(vector[0] / vector[1]))).toEqual(texts.map((_, i) => i + 1));
    expect(embedder.usage).toMatchObject({ requests: 3, texts: 250 });
  });

  it("keeps exactly 100 texts in one request and sends nothing for none", async () => {
    const { embedder, batches } = gemini();
    expect(await embedder.embedDocuments([])).toEqual([]);
    await embedder.embedDocuments(Array.from({ length: 100 }, (_, i) => `${i}:x`));
    expect(batches.map((batch) => batch.length)).toEqual([100]);
  });

  it("splits a batch that would exceed the per-minute token budget", async () => {
    const { embedder, batches } = gemini(1_000);
    const texts = Array.from({ length: 10 }, (_, i) => `${i}:${"a".repeat(800)}`);
    await embedder.embedDocuments(texts);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toEqual(texts);
  });
});

describe("score cutoff per provider", () => {
  const hit = (score: number) => ({
    id: 1, score, similarity: score, lexicalRank: 0, content: "Store grain in a dry place.",
    metadata: { source_name: "DOA", source_url: "https://doa.gov.lk/a", doc_title: "Grain", crop: null, district: null, language: "en", published_date: null, doc_type: "guide", image_urls: [] } as AgriChunkMetadata,
  });

  it("uses each provider's configured cutoff and logs it", async () => {
    expect(agriMinScore("gemini")).toBe(0.35);
    expect(agriMinScore("cohere")).toBe(0.28);
    const info = vi.spyOn(logger, "info");
    const search = (provider: string) => searchAgriCorpus("how to store grain", undefined, undefined, {
      embedQuery: async () => [1], match: async () => [hit(0.3)], provider: () => provider,
    });
    expect(await search("gemini")).toMatchObject({ kind: "fallback", reason: "LOW_SCORE" });
    expect((await search("cohere")).kind).toBe("hit");
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ provider: "cohere", minScore: 0.28 }), "Agri corpus score cutoff applied");
  });

  it("follows an overridden value", () => {
    const saved = config.agriMinScoreCohere;
    config.agriMinScoreCohere = 0.4;
    expect(agriMinScore("cohere")).toBe(0.4);
    config.agriMinScoreCohere = saved;
  });
});

describe("no active warning fallback", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  const event = (id: number, event_type: string, district: string | null, valid_until: string, content = "x") => ({
    id, content,
    metadata: { doc_type: "disaster_warning", event_type, district, issued_at: "2026-12-28T04:30:00.000Z", valid_until, published_date: "2026-12-28", doc_title: `t${id}`, source_name: "Disaster Management Centre", source_url: `https://www.dmc.gov.lk/${id}.pdf` } as AgriChunkMetadata,
  });
  const report = event(3, "disaster_situation", "Badulla", "2026-12-29T16:30:00.000Z",
    "DMC situation report 2026-12-28: Badulla district affected by High Wind / Heavy Rain since 2026-12-09 in 15 DS divisions. 976 families (3454 people) affected; deaths 0, injured 0, missing 0.");
  const expired = event(1, "landslide_warning", "Badulla", "2026-12-27T06:30:00.000Z");

  it("detects specific landslide and flood warning questions", () => {
    expect(askedWarnings("Is there a landslide warning for Badulla?")).toEqual(["landslide"]);
    expect(askedWarnings("බදුල්ලට ගංවතුර අනතුරු ඇඟවීමක් තියෙනවද?")).toEqual(["flood"]);
    expect(askedWarnings("பதுளைக்கு மண்சரிவு எச்சரிக்கை உள்ளதா?")).toEqual(["landslide"]);
    expect(askedWarnings("weather in Badulla")).toEqual([]);
    expect(askedWarnings("how to drain a flooded field")).toEqual([]);
    expect(districtInText("බදුල්ල දිස්ත්‍රික්කය")).toBe("Badulla");
  });

  it("offers the district situation report when no asked warning is active", () => {
    const fallback = situationFallbackFor([expired, report], "Badulla", ["landslide"], now)!;
    expect(fallback).toMatchObject({ id: "agri:3", date: "2026-12-28", noActiveWarnings: ["landslide"] });
    expect(situationFallbackText(fallback, "en")).toContain("No active landslide warning is on record for Badulla district. Here is the general DMC situation report dated 28 December 2026:");
    expect(situationFallbackText(fallback, "si")).toContain("2026 දෙසැම්බර් 28");
    expect(situationFallbackText(fallback, "si")).toContain("පවුල් 976ක්");
    expect(situationFallbackText(fallback, "ta")).toContain("976 குடும்பங்கள்");
  });

  it("stays out when a warning is active or the report is missing or expired", () => {
    const live = event(2, "landslide_warning", "Badulla", "2026-12-29T00:00:00.000Z");
    const station = event(4, "flood_warning", null, "2026-12-29T00:00:00.000Z");
    expect(situationFallbackFor([live, report], "Badulla", ["landslide"], now)).toBeUndefined();
    expect(situationFallbackFor([station, report], "Badulla", ["flood"], now)).toBeUndefined();
    expect(situationFallbackFor([report], "Kandy", ["landslide"], now)).toBeUndefined();
    expect(situationFallbackFor([report], "Badulla", ["landslide"], Date.parse("2026-12-31T00:00:00Z"))).toBeUndefined();
  });

  it("does not query the corpus for other questions", async () => {
    const load = vi.fn();
    expect(await findSituationFallback("weather in Badulla", "Badulla", load, now)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("leads the answer with the notice and adds a source card", () => {
    const fallback = situationFallbackFor([report], "Badulla", ["landslide"], now)!;
    const records = [{ id: "1", name: "get_weather_data", args: {}, envelope: { status: "OK", data: { situationFallback: fallback }, meta: { tool: "get_weather_data", latencyMs: 0 } } }] as ToolExecutionRecord[];
    expect(situationFallbackIn(records)).toBe(fallback);
    const answer = AnswerResponseSchema.parse({ type: "answer", language: "en", content: "I can't confirm a landslide warning.\n\nWhat to do\n1. Call 117." });
    const shown = withSituationFallback(answer, fallback, "en");
    expect(shown.content.startsWith("No active landslide warning")).toBe(true);
    expect(shown.content).not.toContain("can't confirm");
    expect(shown.content).toContain("1. Call 117.");
    expect(shown.report?.[0]).toMatchObject({ type: "evidence", id: "agri:3", url: "https://www.dmc.gov.lk/3.pdf" });
  });
});
