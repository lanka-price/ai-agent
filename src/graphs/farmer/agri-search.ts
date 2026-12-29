import { config } from "../../config/index.js";
import { detectCrop } from "../../ingestion/crops.js";
import { pestTopics } from "../../ingestion/pest-topics.js";
import { logger } from "../../observability/logger.js";
import { agriRepository, type AgriMatch, type AgriMatchFilter } from "../../repositories/supabase_agri_repository.js";
import type { EvidenceExcerpt, JudgedRelevance, RetrievalNeed } from "./relevance.js";

export interface AgriSearchDeps {
  embedQuery: (query: string) => Promise<number[]>;
  match: (embedding: number[], query: string, count: number, filter?: AgriMatchFilter) => Promise<AgriMatch[]>;
  now?: () => number;
  /** Embedding provider that produced the query vector; picks the score cutoff. */
  provider?: () => string;
}

export interface AgriBlock {
  id: string;
  title: string;
  source: string;
  text: string;
  url: string;
  relevanceType: JudgedRelevance["relevanceType"];
  image_urls?: string[];
  video_url?: string;
  video_title?: string;
  thumbnail_url?: string;
  video_duration_seconds?: number;
  published_date?: string;
  doc_type?: string;
  district?: string;
  event_type?: string;
  severity?: "low" | "moderate" | "high" | "critical" | null;
  issued_at?: string;
  valid_until?: string;
  quality?: string;
}

export type AgriSearchOutcome =
  | { kind: "hit"; blocks: AgriBlock[]; topScore: number }
  | { kind: "fallback"; reason: "LOW_SCORE" | "NO_MATCH_FOR_CROP" | "FRESH_DATA_NEEDED" | "PRICE_QUESTION" | "JUDGED_IRRELEVANT" | "UNAVAILABLE"; topScore?: number };

/** Below this blended score the corpus has nothing on the question. */
export const AGRI_MIN_SCORE = 0.35;

export function agriMinScore(provider: string): number {
  const cutoffs: Record<string, number> = { gemini: config.agriMinScoreGemini, cohere: config.agriMinScoreCohere };
  return cutoffs[provider] ?? AGRI_MIN_SCORE;
}
const MAX_BLOCKS = 3;
const MAX_IMAGES = 3;
const TEXT_LIMIT = 480;

const WANTS_FRESH = /\b(?:today|tonight|tomorrow|now|right now|current(?:ly)?|latest|this week|at the moment)\b|අද|හෙට|දැන්|මේ\s?දින|මේ\s?සතියේ|இன்று|நாளை|தற்போது|இப்போது/iu;
const CONDITIONS = /\b(?:flood|landslide|rain(?:fall)?|weather|warning|alert|cyclone|storm|drought|water level|spill|tsunami)\b|ගංවතුර|නායයෑම|වැසි|කාලගුණ|අනතුරු|නියඟ|සුළි|ජල මට්ටම|வெள்ள|மண்சரிவு|மழை|வானிலை|எச்சரிக்கை|வறட்சி/iu;
const PRICE = /\b(?:price|prices|cost|rate|rs\.?|rupees?|market rate)\b|මිල|ගණන්|විකුණ|விலை/iu;
const WANTS_VIDEO = /වීඩියෝ|video|காணொளி|youtube/iu;

const defaultDeps: AgriSearchDeps = {
  embedQuery: (query) => agriRepository.embedQuery(query),
  match: (embedding, query, count, filter) => agriRepository.matchDocuments(embedding, query, count, filter),
  provider: () => (config.embeddingProvider === "cohere" ? "cohere" : "gemini"),
};

function sameDistrict(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase("en") === b.trim().toLocaleLowerCase("en");
}

const FRESH_WARNING_MS = 72 * 3600_000;

/**
 * A warning is active when its validity end is still in the future. A past `valid_until` excludes
 * it no matter how recently it was issued. With no `valid_until` at all, the issue time decides:
 * older than 72 h it is history, newer it is still worth showing.
 */
export function warningIsActive(fields: { doc_type?: string; valid_until?: string | null; issued_at?: string | null; published_date?: string | null }, now: number): boolean {
  if (fields.doc_type !== "disaster_warning") return false;
  const until = Date.parse(fields.valid_until ?? "");
  if (Number.isFinite(until)) return until >= now;
  const issued = Date.parse(fields.issued_at ?? fields.published_date ?? "");
  return Number.isFinite(issued) && now - issued <= FRESH_WARNING_MS;
}

function isFreshWarning(hit: AgriMatch, now: number): boolean {
  return warningIsActive(hit.metadata, now);
}

/**
 * Hybrid search over agri_documents. A hit must clear the score floor, match the crop the farmer named,
 * not contradict their district, and, when a relevance judge is available, be judged relevant.
 * Anything else returns a fallback so the archive path answers instead.
 */
export async function searchAgriCorpus(
  query: string,
  need: RetrievalNeed | undefined,
  judge: ((items: EvidenceExcerpt[], need: RetrievalNeed) => Promise<JudgedRelevance[] | undefined>) | undefined,
  deps: AgriSearchDeps = defaultDeps,
): Promise<AgriSearchOutcome> {
  const asked = `${query} ${need?.originalMessage ?? ""}`;
  if (PRICE.test(asked)) return { kind: "fallback", reason: "PRICE_QUESTION" };
  const crop = detectCrop(need?.crop, query);
  const askedTopics = pestTopics(asked);
  const now = (deps.now ?? Date.now)();
  const wantsConditions = CONDITIONS.test(asked) && (WANTS_FRESH.test(asked) || /\b(?:warning|alert)\b|අනතුරු|எச்சரிக்கை/iu.test(asked));
  const filter: AgriMatchFilter = {};
  if (wantsConditions) {
    filter.doc_type = "disaster_warning";
    filter.published_after = new Date(now - 7 * 24 * 3600_000).toISOString().slice(0, 10);
    if (need?.district) filter.district = need.district;
  }
  if (askedTopics.length && crop && !wantsConditions) filter.crop = crop;
  let hits: AgriMatch[];
  try {
    // Other crops' chunks can share the farmer's words; a wider pool leaves room after the crop gate.
    hits = await deps.match(await deps.embedQuery(query), query, crop ? 24 : 8, filter);
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message.slice(0, 200) : String(error) }, "Agri corpus search unavailable");
    return { kind: "fallback", reason: "UNAVAILABLE" };
  }
  const topScore = hits[0]?.score ?? 0;
  const provider = deps.provider?.() ?? "gemini";
  const minScore = agriMinScore(provider);
  const candidates = hits.length;
  hits = hits.filter((hit) => hit.score >= minScore);
  logger.info({ provider, minScore, topScore: Number(topScore.toFixed(3)), kept: hits.length, candidates }, "Agri corpus score cutoff applied");
  if (!hits.length) return { kind: "fallback", reason: "LOW_SCORE", topScore };

  if (crop) hits = hits.filter((hit) => !hit.metadata.crop || hit.metadata.crop === crop);
  if (need?.district) hits = hits.filter((hit) => !hit.metadata.district || sameDistrict(hit.metadata.district, need.district!));
  // Guide queries rank crop videos below the first eight hits. A video question still needs that card.
  const videoPool = hits;
  if (crop) hits = hits.slice(0, 8);
  if (WANTS_VIDEO.test(asked) && !hits.some((hit) => hit.metadata.video_url)) {
    const video = videoPool.find((hit) => hit.metadata.video_url && (!crop || hit.metadata.crop === crop))
      ?? videoPool.find((hit) => hit.metadata.video_url);
    if (video) hits = hits.length < 8 ? [...hits, video] : [...hits.slice(0, 7), video];
  }
  if (!hits.length) return { kind: "fallback", reason: "NO_MATCH_FOR_CROP", topScore };

  if (wantsConditions) {
    // An expired warning is history, not a forecast.
    hits = hits.filter((hit) => hit.metadata.doc_type !== "disaster_warning" || isFreshWarning(hit, now));
    if (!hits.some((hit) => isFreshWarning(hit, now))) return { kind: "fallback", reason: "FRESH_DATA_NEEDED", topScore };
  }

  const relevance = new Map<string, JudgedRelevance["relevanceType"]>();
  if (judge && need) {
    try {
      const judged = await judge(hits.slice(0, 6).map((hit) => ({
        id: `agri:${hit.id}`,
        title: `${hit.metadata.doc_title}${hit.metadata.crop ? ` (${hit.metadata.crop})` : ""}`,
        text: hit.content.slice(0, 400),
        source: hit.metadata.source_name,
      })), need);
      if (judged?.length) {
        for (const item of judged) relevance.set(item.id, item.relevant ? item.relevanceType : "irrelevant");
        const retrieved = hits;
        hits = hits.filter((hit) => {
          const type = relevance.get(`agri:${hit.id}`);
          return type === undefined || (type !== "irrelevant" && type !== "background");
        });
        // A video the judge set aside is still a verified card for this crop. Keep one so presentation can show it.
        const video = retrieved.find((hit) => hit.metadata.video_url);
        if (video && !hits.some((hit) => hit.id === video.id)) hits = [...hits, video];
        if (!hits.length) return { kind: "fallback", reason: "JUDGED_IRRELEVANT", topScore };
      }
    } catch {
      // The score, crop and district gates still hold without the judge.
    }
  }

  // A picture of another pest misleads more than no picture: when the farmer names a pest or disease,
  // only pictures tagged with it are shown.
  const shows = (meta: AgriMatch["metadata"], index: number) =>
    !askedTopics.length || (meta.image_topics?.[index] ?? "").split(",").some((topic) => askedTopics.includes(topic));
  let imageBudget = MAX_IMAGES;
  let videoUsed = false;
  // Untagged guides can outrank a crop video. Keep that video inside the returned blocks.
  const shown = hits.slice(0, MAX_BLOCKS);
  if (!shown.some((hit) => hit.metadata.video_url)) {
    const video = hits.find((hit) => hit.metadata.video_url);
    if (video) {
      if (shown.length < MAX_BLOCKS) shown.push(video);
      else shown[shown.length - 1] = video;
    }
  }
  const blocks = shown.map((hit): AgriBlock => {
    const meta = hit.metadata;
    const pictures = [...(meta.image_urls ?? []).filter((_, index) => shows(meta, index)), ...(meta.thumbnail_url ? [meta.thumbnail_url] : [])]
      .filter((url) => /^https:\/\//i.test(url)).slice(0, imageBudget);
    imageBudget -= pictures.length;
    const video = !videoUsed && meta.video_url ? meta.video_url : undefined;
    if (video) videoUsed = true;
    const title = meta.section && meta.section !== meta.doc_title ? `${meta.doc_title} — ${meta.section}` : meta.doc_title;
    return {
      id: `agri:${hit.id}`,
      title: title.slice(0, 200),
      source: meta.source_name,
      text: hit.content.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim().slice(0, TEXT_LIMIT),
      url: meta.source_url,
      relevanceType: relevance.get(`agri:${hit.id}`) ?? (crop && meta.crop === crop ? "direct" : "supporting"),
      ...(pictures.length ? { image_urls: pictures } : {}),
      ...(video ? {
        video_url: video,
        video_title: meta.doc_title,
        ...(meta.video_duration_seconds ? { video_duration_seconds: meta.video_duration_seconds } : {}),
        ...(meta.thumbnail_url ? { thumbnail_url: meta.thumbnail_url } : {}),
      } : {}),
      ...(meta.published_date ? { published_date: meta.published_date } : {}),
      ...(meta.doc_type ? { doc_type: meta.doc_type } : {}),
      ...(meta.district ? { district: meta.district } : {}),
      ...(meta.event_type ? { event_type: meta.event_type } : {}),
      ...(meta.severity !== undefined ? { severity: meta.severity } : {}),
      ...(meta.issued_at ? { issued_at: meta.issued_at } : {}),
      ...(meta.valid_until ? { valid_until: meta.valid_until } : {}),
      ...(meta.quality && meta.quality !== "ok" ? { quality: meta.quality } : {}),
    };
  });
  return { kind: "hit", blocks, topScore };
}
