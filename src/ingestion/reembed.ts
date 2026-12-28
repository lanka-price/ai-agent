import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { COHERE_MAX_BATCH, type Embedder } from "./embedder.js";
import type { PendingEmbeddingRow, SupabaseAgriRepository } from "../repositories/supabase_agri_repository.js";

/** Cohere trial keys: 1,000 API calls a month and 2,000 embed inputs a minute. */
export const COHERE_TRIAL_MONTHLY_CALLS = 1_000;
export const COHERE_INPUTS_PER_MINUTE = 2_000;

export interface ReembedEstimate {
  texts: number;
  requests: number;
  monthlyCallShare: number;
  minimumMinutes: number;
}

export function estimateReembed(texts: number): ReembedEstimate {
  const requests = Math.ceil(texts / COHERE_MAX_BATCH);
  return {
    texts,
    requests,
    monthlyCallShare: requests / COHERE_TRIAL_MONTHLY_CALLS,
    minimumMinutes: Math.ceil(texts / COHERE_INPUTS_PER_MINUTE),
  };
}

/** The same text SupabaseAgriWriter embeds, so backfilled and newly ingested rows match. */
export function embeddingText(row: PendingEmbeddingRow): string {
  return row.docType !== "disaster_warning" && row.docTitle ? `${row.docTitle}\n${row.content}` : row.content;
}

export interface ReembedProgress {
  model: string;
  lastId: number;
  embedded: number;
  updatedAt: string;
}

export interface ProgressStore {
  load(): Promise<ReembedProgress | undefined>;
  save(progress: ReembedProgress): Promise<void>;
}

export function fileProgressStore(path: string): ProgressStore {
  return {
    async load() {
      try {
        return JSON.parse(await readFile(path, "utf8")) as ReembedProgress;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async save(progress) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify(progress, null, 2));
      await rename(`${path}.tmp`, path);
    },
  };
}

export interface ReembedResult {
  embedded: number;
  lastId: number;
  remaining: number;
  failures: string[];
  elapsedMs: number;
}

type ReembedRepository = Pick<SupabaseAgriRepository, "assertCohereSchema" | "countRows" | "pendingEmbeddingRows" | "setEmbeddings">;

export async function reembedCorpus(
  repository: ReembedRepository,
  embedder: Embedder,
  store: ProgressStore,
  options: { maxBatches?: number; log?: (message: string) => void } = {},
): Promise<ReembedResult> {
  const log = options.log ?? (() => undefined);
  await repository.assertCohereSchema();
  const started = Date.now();
  const saved = await store.load();
  const resumed = saved?.model === embedder.model ? saved : undefined;
  let lastId = resumed?.lastId ?? 0;
  let total = resumed?.embedded ?? 0;
  let embedded = 0;
  let batches = 0;
  let swept = lastId === 0;
  const failures: string[] = [];
  if (lastId) log(`resuming after id ${lastId}`);

  for (;;) {
    if (options.maxBatches !== undefined && batches >= options.maxBatches) break;
    const rows = await repository.pendingEmbeddingRows(lastId, COHERE_MAX_BATCH);
    if (!rows.length) {
      // A row committed late below the checkpoint is picked up by one final sweep from the start.
      if (swept) break;
      swept = true;
      lastId = 0;
      continue;
    }
    try {
      const vectors = await embedder.embedDocuments(rows.map(embeddingText));
      const written = await repository.setEmbeddings(rows.map((row, index) => ({ id: row.id, embedding: vectors[index] })));
      embedded += written;
      total += written;
      batches += 1;
      lastId = rows[rows.length - 1].id;
      await store.save({ model: embedder.model, lastId, embedded: total, updatedAt: new Date().toISOString() });
      log(`batch ${batches}: ${written} rows through id ${lastId} (${embedded} this run)`);
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : "unknown error";
      failures.push(`after id ${lastId}: ${message}`);
      log(`stopped after id ${lastId}: ${message}`);
      break;
    }
  }
  return { embedded, lastId, remaining: await repository.countRows(true), failures, elapsedMs: Date.now() - started };
}
