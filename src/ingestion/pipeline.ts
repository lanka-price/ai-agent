import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PoliteCrawler } from "./crawler.js";
import { detectCrop } from "./crops.js";
import type { Embedder, EmbeddingUsage } from "./embedder.js";
import { parseHtml } from "./parsers/html.js";
import { detectLanguage, parsePdf } from "./parsers/pdf.js";
import { SupabaseAgriWriter, type WriteStats } from "./supabaseWriter.js";
import type { AgriDocType, AgriLanguage, EventChunk, ParsedAgriDocument } from "./types.js";
import type { SupabaseAgriRepository } from "../repositories/supabase_agri_repository.js";
import { pacificQuotaDay, textsRecordedToday } from "./quota.js";

export interface IngestContext {
  crawler: PoliteCrawler;
  since?: string;
  limit?: number;
  refresh: boolean;
  ocr: boolean;
  images: boolean;
  dryRun: boolean;
  onlyUrl?: string;
  embeddingTextLimit?: number;
  /** YouTube search batch. 3 searches the corrected cultivation terms and official channels. 4 searches the gap-crop terms. */
  youtubeBatch?: number;
  log: (message: string) => void;
}

export interface SourceDocument {
  url: string;
  title?: string;
  format: "pdf" | "html" | "custom";
  docType: AgriDocType;
  sourceName: string;
  crop?: string | null;
  district?: string | null;
  language?: AgriLanguage;
  publishedDate?: string;
  maxOcrPages?: number;
  /** Long reports: only the first pages (summary, findings) are indexed. */
  maxPages?: number;
  /** When false, scanned pages stay unread and the document is left pending OCR. */
  ocr?: boolean;
  /** Slow servers: download with Range resumes instead of one request. */
  resumable?: boolean;
  /** Custom loaders return a parsed document (YouTube) or warning events (disaster bulletins). */
  load?: (ctx: IngestContext, workDir: string) => Promise<ParsedAgriDocument | EventChunk[] | undefined>;
}

export interface SourceDefinition {
  key: string;
  label: string;
  cadence: "disaster" | "weekly";
  /** Hosts that still need TLS 1.0/1.1. */
  legacyTlsHosts?: string[];
  /** Event sources are re-read every run; document sources skip URLs already indexed unless --refresh. */
  alwaysReload?: boolean;
  /** The source applies --since itself during discovery (its listing dates are too coarse for a day filter). */
  filtersSince?: boolean;
  discover: (ctx: IngestContext) => Promise<SourceDocument[]>;
}

export interface SourceRunResult {
  source: string;
  discovered: number;
  processed: number;
  skipped: number;
  failed: number;
  totals: WriteStats;
  errors: string[];
  /** Set when the run stopped before the last document, for example on a daily embedding quota. */
  stopped?: string;
  /** Embedding requests and texts this source used, for tracking the provider's daily quota. */
  embedding?: EmbeddingUsage;
  /** Image-only documents left for OCR on a machine with more memory. */
  pendingOcr?: string[];
}

const emptyStats = (): WriteStats => ({ chunks: 0, inserted: 0, unchanged: 0, deleted: 0, images: 0 });

function add(total: WriteStats, part: WriteStats): void {
  total.chunks += part.chunks;
  total.inserted += part.inserted;
  total.unchanged += part.unchanged;
  total.deleted += part.deleted;
  total.images += part.images;
  if (part.relinked) total.relinked = (total.relinked ?? 0) + part.relinked;
}

async function loadDocument(item: SourceDocument, ctx: IngestContext, workDir: string): Promise<ParsedAgriDocument | EventChunk[] | undefined> {
  if (item.load) return item.load(ctx, workDir);
  const fetched = item.resumable ? await ctx.crawler.download(item.url) : await ctx.crawler.fetch(item.url);
  if (fetched.status < 200 || fetched.status >= 300) throw new Error(`HTTP_${fetched.status}`);
  const isPdf = item.format === "pdf" || fetched.contentType.includes("pdf") || fetched.body.subarray(0, 5).toString("latin1") === "%PDF-";
  if (isPdf) {
    return parsePdf(fetched.body, item.url, {
      workDir, title: item.title, language: item.language, ocr: ctx.ocr && item.ocr !== false, images: ctx.images, maxOcrPages: item.maxOcrPages, maxPages: item.maxPages,
    });
  }
  const html = parseHtml(fetched.body.toString("utf8"), fetched.finalUrl);
  const text = html.sections.map((section) => section.text).join("\n");
  return {
    url: item.url,
    title: item.title ?? html.title,
    language: item.language ?? detectLanguage(text),
    publishedDate: html.publishedDate,
    sections: html.sections,
    images: ctx.images ? html.images : [],
    quality: "ok",
    warnings: [],
  };
}

export async function runSource(
  source: SourceDefinition,
  ctx: IngestContext,
  repository: SupabaseAgriRepository,
  embedder: Embedder,
): Promise<SourceRunResult> {
  const startedAt = new Date().toISOString();
  const usageBefore = { ...(embedder.usage ?? { requests: 0, texts: 0, tokens: 0 }) };
  const embeddingTextLimit = ctx.embeddingTextLimit;
  const state = !ctx.dryRun ? await repository.getState(source.key) : undefined;
  for (const host of source.legacyTlsHosts ?? []) ctx.crawler.allowLegacyTls(host);
  const writer = new SupabaseAgriWriter(repository, embedder, {
    dryRun: ctx.dryRun,
    allowEmbeddings: embeddingTextLimit === undefined ? undefined :
      (count) => (embedder.usage?.texts ?? 0) - usageBefore.texts + count <= embeddingTextLimit,
    images: ctx.images,
    log: ctx.log,
    fetchImage: async (url) => {
      const fetched = await ctx.crawler.fetch(url, { maxBytes: 5 * 1024 * 1024, timeoutMs: 30_000 });
      if (fetched.status !== 200 || !fetched.contentType.startsWith("image/")) throw new Error(`IMAGE_HTTP_${fetched.status}`);
      return fetched.body;
    },
  });
  const result: SourceRunResult = { source: source.key, discovered: 0, processed: 0, skipped: 0, failed: 0, totals: emptyStats(), errors: [], pendingOcr: [] };
  if (embeddingTextLimit === 0) result.stopped = "EMBEDDING_DAILY_QUOTA_GUARD";
  let documents = result.stopped ? [] : await source.discover(ctx);
  if (ctx.onlyUrl) documents = documents.filter((item) => item.url === ctx.onlyUrl);
  result.discovered = documents.length;
  ctx.log(`${source.key}: ${documents.length} documents discovered`);

  for (const item of documents) {
    if (ctx.limit !== undefined && result.processed >= ctx.limit) break;
    if (ctx.since && !source.filtersSince && item.publishedDate && item.publishedDate < ctx.since) {
      result.skipped += 1;
      continue;
    }
    if (!source.alwaysReload && !ctx.refresh && !ctx.dryRun && await repository.hasSource(item.url)) {
      result.skipped += 1;
      continue;
    }
    const workDir = await mkdtemp(join(tmpdir(), "agri-ingest-"));
    try {
      ctx.log(`${source.key}: ${item.title ?? item.url}`);
      const loaded = await loadDocument(item, ctx, workDir);
      if (!loaded) {
        result.skipped += 1;
        continue;
      }
      const defaults = {
        source_name: item.sourceName,
        crop: item.crop !== undefined ? item.crop : detectCrop(item.title, decodeURIComponent(item.url)),
        district: item.district ?? null,
        doc_type: item.docType,
        language: item.language,
        published_date: item.publishedDate ?? null,
      };
      const stats = Array.isArray(loaded)
        ? await writer.writeEvents(loaded, { ...defaults, doc_title: item.title ?? item.url, source_url: item.url })
        : await writer.writeDocument(source.key, loaded, {
          ...defaults,
          crop: item.crop !== undefined ? item.crop : detectCrop(item.title, loaded.title, decodeURIComponent(item.url)),
        });
      if (!Array.isArray(loaded) && loaded.warnings.length) ctx.log(`  warnings: ${loaded.warnings.join("; ")}`);
      const pendingOcr = stats.skipped === "NO_TEXT" && !Array.isArray(loaded) && loaded.warnings.some((warning) => warning.startsWith("OCR_SKIPPED"));
      if (pendingOcr) {
        result.pendingOcr!.push(item.url);
        ctx.log(`  pending_ocr ${item.url}`);
      }
      ctx.log(`  chunks ${stats.chunks}, inserted ${stats.inserted}, unchanged ${stats.unchanged}, deleted ${stats.deleted}, images ${stats.images}${stats.relinked ? `, relinked ${stats.relinked}` : ""}${stats.skipped ? `, ${stats.skipped}` : ""}`);
      add(result.totals, stats);
      result.processed += 1;
    } catch (error) {
      const message = `${item.url}: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`;
      // DEA listings still point at removed PDFs. A missing file is a skip so the rest of the run can succeed.
      if (source.key === "institute-guides" && error instanceof Error && error.message === "HTTP_404") {
        result.skipped += 1;
        ctx.log(`  skipped ${message}`);
        continue;
      }
      result.failed += 1;
      result.errors.push(message);
      ctx.log(`  failed ${message}`);
      if (message.includes("EMBEDDING_DAILY_QUOTA_GUARD")) result.stopped = "EMBEDDING_DAILY_QUOTA_GUARD";
      else if (message.includes("EMBEDDING_DAILY_QUOTA")) result.stopped = "EMBEDDING_DAILY_QUOTA";
      else if (message.includes("EMBEDDING_RATE_LIMITED")) result.stopped = "EMBEDDING_RATE_LIMITED";
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
    if (result.stopped) break;
  }

  if (embedder.usage) {
    result.embedding = {
      requests: embedder.usage.requests - usageBefore.requests,
      texts: embedder.usage.texts - usageBefore.texts,
      tokens: embedder.usage.tokens - usageBefore.tokens,
    };
    ctx.log(`${source.key}: embedded ${result.embedding.texts} texts in ${result.embedding.requests} requests (~${result.embedding.tokens} tokens)`);
  }
  if (!ctx.dryRun) {
    const today = pacificQuotaDay(new Date(startedAt));
    const priorTexts = state ? textsRecordedToday(state, today) : 0;
    const embeddingTextsToday = priorTexts + (result.embedding?.texts ?? 0);
    await repository.saveState({
      source: source.key,
      lastRunAt: startedAt,
      lastSuccessAt: result.failed === 0 && !result.stopped && (source.key !== "youtube" || result.processed > 0) ? startedAt : undefined,
      lastStats: { ...result, errors: result.errors.slice(0, 10), quotaDate: today, embeddingTextsToday,
        ...(source.key === "youtube" ? { youtubeTextsToday: embeddingTextsToday } : {}) },
    });
  }
  return result;
}
