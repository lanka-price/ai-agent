import { createHash } from "node:crypto";
import { load } from "cheerio";
import { classifySourceUrl } from "../../ingestion/source-policy.js";
import { isFixtureReference } from "../../ingestion/fixture-guard.js";
import { HtmlCleaner } from "../../search/html/cleaner.js";
import type { FetchEngine, FetchResult } from "../../search/fetch/engine.js";
import type { DuckDuckGoWebSearchProvider } from "../../search/discovery/web-search-provider.js";
import type { RAGService } from "../../tools/rag/index.js";
import { htmlToBlocks } from "./evidence-ir.js";
import { shiftDay, type PriceMovement } from "./price-movement.js";
import type { ToolContext, ToolEnvelope } from "./types.js";

const WEEKLY_INDEX = "https://www.harti.gov.lk/weekly-price.php";
const DAILY_INDEX = "https://www.harti.gov.lk/daily-price.php";
const CAUSE = /\b(?:because of|due to|owing to|driven by|attributed to|as a result of|as (?:supplies|arrivals|demand)\b)|නිසා|காரணமாக/i;
const PRICE_CHANGE = /price|wholesale|මිල|වிலை/i;
const MARKET_DRIVER = /arrivals?|suppl(?:y|ies)|demand|harvest|rain|flood|transport|quality|availability|සැපයුම|ඉල්ලුම|விநியோக|வரத்து|தேவை/i;
const UNSURE = /\b(?:could|might|may|expected|forecast|predicted|possibly|if|unlikely|rumou?r|not|never|no evidence)\b/i;

type Candidate = { id: string; title?: string; source?: string; text: string; url: string; date?: string; page?: number; weekly?: boolean };
type Dependencies = {
  fetcher: Pick<FetchEngine, "fetch">;
  rag: Pick<RAGService, "search">;
  search: Pick<DuckDuckGoWebSearchProvider, "search">;
};

const normalize = (text: string) => text.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

function mentions(text: string, name: string): boolean {
  const subject = normalize(name);
  return Boolean(subject && ` ${normalize(text)} `.includes(` ${subject} `));
}

function trusted(url: string) {
  return classifySourceUrl(url).decision === "TRUSTED";
}

function dated(candidate: Candidate, from: string, to: string): boolean {
  const day = candidate.date?.slice(0, 10);
  return Boolean(day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= from && day <= to);
}

export function priceDriverEvidence(candidates: Candidate[], crop: string, market: string, from: string, to: string, observedDate: string) {
  const seen = new Set<string>();
  const observedDay = new Date(`${observedDate}T00:00:00Z`).toLocaleDateString("en-GB", {
    timeZone: "UTC", day: "numeric", month: "long", year: "numeric",
  });
  return candidates.flatMap((candidate) => {
    if (!dated(candidate, from, to) || !trusted(candidate.url) || isFixtureReference(candidate) || HtmlCleaner.hasPromptInjection(candidate.text)) return [];
    const sentences = candidate.text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[\p{Lu}\p{Lo}])/u);
    return sentences.flatMap((sentence) => {
      const mentionsDay = sentence.includes(observedDate) || mentions(sentence, observedDay);
      if ((candidate.weekly || candidate.date?.slice(0, 10) !== observedDate) && !mentionsDay) return [];
      if (sentence.length > 480 || !PRICE_CHANGE.test(sentence) || !MARKET_DRIVER.test(sentence) ||
        !CAUSE.test(sentence) || UNSURE.test(sentence) || !mentions(sentence, crop) || !mentions(sentence, market)) return [];
      if (/\b(?:retail|farm[- ]?gate)\b/i.test(sentence)) return [];
      const key = normalize(sentence);
      if (seen.has(key)) return [];
      seen.add(key);
      const id = createHash("sha256").update(candidate.id).update(sentence).digest("hex").slice(0, 20);
      return [{ ...candidate, text: sentence, id: `price_driver_${id}` }];
    });
  }).slice(0, 2);
}

async function bounded<T>(action: Promise<T>, timeout: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      action.catch(() => fallback),
      new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), timeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function officialLink(href: string) {
  try {
    const link = new URL(href, DAILY_INDEX);
    return link.protocol === "https:" && trusted(link.href) ? link.href : undefined;
  } catch {
    return undefined;
  }
}

async function findBulletin(fetcher: Dependencies["fetcher"], reference?: string): Promise<string | undefined> {
  if (!reference) return undefined;
  if (/^https?:\/\//i.test(reference)) return officialLink(reference);
  const result = await fetcher.fetch(DAILY_INDEX, { timeoutMs: 4500, maxRetries: 0, maxSizeInBytes: 4_000_000 });
  if (!result.html || !trusted(result.finalUrl)) return undefined;
  const $ = load(result.html, { xml: { xmlMode: false } });
  const links = $("a[href]").map((_, link) => $(link).attr("href") ?? "").get();
  return links.filter((link) => link.includes(".pdf")).map(officialLink).find((link) => {
    if (!link) return false;
    try {
      return normalize(decodeURIComponent(new URL(link).pathname.split("/").at(-1) ?? "")) === normalize(reference);
    } catch {
      return false;
    }
  });
}

async function findWeeklyBulletin(fetcher: Dependencies["fetcher"], day: string) {
  const result = await fetcher.fetch(WEEKLY_INDEX, { timeoutMs: 4500, maxRetries: 0, maxSizeInBytes: 1_800_000 });
  if (!result.html || !trusted(result.finalUrl)) return undefined;
  const $ = load(result.html, { xml: { xmlMode: false } });
  for (const row of $("tr").toArray()) {
    const [first, last, english] = $(row).find("td").toArray();
    if (!first || !last || !english) continue;
    const start = $(first).text().trim();
    const end = $(last).text().trim();
    const href = $(english).find("a[href]").first().attr("href");
    const days = (Date.parse(end) - Date.parse(start)) / 86_400_000;
    if (href && /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) &&
      days >= 0 && days <= 7 && start <= day && day <= end) {
      const url = officialLink(href);
      if (url) return { url, date: start, weekly: true };
    }
  }
  return undefined;
}

async function inspect(fetcher: Dependencies["fetcher"], url: string, date?: string): Promise<Candidate[]> {
  const resource = await fetcher.fetch(url, { timeoutMs: 5000, maxRetries: 0, maxSizeInBytes: 5_000_000 });
  if (!trusted(resource.finalUrl)) return [];
  const source = new URL(resource.finalUrl).hostname;
  if (resource.body && resource.contentType.includes("pdf")) {
    const { PdfExtractor } = await import("../../ingestion/pdf/extractor.js");
    const pdf = await new PdfExtractor().extract(resource.body, resource.finalUrl, { maxPages: 6, textOnly: true });
    return pdf.pages.map((page) => ({
      id: `${resource.finalUrl}:${page.pageNumber}`, page: page.pageNumber, title: pdf.title,
      source, text: page.text, url: resource.finalUrl, date,
    }));
  }
  if (!resource.html) return [];
  const published = htmlPublishedDate(resource);
  if (!published && !date) return [];
  return htmlToBlocks(resource.html, resource.finalUrl).flatMap((item) => item.type === "paragraph" && item.text ? [{
    id: item.id, title: item.headingPath?.join(" · "), source, text: item.text, url: resource.finalUrl, date: published ?? date,
  }] : []);
}

function htmlPublishedDate(resource: FetchResult): string | undefined {
  const $ = load(resource.html ?? "");
  return $('meta[property="article:published_time"]').attr("content") ?? $("article time[datetime]").first().attr("datetime");
}

export async function researchPriceDrivers(movement: PriceMovement, context: ToolContext, deps: Dependencies): Promise<ToolEnvelope> {
  const started = Date.now();
  const day = movement.observedDate ?? movement.date;
  const from = shiftDay(day, -7);
  const to = shiftDay(day, 3);
  const crop = movement.productName;
  const market = movement.marketName;
  const query = `${crop} ${market} wholesale price changes market arrivals supply demand ${day.slice(0, 7)} Sri Lanka`;
  const dailyIndex = movement.sourceOrganization === "HARTI" && Boolean(movement.sourceDocumentId) &&
    !/^https?:\/\//i.test(movement.sourceDocumentId ?? "");
  const weeklyIndex = movement.sourceOrganization === "HARTI" &&
    context.budgets.maxFetchedSources > (dailyIndex ? 2 : 1);
  const [archive, bulletin, weekly, discovery] = await Promise.all([
    bounded(deps.rag.search({ query, topK: 12, dateRange: { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` } }), 4700, []),
    context.budgets.maxFetchedSources > 0 && movement.sourceOrganization === "HARTI"
      ? bounded(findBulletin(deps.fetcher, movement.sourceDocumentId), 4700, undefined) : Promise.resolve(undefined),
    weeklyIndex ? bounded(findWeeklyBulletin(deps.fetcher, day), 4700, undefined) : Promise.resolve(undefined),
    context.budgets.maxWebSearches > 0 ? bounded(deps.search.search(query, 8), 4700, []) : Promise.resolve([]),
  ]);
  const archived = archive.map((hit) => ({ id: hit.evidenceId, title: hit.title, source: hit.sourceOrganization,
    text: hit.text, url: hit.url, date: hit.publishedAt }));
  const links = discovery.filter((hit) => trusted(hit.url) && (!hit.publishedAt ||
    dated({ id: "", url: hit.url, text: "", date: hit.publishedAt.toISOString() }, from, to)))
    .map((hit) => ({ url: hit.url, date: hit.publishedAt?.toISOString() }));
  const candidates = [
    ...(weekly ? [weekly] : []),
    ...(bulletin ? [{ url: bulletin, date: day, weekly: false }] : []),
    ...links.map((link) => ({ ...link, weekly: false })),
  ];
  const remainingFetches = context.budgets.maxFetchedSources - Number(dailyIndex) - Number(weeklyIndex);
  const targets = candidates.filter((entry, index) => candidates.findIndex((item) => item.url === entry.url) === index)
    .slice(0, Math.max(0, Math.min(2, remainingFetches)));
  const checked = (await Promise.all(targets.map(async ({ url, date, weekly }) => {
    const excerpts = await bounded(inspect(deps.fetcher, url, date), 6500, []);
    return excerpts.map((excerpt) => ({ ...excerpt, weekly }));
  }))).flat();
  const blocks = priceDriverEvidence([...archived, ...checked], crop, market, from, to, day);
  return {
    status: blocks.length ? "OK" : "NO_DATA",
    data: { blocks, sourceDocumentUrl: checked.find((entry) => entry.url === bulletin)?.url ??
      checked.find((entry) => entry.url === weekly?.url)?.url },
    evidenceRefs: blocks.map((block) => block.id),
    meta: { tool: "research_price_drivers", latencyMs: Date.now() - started },
  };
}
