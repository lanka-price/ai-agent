import { GoogleGenAI } from "@google/genai";
import { bumpUsage } from "../admin/usage.js";
import { config } from "../config/index.js";

/** Gemini vectors are 768-d (agri_documents.embedding before migration 73, embedding_gemini after). */
export const AGRI_EMBEDDING_DIMENSIONS = 768;
/** Cohere embed-multilingual-v3.0 vectors are 1024-d (agri_documents.embedding after migration 73). */
export const COHERE_EMBEDDING_DIMENSIONS = 1024;
export const COHERE_EMBEDDING_MODEL = "embed-multilingual-v3.0";
export const COHERE_EMBED_URL = "https://api.cohere.com/v2/embed";
/** Cohere accepts at most 96 texts per embed request. */
export const COHERE_MAX_BATCH = 96;
/** Cohere embed allows 2,000 inputs a minute; leave headroom for live queries on the same key. */
const COHERE_INPUTS_PER_MINUTE = 1_500;

/** Free-tier Gemini quotas count every embedded text and every request attempt, so both are tracked. */
export interface EmbeddingUsage {
  requests: number;
  texts: number;
  tokens: number;
}

export interface Embedder {
  readonly provider: string;
  readonly model: string;
  readonly dimensions: number;
  readonly usage?: EmbeddingUsage;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(error: unknown, attempt: number): number | undefined {
  const message = error instanceof Error ? error.message : String(error);
  if (!/429|RESOURCE_EXHAUSTED|rate|quota|timeout|timed out|\b5\d\d\b|ECONNRESET|fetch failed|temporar/i.test(message)) return undefined;
  const hinted = message.match(/retry(?:Delay)?[^0-9]{0,12}(\d+(?:\.\d+)?)\s*s/i);
  return hinted ? Math.ceil(Number(hinted[1]) * 1000) + 500 : 2_000 * 2 ** attempt;
}

/** Free-tier keys also have a per-day request cap; waiting for its reset inside a run is pointless. */
export function isDailyQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /PerDay/i.test(message) && /429|RESOURCE_EXHAUSTED|quota/i.test(message);
}

async function withRetry<T>(operation: () => Promise<T>, attempts = 8): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (isDailyQuotaError(error)) {
        const quota = (error instanceof Error ? error.message : String(error)).match(/"quotaId":\s*"([^"]+)"/)?.[1] ?? "daily request quota";
        throw new Error(`EMBEDDING_DAILY_QUOTA: ${quota} exhausted; rerun after the daily reset.`);
      }
      const delay = retryDelayMs(error, attempt);
      if (delay === undefined || attempt >= attempts - 1) throw error;
      await sleep(Math.min(delay, 65_000));
    }
  }
}

function checked(vectors: number[][], expected: number, dimensions: number, provider: string): number[][] {
  if (vectors.length !== expected) throw new Error(`EMBEDDING_COUNT_MISMATCH: ${provider} returned ${vectors.length} of ${expected}.`);
  for (const vector of vectors) {
    if (vector.length !== dimensions || vector.some((value) => !Number.isFinite(value))) {
      throw new Error(`EMBEDDING_DIMENSION_MISMATCH: ${provider} returned ${vector.length} dimensions; agri_documents needs ${dimensions}.`);
    }
  }
  return vectors;
}

/** Truncated Gemini embeddings are not unit length; cosine ranking does not care, but stored vectors stay comparable. */
function unit(vector: number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

/** Rough token count: Sinhala and Tamil cost about one token per two characters, Latin text one per four. */
export function estimateTokens(text: string): number {
  const indic = text.match(/[\u0B80-\u0BFF\u0D80-\u0DFF]/g)?.length ?? 0;
  return Math.ceil(indic / 2 + (text.length - indic) / 4) + 8;
}

/** Sliding one-minute token budget so a long run stays under the provider's per-minute quota. */
export class TokenBudget {
  private readonly spent: Array<{ at: number; tokens: number }> = [];

  constructor(private readonly perMinute: number, private readonly now: () => number = Date.now, private readonly wait: (ms: number) => Promise<void> = sleep) {}

  public async take(tokens: number): Promise<void> {
    const want = Math.min(tokens, this.perMinute);
    for (;;) {
      const cutoff = this.now() - 60_000;
      while (this.spent.length && this.spent[0].at <= cutoff) this.spent.shift();
      const used = this.spent.reduce((sum, item) => sum + item.tokens, 0);
      if (used + want <= this.perMinute || !this.spent.length) break;
      await this.wait(Math.max(250, this.spent[0].at + 60_000 - this.now() + 50));
    }
    this.spent.push({ at: this.now(), tokens: want });
  }
}

/** batchEmbedContents accepts at most 100 texts per request. */
export const GEMINI_MAX_BATCH = 100;
/** Free-tier Gemini counts every text in a batch against its 100 requests a minute. */
const GEMINI_TEXTS_PER_MINUTE = 100;

export class GeminiEmbedder implements Embedder {
  public readonly provider = "gemini";
  public readonly dimensions = AGRI_EMBEDDING_DIMENSIONS;
  public readonly usage: EmbeddingUsage = { requests: 0, texts: 0, tokens: 0 };
  private readonly client: GoogleGenAI;
  private readonly budget: TokenBudget;
  private readonly textBudget: TokenBudget;
  private readonly batchSize: number;

  constructor(apiKey: string, public readonly model = "gemini-embedding-001", batchSize = GEMINI_MAX_BATCH, private readonly tokensPerMinute = 20_000, private readonly usageKey = "gemini-live") {
    this.client = new GoogleGenAI({ apiKey });
    this.batchSize = Math.min(Math.max(1, Math.floor(batchSize)), GEMINI_MAX_BATCH);
    this.budget = new TokenBudget(tokensPerMinute);
    this.textBudget = new TokenBudget(GEMINI_TEXTS_PER_MINUTE);
  }

  public async embedDocuments(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let offset = 0; offset < texts.length;) {
      // A full batch of long chunks can exceed the per-minute token quota on its own.
      const start = offset;
      let tokens = 0;
      while (offset < texts.length && offset - start < this.batchSize) {
        const next = estimateTokens(texts[offset]);
        if (offset > start && tokens + next > this.tokensPerMinute) break;
        tokens += next;
        offset += 1;
      }
      const batch = texts.slice(start, offset);
      await this.budget.take(tokens);
      await this.textBudget.take(batch.length);
      out.push(...await this.embed(batch, "RETRIEVAL_DOCUMENT"));
    }
    return out;
  }

  public async embedQuery(text: string): Promise<number[]> {
    return (await this.embed([text], "RETRIEVAL_QUERY"))[0];
  }

  private async embed(texts: string[], taskType: string): Promise<number[][]> {
    if (!texts.length) return [];
    let response;
    try {
      response = await withRetry(() => {
        this.usage.requests += 1;
        return this.client.models.embedContent({
          model: this.model,
          contents: texts,
          config: { taskType, outputDimensionality: this.dimensions },
        });
      });
    } catch (error) {
      if (/429|RESOURCE_EXHAUSTED/i.test(error instanceof Error ? error.message : String(error))) bumpUsage(this.usageKey, "429");
      throw error;
    }
    const vectors = checked((response.embeddings ?? []).map((embedding) => unit(embedding.values ?? [])), texts.length, this.dimensions, this.provider);
    const tokens = texts.reduce((sum, text) => sum + estimateTokens(text), 0);
    this.usage.texts += texts.length;
    this.usage.tokens += tokens;
    bumpUsage(this.usageKey, "texts", texts.length);
    bumpUsage(this.usageKey, "tokens", tokens);
    bumpUsage(this.usageKey, "requests", 1);
    return vectors;
  }
}

export type CohereInputType = "search_document" | "search_query";

export interface CohereOptions {
  batchSize?: number;
  inputsPerMinute?: number;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Retry-After is either seconds or an HTTP date. */
export function retryAfterMs(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds * 1000));
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

const COHERE_DOCUMENT_ATTEMPTS = 6;
// A farmer is waiting on a query embedding, so it gives up quickly and search falls back.
const COHERE_QUERY_ATTEMPTS = 2;
const COHERE_MAX_WAIT_MS = 65_000;

export class CohereEmbedder implements Embedder {
  public readonly provider = "cohere";
  public readonly dimensions = COHERE_EMBEDDING_DIMENSIONS;
  public readonly usage: EmbeddingUsage = { requests: 0, texts: 0, tokens: 0 };
  private readonly batchSize: number;
  private readonly budget: TokenBudget;
  private readonly fetcher: typeof fetch;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly apiKey: string, public readonly model = COHERE_EMBEDDING_MODEL, options: CohereOptions = {}) {
    this.batchSize = Math.min(Math.max(1, Math.floor(options.batchSize ?? COHERE_MAX_BATCH)), COHERE_MAX_BATCH);
    this.fetcher = options.fetch ?? ((input, init) => fetch(input, init));
    this.wait = options.wait ?? sleep;
    this.now = options.now ?? Date.now;
    this.budget = new TokenBudget(options.inputsPerMinute ?? COHERE_INPUTS_PER_MINUTE, this.now, this.wait);
  }

  public async embedDocuments(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += this.batchSize) {
      const batch = texts.slice(offset, offset + this.batchSize);
      await this.budget.take(batch.length);
      out.push(...await this.embed(batch, "search_document"));
    }
    return out;
  }

  public async embedQuery(text: string): Promise<number[]> {
    return (await this.embed([text], "search_query"))[0];
  }

  private async embed(texts: string[], inputType: CohereInputType): Promise<number[][]> {
    if (!texts.length) return [];
    const query = inputType === "search_query";
    const attempts = query ? COHERE_QUERY_ATTEMPTS : COHERE_DOCUMENT_ATTEMPTS;
    const payload = JSON.stringify({ model: this.model, texts, input_type: inputType, embedding_types: ["float"], truncate: "END" });
    for (let attempt = 0; ; attempt++) {
      this.usage.requests += 1;
      let response: Response | undefined;
      let failure: string;
      try {
        response = await this.fetcher(COHERE_EMBED_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
          body: payload,
          signal: AbortSignal.timeout(query ? 10_000 : 60_000),
        });
        failure = `HTTP_${response.status}`;
      } catch (error) {
        failure = error instanceof Error ? error.name : "NETWORK_ERROR";
      }

      if (response?.ok) {
        const body = await response.json() as { embeddings?: { float?: number[][] }; meta?: { billed_units?: { input_tokens?: number } } };
        const vectors = checked(body.embeddings?.float ?? [], texts.length, this.dimensions, this.provider);
        const tokens = body.meta?.billed_units?.input_tokens ?? texts.reduce((sum, text) => sum + estimateTokens(text), 0);
        this.usage.texts += texts.length;
        this.usage.tokens += tokens;
        bumpUsage("cohere", "texts", texts.length);
        bumpUsage("cohere", "tokens", tokens);
        bumpUsage("cohere", "requests", 1);
        return vectors;
      }

      const status = response?.status;
      if (status === 429) {
        bumpUsage("cohere", "429");
        const detail = await response!.text().catch(() => "");
        // Trial keys have a monthly call cap; retrying cannot clear it.
        if (/month/i.test(detail)) throw new Error("EMBEDDING_DAILY_QUOTA: Cohere monthly call limit exhausted.");
      } else if (response) {
        await response.body?.cancel().catch(() => undefined);
      }
      const retryable = status === undefined || status === 429 || status === 408 || status >= 500;
      if (!retryable || attempt >= attempts - 1) {
        if (status === 429) throw new Error(`EMBEDDING_RATE_LIMITED: Cohere embed ${failure} after ${attempts} attempts.`);
        throw new Error(`EMBEDDING_FAILED: Cohere embed ${failure}.`);
      }
      const backoff = query ? 500 : 2_000 * 2 ** attempt;
      const hinted = retryAfterMs(response?.headers.get("retry-after"), this.now());
      const delay = hinted ?? backoff;
      if (query && delay > 2_000) throw new Error(`EMBEDDING_RATE_LIMITED: Cohere embed ${failure}.`);
      await this.wait(Math.min(delay, COHERE_MAX_WAIT_MS));
    }
  }
}

export function createEmbedder(options: { provider?: string; apiKey?: string; model?: string } = {}): Embedder {
  const provider = options.provider ?? config.embeddingProvider;
  if (provider === "cohere") {
    // Callers pass their Gemini keys; Cohere only ever uses its own key and model.
    const key = config.cohereApiKey?.trim();
    if (!key) throw new Error("EMBEDDING_PROVIDER_UNAVAILABLE: COHERE_API_KEY is required for Cohere.");
    const configured = config.agriEmbeddingModel?.startsWith("embed-") ? config.agriEmbeddingModel : undefined;
    return new CohereEmbedder(key, options.model ?? configured ?? COHERE_EMBEDDING_MODEL);
  }
  if (provider === "google" || provider === "gemini") {
    const key = options.apiKey ?? config.embeddingApiKey ?? config.geminiApiKey;
    if (!key) throw new Error("EMBEDDING_PROVIDER_UNAVAILABLE: EMBEDDING_API_KEY or GEMINI_API_KEY is required.");
    const usageKey = options.apiKey && options.apiKey === config.agriIngestEmbeddingApiKey ? "gemini-ingest" : "gemini-live";
    return new GeminiEmbedder(key, options.model ?? config.agriEmbeddingModel, undefined, undefined, usageKey);
  }
  throw new Error(`EMBEDDING_PROVIDER_UNAVAILABLE: ${provider} has no agri corpus adapter; use gemini or cohere.`);
}

/** Briefly reuses query embeddings for the same text; embeddings carry no per-user state. */
export class CachedQueryEmbedder implements Embedder {
  private readonly entries = new Map<string, { at: number; vector: Promise<number[]> }>();

  constructor(private readonly inner: Embedder, private readonly ttlMs = 5 * 60_000, private readonly maxEntries = 200, private readonly now: () => number = Date.now) {}

  public get provider(): string { return this.inner.provider; }
  public get model(): string { return this.inner.model; }
  public get dimensions(): number { return this.inner.dimensions; }
  public get usage(): EmbeddingUsage | undefined { return this.inner.usage; }

  public embedDocuments(texts: string[]): Promise<number[][]> {
    return this.inner.embedDocuments(texts);
  }

  public async embedQuery(text: string): Promise<number[]> {
    const key = text.trim();
    const hit = this.entries.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return [...await hit.vector];
    this.entries.delete(key);
    const vector = this.inner.embedQuery(text);
    this.entries.set(key, { at: this.now(), vector });
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
    try {
      return [...await vector];
    } catch (error) {
      if (this.entries.get(key)?.vector === vector) this.entries.delete(key);
      throw error;
    }
  }
}

let singleton: Embedder | undefined;
/** Query embeddings for search_rag. A separate key keeps a long ingestion run from using up live queries. */
export function getAgriEmbedder(): Embedder {
  if (!singleton) {
    const embedder = createEmbedder({ apiKey: config.agriQueryEmbeddingApiKey });
    singleton = embedder.provider === "cohere" ? new CachedQueryEmbedder(embedder) : embedder;
  }
  return singleton;
}
