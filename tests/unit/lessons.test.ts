import { describe, expect, it } from "vitest";
import { lessonDetail, lessonLevel, listLessons, type LessonRow } from "../../src/api/lessons.js";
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
});
