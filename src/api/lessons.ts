import { detectCrop } from "../ingestion/crops.js";
import type { AgriChunkMetadata, AgriDocType, AgriLanguage } from "../ingestion/types.js";
import { agriRepository } from "../repositories/supabase_agri_repository.js";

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

const CACHE_MS = 15 * 60 * 1000;
const LANGUAGES: AgriLanguage[] = ["si", "en", "ta"];
const LESSON_ID = /^[a-z0-9_]+\.(basic|advanced)\.(si|ta|en)$/;

let cache: { at: number; rows: LessonRow[] } | undefined;

export function clearLessonCache(): void {
  cache = undefined;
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

function summaryOf(id: string, rows: LessonRow[]): LessonSummary {
  const first = rows[0];
  const [crop, level] = id.split(".") as [string, LessonLevel, AgriLanguage];
  return {
    id,
    crop,
    title: first.metadata.doc_title || crop,
    summary: clip(first.content),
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
    chunks: list.map((row) => ({ content: row.content, source_url: row.metadata.source_url })),
  };
}

export async function loadLessonRows(): Promise<LessonRow[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const rows = await agriRepository.lessonRows();
  cache = { at: Date.now(), rows };
  return rows;
}
