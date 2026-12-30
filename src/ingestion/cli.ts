import { PoliteCrawler } from "./crawler.js";
import { createEmbedder } from "./embedder.js";
import { config } from "../config/index.js";
import { runSource, type IngestContext, type SourceRunResult } from "./pipeline.js";
import { SOURCES, findSource } from "./sources.js";
import { SupabaseAgriRepository } from "../repositories/supabase_agri_repository.js";
import { ingestDailyTextCap, pacificQuotaDay, remainingEmbeddingTexts, textsRecordedToday, usedEmbeddingTexts } from "./quota.js";
import { warnForStaleSources } from "./health.js";
import { maybeAutoPushWarnings } from "../push/expo.js";

const USAGE = `Usage: npm run ingest -- --source <${SOURCES.map((source) => source.key).join("|")}|weekly|all> [options]

  --since YYYY-MM-DD   only documents published on or after this date (default: last successful run, for dated sources)
  --all                ignore the last run and re-read every discovered document (implies --refresh)
  --refresh            re-parse documents that are already indexed; unchanged chunks are kept
  --limit N            stop after N documents per source
  --max-embedding-texts N  cap new YouTube embeddings within the shared daily budget
  --url URL            only the discovered document with this URL
  --no-ocr             never run Tesseract
  --no-images          do not upload images
  --dry-run            parse and chunk only; nothing is embedded or written
  --youtube-batch 3    search the batch 3 cultivation terms and official channels
  --youtube-batch 4    search the batch 4 gap-crop cultivation terms
  --health             log stale or never-succeeded sources and exit`;

interface CliArgs {
  sources: string[];
  since?: string;
  all: boolean;
  refresh: boolean;
  limit?: number;
  maxEmbeddingTexts?: number;
  url?: string;
  ocr: boolean;
  images: boolean;
  dryRun: boolean;
  youtubeBatch?: number;
  health: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { sources: [], all: false, refresh: false, ocr: true, images: true, dryRun: false, health: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (!next || next.startsWith("--")) throw new Error(`${flag} needs a value`);
      index += 1;
      return next;
    };
    if (flag === "--source") args.sources.push(...value().split(","));
    else if (flag === "--since") args.since = value();
    else if (flag === "--all") args.all = true;
    else if (flag === "--refresh") args.refresh = true;
    else if (flag === "--limit") args.limit = Number(value());
    else if (flag === "--max-embedding-texts") args.maxEmbeddingTexts = Number(value());
    else if (flag === "--url") args.url = value();
    else if (flag === "--no-ocr") args.ocr = false;
    else if (flag === "--no-images") args.images = false;
    else if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--health") args.health = true;
    else if (flag === "--youtube-batch") args.youtubeBatch = Number(value());
    else if (flag === "--help" || flag === "-h") throw new Error("help");
    else throw new Error(`Unknown option ${flag}`);
  }
  if (args.health) return args;
  if (!args.sources.length) throw new Error("--source is required");
  if (args.youtubeBatch !== undefined && args.youtubeBatch !== 3 && args.youtubeBatch !== 4) throw new Error("--youtube-batch must be 3 or 4");
  if (args.youtubeBatch !== undefined && args.sources.some((source) => source !== "youtube")) {
    throw new Error("--youtube-batch requires --source youtube");
  }
  if (args.since && !/^\d{4}-\d{2}-\d{2}$/.test(args.since)) throw new Error("--since must be YYYY-MM-DD");
  if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1)) throw new Error("--limit must be a positive integer");
  if (args.maxEmbeddingTexts !== undefined && (!Number.isInteger(args.maxEmbeddingTexts) || args.maxEmbeddingTexts < 0 || args.sources.some((source) => source !== "youtube"))) {
    throw new Error("--max-embedding-texts requires a nonnegative integer and --source youtube");
  }
  return args;
}

function expand(keys: string[]): string[] {
  const out = new Set<string>();
  for (const key of keys) {
    if (key === "all") SOURCES.forEach((source) => out.add(source.key));
    else if (key === "weekly") SOURCES.filter((source) => source.cadence === "weekly").forEach((source) => out.add(source.key));
    else if (findSource(key)) out.add(key);
    else throw new Error(`Unknown source ${key}`);
  }
  return [...out];
}

export async function runIngestion(args: CliArgs, log: (message: string) => void = console.log): Promise<SourceRunResult[]> {
  const repository = new SupabaseAgriRepository();
  const cohere = config.embeddingProvider === "cohere";
  if (!args.dryRun && !cohere && !config.agriIngestEmbeddingApiKey) {
    throw new Error("AGRI_INGEST_EMBEDDING_API_KEY is required; ingestion must not use the live query key.");
  }
  const embedder = createEmbedder({ apiKey: config.agriIngestEmbeddingApiKey });
  if (!args.dryRun) log(`embeddings: ${embedder.provider} ${embedder.model} using ${cohere ? "COHERE_API_KEY" : "AGRI_INGEST_EMBEDDING_API_KEY"}`);
  const crawler = new PoliteCrawler();
  const results: SourceRunResult[] = [];
  for (const key of expand(args.sources)) {
    const source = findSource(key)!;
    let since = args.since;
    if (!since && !args.all && !args.dryRun) {
      const state = await repository.getState(key);
      // A few days of overlap: bulletins are sometimes posted after their issue date.
      if (state?.lastSuccessAt) since = new Date(Date.parse(state.lastSuccessAt) - 3 * 86400_000).toISOString().slice(0, 10);
    }
    let embeddingTextLimit: number | undefined;
    if (!args.dryRun && cohere) {
      // The 1,000-text daily budget is Gemini's; Cohere is paced per minute by its adapter.
      embeddingTextLimit = key === "youtube" ? args.maxEmbeddingTexts : undefined;
    } else if (!args.dryRun) {
      const cap = ingestDailyTextCap(config.agriIngestPaidKey, config.agriDailyTextCap);
      const states = await repository.getStates();
      const used = usedEmbeddingTexts(states);
      const remaining = remainingEmbeddingTexts(states, cap);
      embeddingTextLimit = key === "youtube" && args.maxEmbeddingTexts !== undefined
        ? Math.min(args.maxEmbeddingTexts, remaining)
        : remaining;
      log(`${key}: ingest embedding cap ${cap}, used today ${used}, remaining today ${remaining}, this run may embed ${embeddingTextLimit}`);
    }
    const ctx: IngestContext = {
      crawler, since, limit: args.limit, refresh: args.refresh || args.all, ocr: args.ocr, images: args.images,
      dryRun: args.dryRun, onlyUrl: args.url, embeddingTextLimit, youtubeBatch: args.youtubeBatch, log,
    };
    try {
      const result = await runSource(source, ctx, repository, embedder);
      results.push(result);
      if (result.stopped) {
        log(`${key}: stopped (${result.stopped}); remaining sources are left for the next run.`);
        break;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`${key}: discovery failed: ${message}`);
      const failed = { source: key, discovered: 0, processed: 0, skipped: 0, failed: 1, totals: { chunks: 0, inserted: 0, unchanged: 0, deleted: 0, images: 0 }, errors: [message] };
      results.push(failed);
      if (!args.dryRun) {
        const prior = await repository.getState(key);
        const today = pacificQuotaDay();
        await repository.saveState({
          source: key,
          lastRunAt: new Date().toISOString(),
          lastStats: { ...failed, quotaDate: today, embeddingTextsToday: prior ? textsRecordedToday(prior, today) : 0 },
        });
      }
    }
  }
  return results;
}

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message === "help" ? USAGE : `${message}\n\n${USAGE}`);
    process.exit(message === "help" ? 0 : 2);
  }
  if (args.health) {
    const states = await new SupabaseAgriRepository().getStates();
    warnForStaleSources(states, (details, message) => console.warn(JSON.stringify({ message, ...details })));
    console.log(`health: checked ${states.length} sources`);
    return;
  }
  const results = await runIngestion(args);
  if (!args.dryRun && results.some((result) => result.source === "disaster" && result.totals.inserted > 0)) {
    await maybeAutoPushWarnings().catch((error) => console.warn(`auto-push: ${error instanceof Error ? error.message : error}`));
  }
  for (const result of results) {
    const t = result.totals;
    console.log(`[${result.source}] discovered ${result.discovered}, processed ${result.processed}, skipped ${result.skipped}, failed ${result.failed}; chunks ${t.chunks}, ${args.dryRun ? "would insert" : "inserted"} ${t.inserted}, unchanged ${t.unchanged}, deleted ${t.deleted}, images ${t.images}`);
  }
  const used = results.reduce((sum, result) => ({
    requests: sum.requests + (result.embedding?.requests ?? 0),
    texts: sum.texts + (result.embedding?.texts ?? 0),
    tokens: sum.tokens + (result.embedding?.tokens ?? 0),
  }), { requests: 0, texts: 0, tokens: 0 });
  console.log(`[embedding usage] ${new Date().toISOString()} texts ${used.texts}, requests ${used.requests}, ~tokens ${used.tokens}`);
  const failedEverything = results.some((result) => result.failed > 0 && result.processed === 0);
  process.exit(failedEverything ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("/ingestion/cli.js") || process.argv[1]?.endsWith("/ingestion/cli.ts")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : error);
    process.exit(1);
  });
}
