import { describe, expect, it, vi } from "vitest";
import { clearLessonCache, lessonDetail, lessonDetailV2, lessonLevel, listLessons, listLessonsV2, loadLessonRows, type LessonRow } from "../../src/api/lessons.js";
import { agriRepository } from "../../src/repositories/supabase_agri_repository.js";
import type { AgriChunkMetadata } from "../../src/ingestion/types.js";

function row(id: number, content: string, metadata: Partial<AgriChunkMetadata>): LessonRow {
  return {
    id,
    content,
    metadata: {
      source_name: "DOA",
      source_url: "https://doa.gov.lk/paddy-a.pdf",
      doc_title: "Paddy diseases",
      crop: "paddy",
      district: null,
      language: "si",
      published_date: null,
      doc_type: "guide",
      image_urls: [],
      chunk_index: id,
      ...metadata,
    },
  };
}

const rows: LessonRow[] = [
  row(1, "Untagged textbook chunk stays out of the listing.", { crop: null, doc_type: "textbook", doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10", source_url: "https://edupub/g10.pdf" }),
  row(2, "Grade 10 paddy spacing is 20 cm.", { crop: "paddy", doc_type: "textbook", doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10", language: "si", source_url: "https://edupub/g10.pdf", chunk_index: 2 }),
  row(3, "Grade 10 paddy nursery comes first.", { crop: "paddy", doc_type: "textbook", doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10", language: "si", source_url: "https://edupub/g10.pdf", chunk_index: 1 }),
  row(4, "Grade 13 paddy breeding notes.", { crop: "paddy", doc_type: "textbook", doc_title: "Grade 13 Agricultural Science Teachers' Guide (Sinhala)", language: "si", source_url: "https://nie.lk/g13.pdf", chunk_index: 1 }),
  row(5, "English banana guide.", { crop: "banana", doc_type: "guide", doc_title: "Banana Farmer Guide", language: "en", source_url: "https://doa.gov.lk/banana-en.pdf" }),
  row(6, "Sinhala banana guide.", { crop: "banana", doc_type: "guide", doc_title: "කෙසෙල් ගොවි මාර්ගෝපදේශය", language: "si", source_url: "https://doa.gov.lk/banana-si.pdf", chunk_index: 1 }),
  row(7, "Later banana page.", { crop: "banana", doc_type: "guide", doc_title: "කෙසෙල් ගොවි මාර්ගෝපදේශය", language: "si", source_url: "https://doa.gov.lk/banana-si.pdf", chunk_index: 2 }),
  row(8, "Tamil banana guide.", { crop: "banana", doc_type: "guide", doc_title: "வாழை வழிகாட்டி", language: "ta", source_url: "https://doa.gov.lk/banana-ta.pdf" }),
  row(9, "A textbook with no grade is excluded.", { crop: "onion", doc_type: "textbook", doc_title: "Agriculture notes", language: "si", source_url: "https://edupub/notes.pdf" }),
];

describe("lessons", () => {
  it("maps school grades and leaves an ungraded crop guide as basic", () => {
    expect(lessonLevel("කෘෂි හා ආහාර තාක්ෂණය – Grade 11", "textbook")).toBe("basic");
    expect(lessonLevel("Grades 12-13 Agricultural Science practical guide (Sinhala)", "textbook")).toBe("advanced");
    expect(lessonLevel("Paddy diseases", "guide")).toBe("basic");
    expect(lessonLevel("Agriculture notes", "textbook")).toBeNull();
  });

  it("lists tagged lessons and applies crop, level and language filters", () => {
    const all = listLessons(rows);
    expect(all.lessons.map((lesson) => lesson.id)).toEqual([
      "banana.basic.en",
      "banana.basic.si",
      "banana.basic.ta",
      "paddy.advanced.si",
      "paddy.basic.si",
    ]);
    expect(all.lessons.find((lesson) => lesson.id === "paddy.basic.si")).toMatchObject({
      crop: "paddy",
      title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10",
      summary: "Grade 10 paddy nursery comes first.",
      source_count: 1,
      level: "basic",
    });

    expect(listLessons(rows, { crop: "කුඹුරු", level: "basic", language: "si" }).lessons.map((lesson) => lesson.id)).toEqual(["paddy.basic.si"]);
    expect(listLessons(rows, { crop: "paddy", level: "advanced" }).lessons.map((lesson) => lesson.id)).toEqual(["paddy.advanced.si"]);
    expect(listLessons(rows, { language: "ta" }).lessons.map((lesson) => lesson.id)).toEqual(["banana.basic.ta"]);
  });

  it("falls back to another language when the requested one has no matching lesson", () => {
    const fallback = listLessons(rows, { crop: "banana", language: "en" });
    expect(fallback.language).toBe("en");
    expect(fallback.lessons.map((lesson) => lesson.id)).toEqual(["banana.basic.en"]);

    const missing = listLessons(rows, { crop: "paddy", language: "ta" });
    expect(missing.language).toBe("si");
    expect(missing.lessons.map((lesson) => lesson.id)).toEqual(["paddy.advanced.si", "paddy.basic.si"]);
  });

  it("returns lesson chunks in source and chunk order", () => {
    const detail = lessonDetail(rows, "banana.basic.si");
    expect(detail?.chunks.map((chunk) => chunk.content)).toEqual(["Sinhala banana guide.", "Later banana page."]);
    expect(detail?.chunks.every((chunk) => chunk.source_url === "https://doa.gov.lk/banana-si.pdf")).toBe(true);

    const paddy = lessonDetail(rows, "paddy.basic.si");
    expect(paddy?.chunks.map((chunk) => chunk.content)).toEqual([
      "Grade 10 paddy nursery comes first.",
      "Grade 10 paddy spacing is 20 cm.",
    ]);
    expect(lessonDetail(rows, "missing.basic.si")).toBeNull();
  });

  it("keeps the v1 listing unchanged when topic-tagged textbook chunks are present", () => {
    const withTopics = [
      ...rows,
      row(10, "පස සෑදීමේ ක්‍රියාවලිය දිගු පාඨයකි.", {
        crop: null,
        topic: "soil",
        chapter: 3,
        chapter_title: "පස",
        doc_type: "textbook",
        doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10",
        language: "si",
        source_url: "https://edupub/g10.pdf",
        page: 44,
        chunk_index: 10,
      }),
    ];
    expect(listLessons(withTopics).lessons.map((lesson) => lesson.id)).toEqual(listLessons(rows).lessons.map((lesson) => lesson.id));
  });

  it("lists topic lessons by grade and chapter order", () => {
    const topicRows: LessonRow[] = [
      row(21, "Grade 11 later chapter.", { crop: null, topic: "food-tech", chapter: 5, chapter_title: "මානව පෝෂණය", doc_type: "textbook", doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 11", language: "si", source_url: "https://edupub/g11.pdf", page: 83, chunk_index: 2 }),
      row(20, "Grade 10 soil first.", { crop: null, topic: "soil", chapter: 3, chapter_title: "පස", doc_type: "textbook", doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10", language: "si", source_url: "https://edupub/g10.pdf", page: 45, chunk_index: 2 }),
      row(19, "Grade 10 soil opening.", { crop: null, topic: "soil", chapter: 3, chapter_title: "පස", doc_type: "textbook", doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10", language: "si", source_url: "https://edupub/g10.pdf", page: 44, chunk_index: 1 }),
      row(22, "Grade 10 climate.", { crop: null, topic: "climate", chapter: 2, chapter_title: "දේශගුණය", doc_type: "textbook", doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10", language: "si", source_url: "https://edupub/g10.pdf", page: 22, chunk_index: 1 }),
    ];
    const listed = listLessonsV2(topicRows, { track: "topic", language: "si" });
    expect(listed.lessons.map((lesson) => lesson.id)).toEqual([
      "topic.climate.10.02.si",
      "topic.soil.10.03.si",
      "topic.food-tech.11.05.si",
    ]);
    expect(listed.lessons[1]).toMatchObject({ track: "topic", topic: "soil", title: "පස", summary: "Grade 10 soil opening.", grade: 10, chapter: 3 });
    expect(lessonDetailV2(topicRows, "topic.soil.10.03.si")?.chunks.map((chunk) => chunk.content)).toEqual([
      "Grade 10 soil opening.",
      "Grade 10 soil first.",
    ]);
  });

  it("reloads lesson rows after the cache is cleared following a tag write", async () => {
    clearLessonCache();
    const spy = vi.spyOn(agriRepository, "lessonRows")
      .mockResolvedValueOnce([row(1, "Before tag.", { crop: "paddy" })])
      .mockResolvedValueOnce([row(1, "Before tag.", { crop: "paddy" }), row(2, "After tag.", { crop: null, topic: "soil", chapter: 3, chapter_title: "පස", doc_type: "textbook", doc_title: "Grade 10", language: "si" })]);
    expect(await loadLessonRows()).toHaveLength(1);
    expect(await loadLessonRows()).toHaveLength(1);
    clearLessonCache();
    expect(await loadLessonRows()).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
    clearLessonCache();
  });

  it("shares one load, then serves expired rows while refreshing and after a failed refresh", async () => {
    clearLessonCache();
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const spy = vi.spyOn(agriRepository, "lessonRows")
      .mockResolvedValueOnce([row(1, "Old.", { crop: "paddy" })])
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce([row(1, "Old.", { crop: "paddy" }), row(2, "New.", { crop: "paddy" })]);
    const [first, second] = await Promise.all([loadLessonRows(), loadLessonRows()]);
    expect(first).toBe(second);
    expect(spy).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(16 * 60 * 1000);
    expect(await loadLessonRows()).toBe(first);
    await new Promise((resolve) => setImmediate(resolve));
    expect(await loadLessonRows()).toBe(first);
    await new Promise((resolve) => setImmediate(resolve));
    expect(await loadLessonRows()).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(3);
    spy.mockRestore();
    clock.mockRestore();
    clearLessonCache();
  });
});

