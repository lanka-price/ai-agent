import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Server } from "node:http";
import { app } from "../../src/api/server.js";
import { clearNewsCache } from "../../src/api/news.js";
import { agriRepository } from "../../src/repositories/supabase_agri_repository.js";

describe("News API", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr !== "string") baseUrl = `http://localhost:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    clearNewsCache();
    vi.spyOn(agriRepository, "warningRows").mockResolvedValue([{
      id: 1,
      content: "Heavy rain is likely in Kandy.",
      metadata: {
        source_name: "DMC",
        source_url: "https://dmc.gov.lk/rain",
        doc_title: "Rain warning",
        crop: null,
        district: "Kandy",
        language: "en",
        published_date: "2026-12-29",
        doc_type: "disaster_warning",
        image_urls: [],
        issued_at: "2026-12-29T10:30:00.000Z",
        valid_until: "2099-01-01T00:00:00.000Z",
        event_key: "rain:kandy",
        event_type: "rain",
      },
    }]);
    vi.spyOn(agriRepository, "freshCorpusRows").mockResolvedValue([{
      id: 9,
      content: "Banana nursery notes.",
      metadata: {
        source_name: "DOA",
        source_url: "https://doa.gov.lk/banana.pdf",
        doc_title: "Banana guide",
        crop: "banana",
        district: null,
        language: "si",
        published_date: "2026-12-20",
        doc_type: "guide",
        image_urls: [],
      },
    }]);
  });

  it("returns warning and content items for a district", async () => {
    const res = await fetch(`${baseUrl}/api/ai/news?language=si&district=Kandy`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.language).toBe("si");
    expect(body.items.map((item: { type: string }) => item.type)).toContain("warning");
    expect(body.items.map((item: { type: string }) => item.type)).toContain("content");
    expect(body.items[0]).toEqual(expect.objectContaining({
      type: "warning",
      title: "Rain warning",
      issued_at: "2026-12-29T10:30:00.000Z",
    }));
  });

  it("rejects an unknown language", async () => {
    const res = await fetch(`${baseUrl}/api/ai/news?language=fr`);
    expect(res.status).toBe(400);
  });
});
