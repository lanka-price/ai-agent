import { getSupabasePublicClient } from "../infrastructure/database/supabase/client.js";
import { warningIsActive } from "../graphs/farmer/agri-search.js";
import { districtName } from "../ingestion/parsers/disaster.js";
import { agriRepository } from "../repositories/supabase_agri_repository.js";
import type { AgriChunkMetadata, AgriLanguage } from "../ingestion/types.js";

export type NewsItemType = "warning" | "price" | "content";

export interface NewsItem {
  type: NewsItemType;
  title: string;
  summary: string;
  url?: string;
  issued_at: string;
}

export interface NewsFeed {
  items: NewsItem[];
  language: AgriLanguage;
  district?: string;
}

export interface WarningRow {
  content: string;
  metadata: AgriChunkMetadata;
}

export interface PriceRow {
  date: string;
  commodity_id: number;
  commodity_name: string;
  price_avg: number;
}

export interface ContentRow {
  id: number;
  content: string;
  metadata: AgriChunkMetadata;
}

export interface NewsSources {
  warnings: WarningRow[];
  prices: PriceRow[];
  content: ContentRow[];
}

const CACHE_MS = 15 * 60 * 1000;
const LANGUAGES = new Set<AgriLanguage>(["si", "ta", "en"]);
const MIN_MOVE = 0.02;

const cache = new Map<string, { at: number; feed: NewsFeed }>();

export function clearNewsCache(): void {
  cache.clear();
}

function clip(text: string, max = 240): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

function iso(value: string | null | undefined): string {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
}

function warningTitle(content: string): string {
  const text = content.replace(/^Met Department (?:forecast|advisory)[^:]*:\s*/i, "").replace(/\s+/g, " ").trim();
  const sentences = text.split(/(?<=[.!?])\s+/).filter((line) => line.length > 40 && !/Temperature \(0C\)|Relative Humidity/i.test(line));
  const useful = sentences.find((line) => /rain|shower|flood|landslide|wind|heavy|alert|warning|avoid|precaution|lightning/i.test(line));
  return clip(useful || sentences[0] || text, 90);
}

function warningMatches(metadata: AgriChunkMetadata, district?: string): boolean {
  if (!district) return true;
  const place = metadata.district?.trim();
  if (!place) return true;
  return place.toLowerCase() === district.toLowerCase();
}

export function warningItems(rows: WarningRow[], district: string | undefined, now: number): NewsItem[] {
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const row of rows) {
    if (!warningIsActive({ ...row.metadata, doc_type: row.metadata.doc_type ?? "disaster_warning" }, now)) continue;
    if (!warningMatches(row.metadata, district)) continue;
    if ((row.metadata.event_key ?? "").includes(":sea")) continue;
    if (/Temperature \(0C\) Relative Humidity/i.test(row.content)) continue;
    const key = row.metadata.event_key || `${row.metadata.event_type}:${row.metadata.district ?? "island"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const source = row.metadata.source_name || "DMC";
    const heading = row.metadata.doc_title?.trim();
    const title = heading && !/^weather forecast$/i.test(heading) ? heading : warningTitle(row.content);
    items.push({
      type: "warning",
      title,
      summary: clip(`${source}. ${row.content}`, 400),
      ...(row.metadata.source_url ? { url: row.metadata.source_url } : {}),
      issued_at: iso(row.metadata.issued_at ?? row.metadata.published_date),
    });
  }
  return items.slice(0, 5);
}

function meanByCommodity(rows: PriceRow[], date: string): Map<number, { name: string; price: number }> {
  const sums = new Map<number, { name: string; total: number; count: number }>();
  for (const row of rows) {
    if (row.date !== date || !Number.isFinite(row.price_avg) || row.price_avg <= 0) continue;
    const current = sums.get(row.commodity_id) ?? { name: row.commodity_name, total: 0, count: 0 };
    current.total += row.price_avg;
    current.count += 1;
    sums.set(row.commodity_id, current);
  }
  return new Map([...sums.entries()].map(([id, value]) => [id, { name: value.name, price: value.total / value.count }]));
}

export function priceItems(rows: PriceRow[]): NewsItem[] {
  const dates = [...new Set(rows.map((row) => row.date))].sort().reverse();
  if (dates.length < 2) return [];
  const latest = meanByCommodity(rows, dates[0]);
  const previous = meanByCommodity(rows, dates[1]);
  const movers = [...latest.entries()].flatMap(([id, now]) => {
    const before = previous.get(id);
    if (!before || before.price <= 0) return [];
    const change = (now.price - before.price) / before.price;
    if (Math.abs(change) < MIN_MOVE) return [];
    return [{ name: now.name, change, issued_at: `${dates[0]}T00:00:00.000Z` }];
  }).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 3);

  return movers.map((mover) => {
    const pct = Math.round(mover.change * 1000) / 10;
    const sign = pct > 0 ? "+" : "";
    return {
      type: "price" as const,
      title: `${mover.name} ${sign}${pct}%`,
      summary: `${mover.name} wholesale average moved ${sign}${pct}% from the previous market day.`,
      issued_at: mover.issued_at,
    };
  });
}

export function contentItems(rows: ContentRow[], language?: AgriLanguage): NewsItem[] {
  const preferred = language ? rows.filter((row) => row.metadata.language === language) : rows;
  const pool = preferred.length ? preferred : rows;
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const row of pool) {
    const url = row.metadata.video_url || row.metadata.source_url;
    const key = url || `${row.metadata.doc_title}:${row.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      type: "content",
      title: row.metadata.video_title || row.metadata.doc_title || "Guide",
      summary: clip(row.content, 200),
      ...(url ? { url } : {}),
      issued_at: iso(row.metadata.published_at ?? row.metadata.published_date),
    });
    if (items.length >= 5) break;
  }
  return items;
}

export function assembleNews(sources: NewsSources, query: { language: AgriLanguage; district?: string }, now = Date.now()): NewsFeed {
  return {
    items: [
      ...warningItems(sources.warnings, query.district, now),
      ...priceItems(sources.prices),
      ...contentItems(sources.content, query.language),
    ],
    language: query.language,
    ...(query.district ? { district: query.district } : {}),
  };
}

async function loadPrices(): Promise<PriceRow[]> {
  const client = getSupabasePublicClient();
  const latest = await client.from("historical_prices").select("date").order("date", { ascending: false }).limit(1);
  if (latest.error) throw latest.error;
  const latestDate = latest.data?.[0]?.date as string | undefined;
  if (!latestDate) return [];
  const previous = await client.from("historical_prices").select("date").lt("date", latestDate).order("date", { ascending: false }).limit(1);
  if (previous.error) throw previous.error;
  const previousDate = previous.data?.[0]?.date as string | undefined;
  const dates = previousDate ? [latestDate, previousDate] : [latestDate];
  const rows = await client.from("historical_prices")
    .select("date,commodity_id,commodity_name,price_avg")
    .in("date", dates)
    .limit(2000);
  if (rows.error) throw rows.error;
  return (rows.data ?? []) as PriceRow[];
}

export async function loadNewsSources(language: AgriLanguage = "si"): Promise<NewsSources> {
  const [warnings, prices, preferred] = await Promise.all([
    agriRepository.warningRows(),
    loadPrices().catch(() => [] as PriceRow[]),
    agriRepository.freshCorpusRows(80, language),
  ]);
  const content = preferred.length ? preferred : await agriRepository.freshCorpusRows();
  return { warnings, prices, content };
}

export function resolveNewsQuery(languageRaw: unknown, districtRaw: unknown): { language: AgriLanguage; district?: string } | { error: string } {
  const language = typeof languageRaw === "string" && LANGUAGES.has(languageRaw as AgriLanguage)
    ? languageRaw as AgriLanguage
    : languageRaw == null || languageRaw === ""
      ? "si"
      : null;
  if (!language) return { error: "INVALID_LANGUAGE" };
  if (districtRaw == null || districtRaw === "") return { language };
  if (typeof districtRaw !== "string") return { error: "INVALID_DISTRICT" };
  const district = districtName(districtRaw);
  if (!district) return { error: "INVALID_DISTRICT" };
  return { language, district };
}

export async function getNewsFeed(
  query: { language: AgriLanguage; district?: string },
  load: (language: AgriLanguage) => Promise<NewsSources> = loadNewsSources,
): Promise<NewsFeed> {
  const key = `${query.language}|${query.district ?? ""}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.feed;
  const feed = assembleNews(await load(query.language), query);
  cache.set(key, { at: Date.now(), feed });
  return feed;
}
