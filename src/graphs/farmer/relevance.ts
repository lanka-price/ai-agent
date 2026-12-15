import { GAZETTEER } from "./locations.js";
import { retrievalQuery, type FarmerUnderstanding } from "./understanding.js";

export interface RetrievalNeed {
  task: string;
  location?: string;
  district?: string;
  crop?: string;
  query: string;
  informationNeeds: string[];
  originalMessage: string;
}

export interface EvidenceRelevance {
  relevant: boolean;
  relevanceType: "direct" | "supporting" | "background" | "irrelevant";
  matchedEntities: string[];
  matchedNeeds: string[];
}

export interface JudgedRelevance extends EvidenceRelevance {
  id: string;
}

export interface EvidenceExcerpt {
  id: string;
  title?: string;
  text: string;
  source?: string;
}

const RANK = { direct: 0, supporting: 1, background: 2, irrelevant: 3 } as const;

const FOREIGN_SUBJECT = /\b(venezuela|bolivia|bolivarian|brazil|kenya|nigeria|ethiopia|peru|colombia|mexico|argentina|caribbean|latin america|latinamerica)\b/i;
const SRI_LANKA = /sri lanka|srilanka|ceylon|ශ්‍රී ලංකා|இலங்கை/i;
const GROWING = /cultiv|vegetable|planting|suitab|calendar|season|crop|බෝග|වගා|வள|பயிர்/i;

function haystack(excerpt: Pick<EvidenceExcerpt, "title" | "source" | "text">): string {
  return `${excerpt.title ?? ""} ${excerpt.source ?? ""} ${excerpt.text}`.toLocaleLowerCase("en");
}

function mentions(hay: string, name: string): boolean {
  const needle = name.toLocaleLowerCase("en");
  if (needle.length < 3) return false;
  return hay.includes(needle);
}

/** Towns named in the text. District words are handled separately. */
export function placesInText(text: string): Array<{ name: string; district: string }> {
  const hay = text.toLocaleLowerCase("en");
  const found: Array<{ name: string; district: string }> = [];
  for (const place of GAZETTEER) {
    if ([place.name, ...place.aliases].some((name) => mentions(hay, name))) found.push({ name: place.name, district: place.district });
  }
  return found;
}

export function assessExcerpt(excerpt: EvidenceExcerpt, need: RetrievalNeed): EvidenceRelevance {
  const hay = haystack(excerpt);
  const location = need.location?.trim();
  const district = need.district?.trim();
  const crop = need.crop?.trim();
  const places = placesInText(hay);
  const matchedEntities = places
    .filter((place) => (location && place.name.toLocaleLowerCase("en") === location.toLocaleLowerCase("en")) || (district && place.district.toLocaleLowerCase("en") === district.toLocaleLowerCase("en")))
    .map((place) => place.name);
  const conflicting = places.filter((place) => district && place.district.toLocaleLowerCase("en") !== district.toLocaleLowerCase("en"));
  const needTokens = [...new Set(need.informationNeeds.flatMap((item) => item.toLocaleLowerCase("en").split(/[^\p{L}\p{N}]+/u)).filter((token) => token.length > 3 && token !== "lanka" && token !== "sri"))];
  const matchedNeeds = needTokens.filter((token) => hay.includes(token));
  const namesPlace = Boolean((location && mentions(hay, location)) || (district && mentions(hay, district)));
  const namesCrop = Boolean(crop && mentions(hay, crop));
  const aboutHere = namesPlace || SRI_LANKA.test(hay);
  const aboutGrowing = GROWING.test(hay);
  const foreign = FOREIGN_SUBJECT.test(hay) && !SRI_LANKA.test(hay) && !namesPlace;

  if (foreign || (location && conflicting.length && !namesPlace)) {
    return { relevant: false, relevanceType: "irrelevant", matchedEntities: conflicting.map((place) => place.name), matchedNeeds };
  }
  if (namesPlace && aboutGrowing) {
    return { relevant: true, relevanceType: "direct", matchedEntities: [...new Set([location, district, ...matchedEntities].filter((value): value is string => Boolean(value)))], matchedNeeds };
  }
  if (need.task === "cultivation_recommendation" || need.task === "crop_problem" || need.task === "learning") {
    const anchored = aboutHere || namesCrop;
    if (aboutGrowing && anchored && ((namesCrop && matchedNeeds.length >= 1) || matchedNeeds.length >= 2 || namesPlace)) {
      return { relevant: true, relevanceType: namesPlace ? "direct" : "supporting", matchedEntities, matchedNeeds };
    }
    return { relevant: false, relevanceType: matchedNeeds.length || aboutGrowing ? "background" : "irrelevant", matchedEntities, matchedNeeds };
  }
  if (matchedNeeds.length >= 1 || namesCrop) {
    return { relevant: true, relevanceType: "supporting", matchedEntities, matchedNeeds };
  }
  return { relevant: false, relevanceType: "irrelevant", matchedEntities, matchedNeeds };
}

export function keepForAnswer(relevance: EvidenceRelevance, task: string): boolean {
  if (!relevance.relevant) return false;
  if (task === "cultivation_recommendation" || task === "crop_problem" || task === "learning") {
    return relevance.relevanceType === "direct" || relevance.relevanceType === "supporting";
  }
  return relevance.relevanceType !== "irrelevant";
}

export function rankExcerpts<T extends EvidenceExcerpt>(items: T[], need: RetrievalNeed): Array<T & { relevance: EvidenceRelevance }> {
  return items
    .map((item) => ({ ...item, relevance: assessExcerpt(item, need) }))
    .sort((a, b) => RANK[a.relevance.relevanceType] - RANK[b.relevance.relevanceType]);
}

export async function selectEvidence<T extends EvidenceExcerpt>(
  items: T[],
  need: RetrievalNeed | undefined,
  judge?: (items: EvidenceExcerpt[], need: RetrievalNeed) => Promise<JudgedRelevance[] | undefined>,
): Promise<Array<T & { relevance: EvidenceRelevance }>> {
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const key = item.text.normalize("NFKC").toLowerCase().replace(/https?:\/\/\S+|[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!need) return unique.map((item) => ({ ...item, relevance: { relevant: true, relevanceType: "supporting" as const, matchedEntities: [], matchedNeeds: [] } }));
  let ranked = rankExcerpts(unique, need);
  if (judge && ranked.some((item) => item.relevance.relevant)) {
    try {
      const judged = await judge(ranked.filter((item) => item.relevance.relevant).slice(0, 6).map((item) => ({ id: item.id, title: item.title, text: item.text.slice(0, 400), source: item.source })), need);
      if (judged?.length) {
        const byId = new Map(judged.map((item) => [item.id, item]));
        ranked = ranked.map((item) => {
          if (!item.relevance.relevant) return item;
          const model = byId.get(item.id);
          return model ? { ...item, relevance: model } : item;
        });
      }
    } catch {
      // The place gate still applies when the relevance model is unavailable.
    }
  }
  return ranked.filter((item) => keepForAnswer(item.relevance, need.task)).slice(0, 3);
}

export function searchText(modelQuery: string, need: RetrievalNeed | undefined): string {
  if (!need?.location) return modelQuery;
  const query = modelQuery.toLocaleLowerCase("en");
  const hasPlace = query.includes(need.location.toLocaleLowerCase("en"));
  if (!hasPlace) return need.query;
  if (need.district && !query.includes(need.district.toLocaleLowerCase("en"))) return `${modelQuery} ${need.district}`.slice(0, 300);
  return modelQuery;
}

export function needFromUnderstanding(understanding: FarmerUnderstanding, district: string | undefined, originalMessage: string): RetrievalNeed {
  return {
    task: understanding.task,
    location: understanding.location.trim() || undefined,
    district,
    crop: understanding.crop.trim() || understanding.commodity.trim() || undefined,
    query: retrievalQuery(understanding, district),
    informationNeeds: understanding.informationNeeds,
    originalMessage,
  };
}

export function precisionAt(ranked: EvidenceRelevance[], labels: Array<"DIRECTLY_RELEVANT" | "SUPPORTING" | "IRRELEVANT">, k: number): number {
  const top = labels.slice(0, k);
  if (!top.length) return 0;
  const hits = top.filter((label) => label === "DIRECTLY_RELEVANT" || label === "SUPPORTING").length;
  return hits / k;
}

export function reciprocalRank(labels: Array<"DIRECTLY_RELEVANT" | "SUPPORTING" | "IRRELEVANT">): number {
  const index = labels.findIndex((label) => label === "DIRECTLY_RELEVANT" || label === "SUPPORTING");
  return index < 0 ? 0 : 1 / (index + 1);
}

export function ndcgAt(labels: Array<"DIRECTLY_RELEVANT" | "SUPPORTING" | "IRRELEVANT">, k: number): number {
  const gain = (label: string) => label === "DIRECTLY_RELEVANT" ? 2 : label === "SUPPORTING" ? 1 : 0;
  const dcg = labels.slice(0, k).reduce((sum, label, index) => sum + gain(label) / Math.log2(index + 2), 0);
  const ideal = [...labels].sort((a, b) => gain(b) - gain(a));
  const idcg = ideal.slice(0, k).reduce((sum, label, index) => sum + gain(label) / Math.log2(index + 2), 0);
  return idcg === 0 ? 0 : dcg / idcg;
}
