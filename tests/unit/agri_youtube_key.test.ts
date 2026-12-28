import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../src/config/index.js";
import { searchYoutube, transcribeYoutube, type YoutubeVideo } from "../../src/ingestion/parsers/youtube.js";
import type { IngestContext } from "../../src/ingestion/pipeline.js";
import { findSource } from "../../src/ingestion/sources.js";

vi.mock("../../src/ingestion/parsers/youtube.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/ingestion/parsers/youtube.js")>(),
  searchYoutube: vi.fn(),
  transcribeYoutube: vi.fn(),
}));

const video: YoutubeVideo = {
  id: "abc123defgh",
  url: "https://www.youtube.com/watch?v=abc123defgh",
  title: "මිරිස් වගාවේ පළිබෝධ පාලනය",
  channel: "DOA Sri Lanka",
  publishedAt: "2026-11-02T08:30:00Z",
  thumbnailUrl: "https://i.ytimg.com/vi/abc123defgh/hqdefault.jpg",
  description: "",
  durationSeconds: 492,
  hasCaptions: true,
};

const ctx = { refresh: false, ocr: false, images: false, dryRun: false, log: () => undefined } as unknown as IngestContext;
const saved = {
  youtubeApiKey: config.youtubeApiKey,
  geminiApiKey: config.geminiApiKey,
  agriIngestEmbeddingApiKey: config.agriIngestEmbeddingApiKey,
};

describe("YouTube transcription key", () => {
  beforeEach(() => {
    Object.assign(config, { youtubeApiKey: "youtube-key", geminiApiKey: "live-key", agriIngestEmbeddingApiKey: "ingest-key" });
    vi.mocked(searchYoutube).mockResolvedValue([video]);
    vi.mocked(transcribeYoutube).mockResolvedValue(undefined);
  });

  afterEach(() => {
    Object.assign(config, saved);
    vi.clearAllMocks();
  });

  it("transcribes with the ingest key", async () => {
    const [doc] = await findSource("youtube")!.discover(ctx);
    await doc.load!(ctx, "");
    expect(transcribeYoutube).toHaveBeenCalledWith(video, "ingest-key", config.youtubeTranscribeModel);
  });

  it("refuses to fall back to the live key when the ingest key is unset", async () => {
    config.agriIngestEmbeddingApiKey = undefined;
    await expect(findSource("youtube")!.discover(ctx)).rejects.toThrow("AGRI_INGEST_EMBEDDING_API_KEY");
    expect(searchYoutube).not.toHaveBeenCalled();
  });
});
