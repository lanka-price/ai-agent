import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Server } from "node:http";
import { app } from "../../src/api/server.js";
import { clearLessonCache } from "../../src/api/lessons.js";
import { agriRepository } from "../../src/repositories/supabase_agri_repository.js";
import type { AgriChunkMetadata } from "../../src/ingestion/types.js";

function row(id: number, content: string, metadata: Partial<AgriChunkMetadata>) {
  return {
    id,
    content,
    metadata: {
      source_name: "DOA",
      source_url: "https://doa.gov.lk/banana-si.pdf",
      doc_title: "කෙසෙල් ගොවි මාර්ගෝපදේශය",
      crop: "banana",
      district: null,
      language: "si" as const,
      published_date: null,
      doc_type: "guide" as const,
      image_urls: [],
      chunk_index: id,
      ...metadata,
    },
  };
}

describe("Lessons API", () => {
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
    clearLessonCache();
    vi.spyOn(agriRepository, "lessonRows").mockResolvedValue([
      row(2, "Second banana chunk.", { chunk_index: 2 }),
      row(1, "First banana chunk.", { chunk_index: 1 }),
      row(3, "English banana chunk.", {
        language: "en",
        doc_title: "Banana Farmer Guide",
        source_url: "https://doa.gov.lk/banana-en.pdf",
        chunk_index: 1,
      }),
    ]);
  });

  it("lists lessons for the requested crop and language", async () => {
    const res = await fetch(`${baseUrl}/api/ai/lessons?crop=banana&level=basic&language=si`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lessons).toEqual([expect.objectContaining({
      id: "banana.basic.si",
      crop: "banana",
      title: "කෙසෙල් ගොවි මාර්ගෝපදේශය",
      summary: "First banana chunk.",
      source_count: 1,
      level: "basic",
    })]);
  });

  it("falls back when the requested language has no lesson", async () => {
    const res = await fetch(`${baseUrl}/api/ai/lessons?crop=banana&language=ta`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.language).toBe("si");
    expect(body.lessons.map((lesson: { id: string }) => lesson.id)).toEqual(["banana.basic.si"]);
  });

  it("keeps the v1 lessons route on the crop contract", async () => {
    const res = await fetch(`${baseUrl}/api/ai/lessons?crop=banana&language=si`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lessons[0].id).toBe("banana.basic.si");
    expect(body.lessons[0].track).toBeUndefined();
  });

  it("lists topic lessons on the v2 route", async () => {
    vi.spyOn(agriRepository, "lessonRows").mockResolvedValue([
      row(1, "Soil opening.", {
        crop: null,
        topic: "soil",
        chapter: 3,
        chapter_title: "පස",
        doc_type: "textbook",
        doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10",
        language: "si",
        source_url: "https://edupub/g10.pdf",
        page: 44,
      }),
    ]);
    const res = await fetch(`${baseUrl}/api/ai/lessons/v2?track=topic&language=si`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lessons).toEqual([expect.objectContaining({
      id: "topic.soil.10.03.si",
      track: "topic",
      topic: "soil",
      title: "පස",
    })]);
    const detail = await fetch(`${baseUrl}/api/ai/lessons/v2/topic.soil.10.03.si`);
    expect(detail.status).toBe(200);
    expect((await detail.json()).chunks[0].content).toBe("Soil opening.");
  });

  it("returns ordered lesson chunks", async () => {
    const res = await fetch(`${baseUrl}/api/ai/lessons/banana.basic.si`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.chunks.map((chunk: { content: string }) => chunk.content)).toEqual([
      "First banana chunk.",
      "Second banana chunk.",
    ]);
  });

  it("rate-limits lesson reads with the general read budget", async () => {
    let lastStatus = 200;
    for (let i = 0; i < 61; i++) {
      const res = await fetch(`${baseUrl}/api/ai/lessons?crop=banana`);
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });
});
