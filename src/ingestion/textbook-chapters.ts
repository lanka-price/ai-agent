import type { AgriChunkMetadata, AgriLanguage } from "./types.js";

/** Fixed topic slugs taken from Grade 10/11 Agriculture and Food Technology chapter titles. */
export const LESSON_TOPICS = [
  "agri-economics",
  "climate",
  "soil",
  "crop-classification",
  "land-preparation",
  "nursery",
  "water",
  "plant-nutrition",
  "pest-control",
  "propagation",
  "protected-cultivation",
  "farming-systems",
  "postharvest",
  "storage",
  "food-tech",
] as const;

export type LessonTopic = (typeof LESSON_TOPICS)[number];

export interface TextbookChapter {
  grade: 10 | 11;
  chapter: number;
  topic?: LessonTopic;
  crop?: "paddy" | "livestock";
  titles: { si: string; ta: string };
  aliases: string[];
}

export interface ChapterTag {
  grade: 10 | 11;
  chapter: number;
  chapter_title: string;
  topic: LessonTopic | null;
  crop: string | null;
}

export interface TagChunk {
  content: string;
  metadata: Pick<AgriChunkMetadata, "doc_title" | "language" | "doc_type" | "section" | "chunk_index" | "crop" | "source_url">;
}

const SI_START = /මෙම (?:පාඩම|ඒකකය) අධ්යයන(?:ය කිරීමෙන්|යෙන්) [ඔඹ]බට/;
const SI_REVIEW = /මෙම පාඩම අධ්යයනය කිරීමෙන් පසු/;
const TA_START = /C¢u Azv¯õ¯zøuU PØ£u|இந்த அத்தியாயத்தை/;
const TA_REVIEW = /PØÓ ¤ßÚº|PØÓ E\[P|கற்ற பின்|கற்றதன் பின்/;

/** Observed Grade 10/11 chapter titles. Crop chapters stay on the crop track. */
export const TEXTBOOK_CHAPTERS: TextbookChapter[] = [
  { grade: 10, chapter: 1, topic: "agri-economics", titles: { si: "ශ්‍රී ලංකාවේ සංවර්ධනයට කෘෂිකර්මාන්තයේ දායකත්වය", ta: "இலங்கையின் அபிவிருத்தியில் விவசாயத்தின் வகிபாகம்" }, aliases: ["සංවර්ධනයට කෘෂිකර්මාන්තයේ දායකත්වය", "A¤Â¸zv°À ÂÁ\\õ¯zvß ÁQ£õP®", "ÂÁ\\õ¯zvß ÁQ£õP®"] },
  { grade: 10, chapter: 2, topic: "climate", titles: { si: "කෘෂිකාර්මික කටයුතු කෙරෙහි දේශගුණික සාධකවල බලපෑම", ta: "விவசாய நடவடிக்கைகளில் காலநிலைக் காரணிகளின் செல்வாக்கு" }, aliases: ["දේශගුණික සාධකවල බලපෑම", "Põ»{ø»U PõµoPÎß ö\\ÀÁõUS"] },
  { grade: 10, chapter: 3, topic: "soil", titles: { si: "පස", ta: "பயிர்ச் செய்கையில் மண்ணின் செல்வாக்கு" }, aliases: ["03 පස", "©soß ö\\ÀÁõUS", "©soß ö\\\\ÀÁõUS"] },
  { grade: 10, chapter: 4, topic: "crop-classification", titles: { si: "බෝග වර්ගීකරණය", ta: "பயிர் வகைப்படுத்தல்" }, aliases: ["බෝග වර්ගීකරණය", "£°º ÁøP¨£kzuÀ"] },
  { grade: 10, chapter: 5, topic: "land-preparation", titles: { si: "බිම් සැකසීම", ta: "நிலம் பண்படுத்தல்" }, aliases: ["බිම් සැකසීම", "{»® £s£kzuÀ", "{»® £ £kzuÀ"] },
  { grade: 10, chapter: 6, topic: "nursery", titles: { si: "උස් බිම් බෝග සඳහා තවාන් ශිල්ප ක්‍රම", ta: "மேட்டு நிலப் பயிர்களுக்கான நாற்று மேடை நுட்பமுறைகள்" }, aliases: ["තවාන් ශිල්ප ක්‍රම", "|õØÖ÷©øh ~m£•øÓPÒ"] },
  { grade: 10, chapter: 7, topic: "water", titles: { si: "බෝග වගාවේ ජල කළමනාකරණය", ta: "பயிர்ச் செய்கையில் நீர் முகாமைத்துவம்" }, aliases: ["ජල කළමනාකරණය", "}º •Põø©zxÁ®"] },
  { grade: 10, chapter: 8, topic: "plant-nutrition", titles: { si: "ශාක පෝෂණය", ta: "தாவரப் போசணை" }, aliases: ["ශාක පෝෂණය", "uõÁµ¨ ÷£õ\\øn", "uõÁµ¨ ÷£õ\\\\øn"] },
  { grade: 10, chapter: 9, topic: "pest-control", titles: { si: "පළිබෝධ පාලනය", ta: "பயிர்ப் பீடை முகாமைத்துவம்" }, aliases: ["පළිබෝධ පාලනය", "£°º¨ ¥øh •Põø©zxÁ®"] },
  { grade: 10, chapter: 10, crop: "paddy", titles: { si: "වී වගාව", ta: "நெற்பயிர்ச் செய்கை" }, aliases: ["වී වගාව", "ö|Ø£°ºa ö\\´øP", "ö|Ø£°ºa ö\\\\´øP"] },
  { grade: 11, chapter: 1, topic: "propagation", titles: { si: "ශාක ප්‍රචාරණය", ta: "தாவர இனப்பெருக்கம்" }, aliases: ["ශාක ප්‍රචාරණය", "uõÁ CÚ¨ö£¸UPÀ", "uõÁ CÚ¨ö£¸UPÀ"] },
  { grade: 11, chapter: 2, topic: "protected-cultivation", titles: { si: "පාලිත තත්ත්ව යටතේ බෝග වගාව", ta: "ஆளுகை நிபந்தனைகளின் கீழான பயிர்ச்செய்கை" }, aliases: ["පාලිත තත්ත්ව යටතේ බෝග වගාව", "BÐøP {£¢uøÚPÎß"] },
  { grade: 11, chapter: 3, topic: "farming-systems", titles: { si: "ගොවිතැන් ක්‍රම හා වගා රටා", ta: "பயிர்ச்செய்கை முறைகளும் பயிர்ச்செய்கைக் கோலங்களும்" }, aliases: ["ගොවිතැන් ක්‍රම හා වගා රටා", "£°ºaö\\´øP •øÓPÐ®", "£°ºaö\\\\´øP •øÓPÐ®"] },
  { grade: 11, chapter: 4, topic: "postharvest", titles: { si: "කෘෂි බෝගවල පසු අස්වනු හානිය", ta: "விவசாய விளைபொருள்களில் அறுவடைக்குப் பிந்திய தொழினுட்பம்" }, aliases: ["පසු අස්වනු හානිය", "AÖÁøhUS¨ ¤¢v¯ öuõÈÝm£®"] },
  { grade: 11, chapter: 5, topic: "food-tech", titles: { si: "මානව පෝෂණය", ta: "மனித போசணை" }, aliases: ["මානව පෝෂණය", "©Ûu ÷£õ\\øn", "©Ûu ÷£õ\\\\øn"] },
  { grade: 11, chapter: 6, topic: "food-tech", titles: { si: "ආහාර නරක් වීම හා විෂ වීම", ta: "உணவு பழுதடைதல்" }, aliases: ["ආහාර නරක් වීම", "EnÄ £ÊuøhuÀ"] },
  { grade: 11, chapter: 7, topic: "storage", titles: { si: "ආහාර පරිරක්ෂණය", ta: "உணவு நற்காப்பு" }, aliases: ["ආහාර පරිරක්ෂණය", "EnÄ |ØPõ¨¦"] },
  { grade: 11, chapter: 8, crop: "livestock", titles: { si: "සත්ත්ව පාලනය", ta: "கால்நடை வளர்ப்பு" }, aliases: ["සත්ත්ව පාලනය", "PõÀ|øh ÁÍº¨¦"] },
  { grade: 11, chapter: 9, topic: "food-tech", titles: { si: "ආහාර ඇසුරුම්කරණය හා ලේබල් කිරීම", ta: "உணவைப் பொதியிடலும் சுட்டுத்துண்டிடலும்" }, aliases: ["ආහාර ඇසුරුම්කරණය", "EnøÁ¨ ö£õv°h¾®"] },
  { grade: 11, chapter: 10, topic: "food-tech", titles: { si: "ආහාරවල ගුණාත්මකභාවය", ta: "உணவின் தரம்" }, aliases: ["ගුණාත්මකභාවය", "EnÂß u®"] },
];

export function textbookGrade(docTitle: string): 10 | 11 | null {
  if (/grade\s*10\b/i.test(docTitle)) return 10;
  if (/grade\s*11\b/i.test(docTitle)) return 11;
  return null;
}

/** Strip leading chapter numbers such as 01, 1.2.1, or 10. */
export function cleanChapterTitle(heading: string): string {
  return heading.replace(/^\s*(?:\d{1,2}(?:\.\d+){0,3}[.)]?\s+)+/, "").replace(/\s+/g, " ").trim();
}

/** Drop zero-width joiners so textbook spellings like වර්‍ග match වර්ග. */
function fold(text: string): string {
  return text.replace(/[\u200B-\u200D\uFEFF]/g, "");
}

function haystack(chunk: TagChunk): string {
  return fold(`${chunk.metadata.section ?? ""}\n${chunk.content}`);
}

function isReview(text: string): boolean {
  return SI_REVIEW.test(text) || TA_REVIEW.test(text);
}

function isChapterStart(text: string): boolean {
  if (isReview(text)) return false;
  return SI_START.test(text) || TA_START.test(text);
}

function matchChapter(text: string, grade: 10 | 11): TextbookChapter | undefined {
  const chapters = TEXTBOOK_CHAPTERS.filter((chapter) => chapter.grade === grade);
  const numbered = text.match(/(?:^|\n)\s*0?(\d{1,2})\s+(?!\d)/);
  if (numbered) {
    const found = chapters.find((chapter) => chapter.chapter === Number(numbered[1]));
    if (found) return found;
  }
  const firstLine = cleanChapterTitle(text.split("\n").find((line) => line.trim()) ?? "");
  let best: TextbookChapter | undefined;
  let bestLength = 0;
  for (const chapter of chapters) {
    for (const alias of [chapter.titles.si, chapter.titles.ta, ...chapter.aliases]) {
      const folded = fold(alias);
      const hit = folded.length < 4 ? firstLine === folded : text.includes(folded);
      if (hit && folded.length > bestLength) {
        best = chapter;
        bestLength = folded.length;
      }
    }
  }
  return best;
}

function titleFor(chapter: TextbookChapter, language: AgriLanguage): string {
  return language === "ta" ? chapter.titles.ta : chapter.titles.si;
}

function tagOneBook<T extends TagChunk>(chunks: T[]): Array<T & { tag: ChapterTag | null }> {
  const ordered = [...chunks].sort((a, b) => (a.metadata.chunk_index ?? 0) - (b.metadata.chunk_index ?? 0));
  let current: ChapterTag | null = null;
  const tagged = new Map<T, ChapterTag | null>();
  for (const chunk of ordered) {
    const grade = textbookGrade(chunk.metadata.doc_title ?? "");
    const language = chunk.metadata.language;
    if (chunk.metadata.doc_type !== "textbook" || !grade || (language !== "si" && language !== "ta")) {
      tagged.set(chunk, null);
      continue;
    }
    const text = haystack(chunk);
    if (isChapterStart(text)) {
      const chapter = matchChapter(text, grade);
      if (chapter) {
        current = {
          grade,
          chapter: chapter.chapter,
          chapter_title: titleFor(chapter, language),
          topic: chapter.topic ?? null,
          crop: chapter.crop ?? null,
        };
      }
    }
    tagged.set(chunk, current);
  }
  return chunks.map((chunk) => ({ ...chunk, tag: tagged.get(chunk) ?? null }));
}

/** Walk each book's chunks in order and carry the current chapter heading forward. */
export function tagTextbookChunks<T extends TagChunk>(chunks: T[]): Array<T & { tag: ChapterTag | null }> {
  const books = new Map<string, T[]>();
  for (const chunk of chunks) {
    const key = chunk.metadata.source_url ?? chunk.metadata.doc_title ?? "";
    const list = books.get(key) ?? [];
    list.push(chunk);
    books.set(key, list);
  }
  const tagged = new Map<T, ChapterTag | null>();
  for (const list of books.values()) {
    const ordered = tagOneBook(list);
    list.forEach((chunk, index) => tagged.set(chunk, ordered[index]?.tag ?? null));
  }
  return chunks.map((chunk) => ({ ...chunk, tag: tagged.get(chunk) ?? null }));
}

export function applyChapterTag(metadata: AgriChunkMetadata, tag: ChapterTag | null): AgriChunkMetadata {
  if (!tag) {
    const { topic: _topic, chapter: _chapter, chapter_title: _title, ...rest } = metadata;
    return rest;
  }
  return {
    ...metadata,
    // Crop-chapter tags replace a sparse autotag. General chapters keep any existing crop so v1 listings stay put.
    crop: tag.crop ?? metadata.crop,
    topic: tag.topic,
    chapter: tag.chapter,
    chapter_title: tag.chapter_title,
  };
}

export function countTopicChunks(chunks: TagChunk[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const chunk of tagTextbookChunks(chunks)) {
    const key = chunk.tag?.topic ?? (chunk.tag?.crop ? `crop:${chunk.tag.crop}` : "untagged");
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
