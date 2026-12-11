import { randomUUID } from "node:crypto";
import { logger } from "../observability/logger.js";
import { PersistentIngestionService, safeError } from "./service.js";
import { classifySourceUrl } from "./source-policy.js";
import { SearchDeduplicator } from "../search/discovery/provider.js";
import { FetchEngine } from "../search/fetch/engine.js";

export interface SeedSource {
  url: string;
  label: string;
  topic: "crops" | "disasters" | "weather" | "land_soil" | "markets" | "export_crops" | "research";
}

/**
 * Curated Sri Lankan agriculture, disaster, weather, land/soil, and extension hubs.
 * Every URL is validated by classifySourceUrl() before crawling; only TRUSTED domains are crawled.
 */
export const OFFICIAL_AGRI_SEEDS: SeedSource[] = [
  { url: "https://doa.gov.lk/", label: "Department of Agriculture Sri Lanka", topic: "crops" },
  { url: "https://www.harti.gov.lk/index.php/en/", label: "HARTI Sri Lanka", topic: "markets" },
  { url: "https://www.harti.gov.lk/index.php/en/market-information/data-food-commodities-bulletin", label: "HARTI Food Commodities Bulletin", topic: "markets" },
  { url: "https://www.dmc.gov.lk/index.php?lang=en", label: "Disaster Management Centre Sri Lanka", topic: "disasters" },
  { url: "https://www.meteo.gov.lk/index.php?lang=en", label: "Department of Meteorology Sri Lanka", topic: "weather" },
  { url: "https://www.agrimin.gov.lk/", label: "Ministry of Agriculture Sri Lanka", topic: "crops" },
  { url: "https://www.agrariandept.gov.lk/", label: "Department of Agrarian Development", topic: "land_soil" },
  { url: "https://www.dea.gov.lk/", label: "Department of Export Agriculture (Spices & Export Crops)", topic: "export_crops" },
  { url: "https://www.irrigation.gov.lk/", label: "Department of Irrigation Sri Lanka", topic: "land_soil" },
  { url: "https://www.cri.gov.lk/", label: "Coconut Research Institute", topic: "export_crops" },
  { url: "https://www.tri.lk/", label: "Tea Research Institute", topic: "export_crops" },
  { url: "https://www.statistics.gov.lk/Agriculture", label: "Department of Census and Statistics - Agriculture", topic: "markets" },
  { url: "https://www.fao.org/srilanka/en/", label: "FAO Sri Lanka", topic: "research" },
  { url: "https://agri.pdn.ac.lk/", label: "Faculty of Agriculture, University of Peradeniya", topic: "research" },
  { url: "https://www.agri.ruh.ac.lk/", label: "Faculty of Agriculture, University of Ruhuna", topic: "research" },
];

const TOPIC_PATTERN = /(crop|rice|paddy|veg|chili|chilli|onion|potato|tomato|bean|banana|maize|coconut|tea|rubber|cinnamon|pepper|spice|fruit|seed|variety|cultivat|plant|harvest|yala|maha|pest|disease|blight|blast|fungus|insect|weed|fertiliz|compost|organic|pesticide|fungicide|ipm|soil|land|agro.?ecolog|zone|drainage|irrigat|water|slope|suitab|flood|drought|cyclone|landslide|disaster|warning|alert|monsoon|rain|weather|climate|advis|guide|handbook|manual|extension|recommend|subsidy|insurance|credit|loan|market|price|bulletin|report|agri|farm|\.pdf$)/i;

const SKIP_PATTERN = /\.(jpg|jpeg|png|gif|svg|webp|ico|css|js|zip|rar|mp4|mp3|woff2?|ttf|xls|xlsx|doc|docx)(\?|$)|mailto:|tel:|javascript:|#|\/wp-login|\/wp-admin|\/cart|\/search|\/audit-and-investigations|\/reporting-misconduct|\/contact-us|\/careers|\/vacancies|\/tenders|\/procurement|facebook\.com|twitter\.com|youtube\.com|instagram\.com|linkedin\.com/i;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRelevantLinks(html: string, baseUrl: string, maxLinks: number): string[] {
  const originHost = new URL(baseUrl).hostname.toLowerCase().replace(/^www\./, "");
  const scored: { url: string; score: number }[] = [];
  const seen = new Set<string>();
  const anchorRegex = /<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = anchorRegex.exec(html)) !== null) {
    const rawHref = match[1].trim();
    if (!rawHref || SKIP_PATTERN.test(rawHref)) continue;
    const anchorText = match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    try {
      const resolved = new URL(rawHref, baseUrl).toString();
      if (!resolved.startsWith("http://") && !resolved.startsWith("https://")) continue;
      const canonical = SearchDeduplicator.canonicalizeUrl(resolved);
      if (seen.has(canonical)) continue;
      const host = new URL(canonical).hostname.toLowerCase().replace(/^www\./, "");
      if (host !== originHost && !host.endsWith(`.${originHost}`)) continue;
      if (classifySourceUrl(canonical).decision !== "TRUSTED") continue;

      const urlMatch = TOPIC_PATTERN.test(canonical);
      const textMatch = TOPIC_PATTERN.test(anchorText);
      if (!urlMatch && !textMatch) continue;

      let score = (urlMatch ? 2 : 0) + (textMatch ? 2 : 0);
      if (/\.pdf$/i.test(canonical)) score += 1;
      if (/(disaster|flood|drought|soil|land|crop|paddy|pest|disease|fertiliz|advis|guide)/i.test(`${canonical} ${anchorText}`)) {
        score += 2;
      }

      seen.add(canonical);
      scored.push({ url: canonical, score });
    } catch {
      // ignore malformed URL
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxLinks)
    .map((item) => item.url);
}

export interface CrawlSummary {
  discovered: number;
  ingested: number;
  unchanged: number;
  failed: number;
  chunksCreated: number;
}

async function embedWithRateLimitRetry(
  service: PersistentIngestionService,
  request: { runId: string; eventId: string; url: string },
  chunks: ReturnType<PersistentIngestionService["chunks"]>
): Promise<number[][]> {
  try {
    return await service.embed(request, chunks);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) {
      logger.warn({ url: request.url }, "Embedding rate limit hit; pausing 65s before single retry");
      await sleep(65_000);
      return await service.embed(request, chunks);
    }
    throw err;
  }
}

async function ingestOneUrl(
  service: PersistentIngestionService,
  url: string,
  maxChunksPerDoc: number
): Promise<{ status: "COMPLETE" | "SKIPPED_UNCHANGED" | "FAILED"; chunks: number; html?: string; finalUrl?: string; error?: string }> {
  const runId = randomUUID();
  const request = { runId, eventId: `crawl_${runId}`, url };
  let stage = "PENDING";
  let documentId: string | undefined;

  try {
    await service.begin(request);
    const { sourceTrust } = await service.validateSource(request);
    if (sourceTrust !== "TRUSTED") {
      throw new Error(`SOURCE_NOT_TRUSTED: ${url} (${sourceTrust})`);
    }
    stage = "FETCHING";
    const fetched = await service.fetch(request);
    stage = "STORE_RAW";
    const rawSource = await service.storeRaw(request, fetched);
    stage = "PARSING";
    const parsed = await service.parse(request, fetched, rawSource);
    stage = "PERSISTING";
    const source = service.sourceIdentity(parsed);
    const input = service.documentInput(parsed, source);
    documentId = input.documentId;
    await service.repo.updateRun(runId, { status: "PERSISTING", stage: "PERSISTING", documentId, contentHash: input.contentHash });
    await service.repo.upsertSource(source);
    const prepared = await service.repo.prepareDocument(input);
    if (prepared.unchanged) {
      await service.repo.updateRun(runId, { status: "SKIPPED_UNCHANGED", stage: "FINALIZE", documentId, contentHash: input.contentHash, completed: true });
      return { status: "SKIPPED_UNCHANGED", chunks: 0, html: fetched.html, finalUrl: fetched.finalUrl };
    }
    stage = "CHUNKING";
    const allChunks = service.chunks(parsed);
    const chunks = allChunks.slice(0, maxChunksPerDoc);
    if (!chunks.length) throw new Error("PARSE_FAILED: document produced no chunks");
    stage = "EMBEDDING";
    const embeddings = await embedWithRateLimitRetry(service, request, chunks);
    stage = "INDEXING";
    await service.repo.updateRun(runId, { status: "INDEXING", stage: "INDEXING", chunksCreated: chunks.length, embeddingsCreated: embeddings.length });
    const records = service.embeddedChunks(input, prepared.revisionId, source, chunks, embeddings, request, sourceTrust);
    await service.vectorStore.upsertChunks(records);
    stage = "FINALIZE";
    await service.repo.activateRevision(documentId, prepared.revisionId);
    await service.repo.updateRun(runId, {
      status: "COMPLETE", stage: "FINALIZE", documentId, contentHash: input.contentHash,
      chunksCreated: records.length, embeddingsCreated: embeddings.length, completed: true,
    });
    return { status: "COMPLETE", chunks: records.length, html: fetched.html, finalUrl: fetched.finalUrl };
  } catch (error) {
    const safe = safeError(error);
    try {
      await service.repo.updateRun(runId, { status: "FAILED", stage, documentId, errorCode: safe.code, errorMessage: safe.message, completed: true });
      await service.repo.recordError({ runId, source: new URL(url).hostname.slice(0, 32), documentUrl: url, stage, errorCode: safe.code, errorMessage: safe.message, documentId });
    } catch {
      // best effort audit logging
    }
    return { status: "FAILED", chunks: 0, error: `${safe.code}: ${safe.message}` };
  }
}

export async function runOfficialCrawl(options: {
  maxUrls?: number;
  maxDepth?: number;
  maxPerDomain?: number;
  maxChunksPerDoc?: number;
  delayMs?: number;
  dryRun?: boolean;
} = {}): Promise<CrawlSummary> {
  const maxUrls = options.maxUrls ?? 80;
  const maxDepth = options.maxDepth ?? 2;
  const maxPerDomain = options.maxPerDomain ?? 15;
  const maxChunksPerDoc = options.maxChunksPerDoc ?? 35;
  const delayMs = options.delayMs ?? 1_500;
  const dryRun = options.dryRun ?? false;

  const fetcher = new FetchEngine();
  const queue: { url: string; depth: number }[] = [];
  const seen = new Set<string>();
  const domainCounts = new Map<string, number>();

  const enqueue = (url: string, depth: number) => {
    const canonical = SearchDeduplicator.canonicalizeUrl(url);
    if (seen.has(canonical)) return;
    if (classifySourceUrl(canonical).decision !== "TRUSTED") return;
    const host = new URL(canonical).hostname.toLowerCase().replace(/^www\./, "");
    const count = domainCounts.get(host) ?? 0;
    if (count >= maxPerDomain) return;
    seen.add(canonical);
    domainCounts.set(host, count + 1);
    queue.push({ url: canonical, depth });
  };

  for (const seed of OFFICIAL_AGRI_SEEDS) {
    enqueue(seed.url, 0);
  }

  const summary: CrawlSummary = { discovered: 0, ingested: 0, unchanged: 0, failed: 0, chunksCreated: 0 };
  const service = new PersistentIngestionService();
  let processed = 0;

  while (queue.length > 0 && processed < maxUrls) {
    const current = queue.shift()!;
    processed++;
    summary.discovered++;

    if (dryRun) {
      if (current.depth < maxDepth) {
        try {
          const res = await fetcher.fetch(current.url, { timeoutMs: 10_000, maxRetries: 0 });
          if (res.statusCode >= 200 && res.statusCode < 300 && res.html) {
            const links = extractRelevantLinks(res.html, res.finalUrl, 8);
            for (const link of links) enqueue(link, current.depth + 1);
          }
        } catch {
          // ignore
        }
      }
      continue;
    }

    const result = await ingestOneUrl(service, current.url, maxChunksPerDoc);
    if (result.status === "COMPLETE") {
      summary.ingested++;
      summary.chunksCreated += result.chunks;
      logger.info({ url: current.url, depth: current.depth, chunks: result.chunks }, "Official crawler ingested document");
    } else if (result.status === "SKIPPED_UNCHANGED") {
      summary.unchanged++;
    } else {
      summary.failed++;
      logger.warn({ url: current.url, depth: current.depth, error: result.error }, "Official crawler skipped failed URL");
    }

    if (result.html && result.finalUrl && current.depth < maxDepth) {
      const links = extractRelevantLinks(result.html, result.finalUrl, 8);
      for (const link of links) enqueue(link, current.depth + 1);
    }

    if (delayMs > 0) await sleep(delayMs);
  }

  return summary;
}

// CLI entry point
const isMain = process.argv[1]?.endsWith("crawl-official.js") || process.argv[1]?.endsWith("crawl-official.ts");
if (isMain) {
  const args = process.argv.slice(2);
  const getNum = (flag: string, fallback: number) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? Number(args[idx + 1]) : fallback;
  };
  const dryRun = args.includes("--dry-run");
  const maxUrls = getNum("--limit", 80);
  const maxDepth = getNum("--depth", 2);
  const maxPerDomain = getNum("--max-per-domain", 15);
  const maxChunksPerDoc = getNum("--max-chunks", 35);
  const delayMs = getNum("--delay-ms", 1500);

  runOfficialCrawl({ maxUrls, maxDepth, maxPerDomain, maxChunksPerDoc, delayMs, dryRun })
    .then((summary) => {
      console.log("CRAWL_SUMMARY", JSON.stringify(summary));
      process.exit(0);
    })
    .catch((err) => {
      console.error("CRAWL_FATAL", err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
