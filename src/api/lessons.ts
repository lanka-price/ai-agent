import { detectCrop } from "../ingestion/crops.js";
import { LESSON_TOPICS, textbookGrade, type LessonTopic } from "../ingestion/textbook-chapters.js";
import type { AgriChunkMetadata, AgriDocType, AgriLanguage } from "../ingestion/types.js";
import { logger } from "../observability/logger.js";
import { agriRepository } from "../repositories/supabase_agri_repository.js";
import { displayLessonChunks, displayLessonText, stripLeadingGlossary } from "./lesson-display.js";

export type LessonLevel = "basic" | "advanced";

export interface LessonRow {
  id: number;
  content: string;
  metadata: AgriChunkMetadata;
}

export interface LessonSummary {
  id: string;
  crop: string;
  title: string;
  summary: string;
  source_count: number;
  level: LessonLevel;
}

export interface LessonDetail {
  id: string;
  crop: string;
  title: string;
  level: LessonLevel;
  language: AgriLanguage;
  chunks: Array<{ content: string; source_url: string }>;
}

export interface LessonQuery {
  crop?: string;
  level?: LessonLevel;
  language?: AgriLanguage;
}

export type LessonTrack = "crop" | "topic";

export interface LessonV2Summary {
  id: string;
  track: LessonTrack;
  title: string;
  summary: string;
  source_count: number;
  level: LessonLevel;
  crop?: string;
  topic?: LessonTopic;
  grade?: 10 | 11;
  chapter?: number;
}

export interface LessonV2Detail {
  id: string;
  track: LessonTrack;
  title: string;
  level: LessonLevel;
  language: AgriLanguage;
  crop?: string;
  topic?: LessonTopic;
  grade?: 10 | 11;
  chapter?: number;
  chunks: Array<{ content: string; source_url: string }>;
}

export interface LessonV2Query extends LessonQuery {
  track?: LessonTrack;
  topic?: string;
}

const CACHE_MS = 15 * 60 * 1000;
const LANGUAGES: AgriLanguage[] = ["si", "en", "ta"];
const LESSON_ID = /^[a-z0-9_]+\.(basic|advanced)\.(si|ta|en)$/;
const TOPIC_ID = /^topic\.[a-z0-9-]+\.(10|11)\.\d{2}\.(si|ta|en)$/;
const TOPIC_SET = new Set<string>(LESSON_TOPICS);

let cache: { at: number; rows: LessonRow[] } | undefined;
let loading: Promise<LessonRow[]> | undefined;

export function clearLessonCache(): void {
  cache = undefined;
  loading = undefined;
}

/** Grade 10-11 is basic, Grade 12-13 is advanced. A crop guide with no school grade is basic. */
export function lessonLevel(docTitle: string, docType: AgriDocType): LessonLevel | null {
  if (/grades?\s*12\s*[-–]\s*13|grade\s*1[23]\b/i.test(docTitle)) return "advanced";
  if (/grade\s*1[01]\b/i.test(docTitle)) return "basic";
  return docType === "guide" ? "basic" : null;
}

function clip(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
}

function lessonId(crop: string, level: LessonLevel, language: AgriLanguage): string {
  return `${crop}.${level}.${language}`;
}

function ordered(rows: LessonRow[]): LessonRow[] {
  return [...rows].sort((a, b) => {
    const url = (a.metadata.source_url ?? "").localeCompare(b.metadata.source_url ?? "");
    if (url) return url;
    const index = (a.metadata.chunk_index ?? a.id) - (b.metadata.chunk_index ?? b.id);
    return index || a.id - b.id;
  });
}

function eligible(row: LessonRow): { crop: string; level: LessonLevel; language: AgriLanguage } | null {
  const crop = row.metadata.crop?.trim();
  const language = row.metadata.language;
  const docType = row.metadata.doc_type;
  if (!crop || (docType !== "textbook" && docType !== "guide")) return null;
  if (language !== "si" && language !== "ta" && language !== "en") return null;
  const level = lessonLevel(row.metadata.doc_title ?? "", docType);
  return level ? { crop, level, language } : null;
}

function grouped(rows: LessonRow[]): Map<string, LessonRow[]> {
  const groups = new Map<string, LessonRow[]>();
  for (const row of rows) {
    const key = eligible(row);
    if (!key) continue;
    const id = lessonId(key.crop, key.level, key.language);
    const list = groups.get(id);
    if (list) list.push(row);
    else groups.set(id, [row]);
  }
  for (const [id, list] of groups) groups.set(id, ordered(list));
  return groups;
}

function shownChunks(rows: LessonRow[]): Array<{ content: string; source_url: string }> {
  return displayLessonChunks(rows.map((row) => ({ content: row.content, source_url: row.metadata.source_url })), rows[0]?.metadata.language);
}

function shownSummary(rows: LessonRow[], clipText: (text: string) => string): string {
  const first = shownChunks(rows)[0]?.content ?? stripLeadingGlossary(displayLessonText(rows[0]?.content ?? "", rows[0]?.metadata.language));
  return clipText(first);
}

function summaryOf(id: string, rows: LessonRow[]): LessonSummary {
  const first = rows[0];
  const [crop, level] = id.split(".") as [string, LessonLevel, AgriLanguage];
  return {
    id,
    crop,
    title: first.metadata.doc_title || crop,
    summary: shownSummary(rows, clip),
    source_count: new Set(rows.map((row) => row.metadata.source_url).filter(Boolean)).size,
    level,
  };
}

function resolveCrop(crop: string | undefined): string | undefined {
  if (!crop?.trim()) return undefined;
  return detectCrop(crop) ?? crop.trim().toLowerCase().replace(/\s+/g, "_");
}

export function listLessons(rows: LessonRow[], query: LessonQuery = {}): { lessons: LessonSummary[]; language?: AgriLanguage } {
  const crop = resolveCrop(query.crop);
  const groups = grouped(rows);
  const matches = (language?: AgriLanguage) => [...groups.entries()]
    .filter(([id]) => {
      const [groupCrop, level, groupLanguage] = id.split(".") as [string, LessonLevel, AgriLanguage];
      if (crop && groupCrop !== crop) return false;
      if (query.level && level !== query.level) return false;
      if (language && groupLanguage !== language) return false;
      return true;
    })
    .map(([id, list]) => summaryOf(id, list))
    .sort((a, b) => a.crop.localeCompare(b.crop) || a.level.localeCompare(b.level) || a.id.localeCompare(b.id));

  if (!query.language) return { lessons: matches() };
  const preferred = matches(query.language);
  if (preferred.length) return { lessons: preferred, language: query.language };
  for (const language of LANGUAGES) {
    if (language === query.language) continue;
    const fallback = matches(language);
    if (fallback.length) return { lessons: fallback, language };
  }
  return { lessons: [], language: query.language };
}

export function lessonDetail(rows: LessonRow[], id: string): LessonDetail | null {
  if (!LESSON_ID.test(id)) return null;
  const list = grouped(rows).get(id);
  if (!list?.length) return null;
  const first = list[0];
  const [crop, level, language] = id.split(".") as [string, LessonLevel, AgriLanguage];
  return {
    id,
    crop,
    title: first.metadata.doc_title || crop,
    level,
    language,
    chunks: shownChunks(list),
  };
}

function clipSummary(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

function topicEligible(row: LessonRow): { topic: LessonTopic; grade: 10 | 11; chapter: number; language: AgriLanguage; level: LessonLevel } | null {
  const topic = row.metadata.topic?.trim();
  const chapter = row.metadata.chapter;
  const language = row.metadata.language;
  const grade = textbookGrade(row.metadata.doc_title ?? "");
  if (!topic || !TOPIC_SET.has(topic) || !chapter || !grade) return null;
  if (language !== "si" && language !== "ta" && language !== "en") return null;
  const level = lessonLevel(row.metadata.doc_title ?? "", row.metadata.doc_type);
  return level ? { topic: topic as LessonTopic, grade, chapter, language, level } : null;
}

function topicId(topic: string, grade: number, chapter: number, language: AgriLanguage): string {
  return `topic.${topic}.${grade}.${String(chapter).padStart(2, "0")}.${language}`;
}

function topicGrouped(rows: LessonRow[]): Map<string, LessonRow[]> {
  const groups = new Map<string, LessonRow[]>();
  for (const row of rows) {
    const key = topicEligible(row);
    if (!key) continue;
    const id = topicId(key.topic, key.grade, key.chapter, key.language);
    const list = groups.get(id);
    if (list) list.push(row);
    else groups.set(id, [row]);
  }
  for (const [id, list] of groups) {
    groups.set(id, [...list].sort((a, b) => (a.metadata.page ?? 0) - (b.metadata.page ?? 0) || (a.metadata.chunk_index ?? a.id) - (b.metadata.chunk_index ?? b.id) || a.id - b.id));
  }
  return groups;
}

function topicSummary(id: string, rows: LessonRow[]): LessonV2Summary {
  const first = rows[0];
  const key = topicEligible(first)!;
  return {
    id,
    track: "topic",
    topic: key.topic,
    grade: key.grade,
    chapter: key.chapter,
    title: first.metadata.chapter_title || key.topic,
    summary: shownSummary(rows, clipSummary),
    source_count: new Set(rows.map((row) => row.metadata.source_url).filter(Boolean)).size,
    level: key.level,
  };
}

function cropSummaries(rows: LessonRow[], query: LessonV2Query, language?: AgriLanguage): LessonV2Summary[] {
  return listLessons(rows, { crop: query.crop, level: query.level }).lessons
    .filter((lesson) => !language || lesson.id.endsWith(`.${language}`))
    .map((lesson) => ({ ...lesson, track: "crop" as const }));
}

export function listLessonsV2(rows: LessonRow[], query: LessonV2Query = {}): { lessons: LessonV2Summary[]; language?: AgriLanguage; track?: LessonTrack } {
  const topic = query.topic?.trim();
  const topicGroups = topicGrouped(rows);
  const matches = (language?: AgriLanguage) => {
    const crops = !query.track || query.track === "crop" ? cropSummaries(rows, query, language) : [];
    const topics = !query.track || query.track === "topic"
      ? [...topicGroups.entries()]
        .filter(([id, list]) => {
          const parts = id.split(".");
          const level = lessonLevel(list[0].metadata.doc_title ?? "", "textbook");
          if (topic && parts[1] !== topic) return false;
          if (query.level && level !== query.level) return false;
          if (language && parts[4] !== language) return false;
          if (query.crop) return false;
          return true;
        })
        .map(([id, list]) => topicSummary(id, list))
        .sort((a, b) => (a.grade ?? 0) - (b.grade ?? 0) || (a.chapter ?? 0) - (b.chapter ?? 0) || a.id.localeCompare(b.id))
      : [];
    return [...crops, ...topics];
  };

  const envelope = (lessons: LessonV2Summary[], language?: AgriLanguage) => ({
    lessons,
    ...(language ? { language } : {}),
    ...(query.track ? { track: query.track } : {}),
  });

  if (!query.language) return envelope(matches());
  const preferred = matches(query.language);
  if (preferred.length) return envelope(preferred, query.language);
  for (const language of LANGUAGES) {
    if (language === query.language) continue;
    const fallback = matches(language);
    if (fallback.length) return envelope(fallback, language);
  }
  return envelope([], query.language);
}

export function lessonDetailV2(rows: LessonRow[], id: string): LessonV2Detail | null {
  if (LESSON_ID.test(id)) {
    const detail = lessonDetail(rows, id);
    return detail ? { ...detail, track: "crop" } : null;
  }
  if (!TOPIC_ID.test(id)) return null;
  const list = topicGrouped(rows).get(id);
  if (!list?.length) return null;
  const first = list[0];
  const key = topicEligible(first)!;
  return {
    id,
    track: "topic",
    topic: key.topic,
    grade: key.grade,
    chapter: key.chapter,
    title: first.metadata.chapter_title || key.topic,
    level: key.level,
    language: key.language,
    chunks: shownChunks(list),
  };
}

/** Reading every lesson chunk takes seconds, so expired rows are served while one shared refresh runs. */
export async function loadLessonRows(): Promise<LessonRow[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  loading ??= agriRepository.lessonRows()
    .then((rows) => {
      cache = { at: Date.now(), rows };
      return rows;
    })
    .finally(() => { loading = undefined; });
  if (!cache) return loading;
  loading.catch((error) => logger.warn({ error: String(error) }, "Lesson refresh failed; serving the previous lessons"));
  return cache.rows;
}
