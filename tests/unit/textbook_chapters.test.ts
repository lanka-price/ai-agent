import { describe, expect, it } from "vitest";
import { applyChapterTag, cleanChapterTitle, tagTextbookChunks, LESSON_TOPICS } from "../../src/ingestion/textbook-chapters.js";
import type { AgriChunkMetadata } from "../../src/ingestion/types.js";

function chunk(index: number, content: string, extra: Record<string, unknown> = {}) {
  return {
    content,
    metadata: {
      source_url: "https://edupub/g10-si.pdf",
      doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10",
      language: "si" as const,
      doc_type: "textbook" as const,
      crop: null,
      chunk_index: index,
      ...extra,
    },
  };
}

describe("textbook chapters", () => {
  it("maps observed chapter titles onto the fixed topic enum", () => {
    expect(LESSON_TOPICS).toContain("soil");
    expect(cleanChapterTitle("1.2.1 බිම් සැකසීම")).toBe("බිම් සැකසීම");
    const tagged = tagTextbookChunks([
      chunk(1, "පෙරවදන"),
      chunk(2, "03 පස\nමෙම පාඩම අධ්‍යයනය කිරීමෙන් ඔබට,\nපස සෑදීම"),
      chunk(3, "පාංශු ජලය පවතින ආකාර"),
      chunk(4, "බෝග වර්‍ගීකරණය මෙම පාඩම අධ්‍යයනය කිරීමෙන් ඔබට,"),
      chunk(5, "වී වගාව මෙම පාඩම අධ්‍යයනය කිරීමෙන් ඔබට,"),
    ]);
    expect(tagged.map((row) => row.tag?.topic ?? row.tag?.crop ?? null)).toEqual([null, "soil", "soil", "crop-classification", "paddy"]);
    expect(tagged[1].tag?.chapter_title).toBe("පස");
    expect(tagged[4].tag).toMatchObject({ crop: "paddy", topic: null, chapter: 10 });
  });

  it("does not treat an end-of-chapter review as a new chapter", () => {
    const tagged = tagTextbookChunks([
      chunk(1, "03 පස\nමෙම පාඩම අධ්‍යයනය කිරීමෙන් ඔබට,"),
      chunk(2, "මෙම පාඩම අධ්‍යයනය කිරීමෙන් පසු ඔබට පස නිර්මාණය වීම"),
    ]);
    expect(tagged[1].tag?.topic).toBe("soil");
  });

  it("keeps an existing crop tag on a general chapter so the v1 crop listing does not shrink", () => {
    const metadata = {
      source_name: "EPD",
      source_url: "https://edupub/g10-si.pdf",
      doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10",
      crop: "cinnamon",
      district: null,
      language: "si" as const,
      published_date: null,
      doc_type: "textbook" as const,
      image_urls: [],
    } satisfies AgriChunkMetadata;
    expect(applyChapterTag(metadata, {
      grade: 10,
      chapter: 3,
      chapter_title: "පස",
      topic: "soil",
      crop: null,
    })).toMatchObject({ crop: "cinnamon", topic: "soil", chapter: 3 });
    expect(applyChapterTag(metadata, {
      grade: 10,
      chapter: 10,
      chapter_title: "වී වගාව",
      topic: null,
      crop: "paddy",
    })).toMatchObject({ crop: "paddy", topic: null, chapter: 10 });
  });
});
