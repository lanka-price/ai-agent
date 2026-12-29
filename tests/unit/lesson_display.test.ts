import { describe, expect, it } from "vitest";
import { displayLessonChunks, displayLessonText, stripLeadingGlossary } from "../../src/api/lesson-display.js";
import { shreeToUnicode } from "../../src/ingestion/parsers/shree-tamil.js";
import { lessonDetailV2, listLessonsV2, type LessonRow } from "../../src/api/lessons.js";
import type { AgriChunkMetadata } from "../../src/ingestion/types.js";

describe("Tamil Shree-Lipi lesson display", () => {
  it("converts SHREE-TAM7 textbook tokens and leaves English words alone", () => {
    expect(shreeToUnicode("uªÌ")).toBe("தமிழ்");
    expect(shreeToUnicode("ÂÁ\\õ¯•® EnÄz öuõÈÝm£Â¯¾®")).toBe("விவசாயமும் உணவுத் தொழினுட்பவியலும்");
    expect(shreeToUnicode("PõÀ|øh ÁÍº¨¦")).toBe("கால்நடை வளர்ப்பு");
    expect(shreeToUnicode("தாவர\u008a இனப்பெருக்கம்")).toBe("தாவர\u008a இனப்பெருக்கம்");
    expect(shreeToUnicode("uõÁ\u008a CÚ¨ö£¸UPÀ")).toBe("தாவர இனப்பெருக்கல்");
    expect(displayLessonText("¥øh - Pest Management", "ta")).toBe("பீடை - Pest Management");
  });
});

describe("leading glossary strip", () => {
  it("opens the Grade 10 soil lesson on the chapter heading", () => {
    const opening = "පාරිභාෂික ශබ්දමාලාව\n03 පස\nමෙම පාඩම අධ්‍යයනය කිරීමෙන් ඔබට,\n• පස සෑදීමේ ක්‍රියාවලිය";
    expect(stripLeadingGlossary(opening).startsWith("03 පස")).toBe(true);
    expect(stripLeadingGlossary(opening)).toContain("මෙම පාඩම");
    expect(stripLeadingGlossary("01 ශ්‍රී ලංකාවේ සංවර්ධනයට\nමෙම පාඩම අධ්‍යයනය කිරීමෙන් ඔබට,")).toContain("මෙම පාඩම");
  });

  it("serves a soil topic lesson without the previous glossary", () => {
    const metadata = {
      source_name: "EPD",
      source_url: "https://edupub/g10.pdf",
      doc_title: "කෘෂි හා ආහාර තාක්ෂණය – Grade 10",
      crop: null,
      topic: "soil",
      chapter: 3,
      chapter_title: "පස",
      district: null,
      language: "si" as const,
      published_date: null,
      doc_type: "textbook" as const,
      image_urls: [],
      page: 44,
      chunk_index: 1,
    } satisfies AgriChunkMetadata;
    const rows: LessonRow[] = [{
      id: 1,
      content: "පාරිභාෂික ශබ්දමාලාව\n03 පස\nමෙම පාඩම අධ්‍යයනය කිරීමෙන් ඔබට,\n• පස සෑදීම",
      metadata,
    }];
    const listed = listLessonsV2(rows, { track: "topic", language: "si" });
    expect(listed.lessons[0].summary.startsWith("03 පස")).toBe(true);
    expect(lessonDetailV2(rows, "topic.soil.10.03.si")?.chunks[0].content.startsWith("03 පස")).toBe(true);
    expect(displayLessonChunks([{ content: rows[0].content, source_url: metadata.source_url }], "si")[0].content).not.toMatch(/පාරිභාෂික/);
  });
});
