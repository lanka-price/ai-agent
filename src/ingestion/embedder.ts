import { GoogleGenAI } from "@google/genai";
import { config } from "../config/index.js";

/** agri_documents.embedding is vector(768); every provider must return exactly this. */
export const AGRI_EMBEDDING_DIMENSIONS = 768;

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

export class GeminiEmbedder implements Embedder {
  public readonly provider = "gemini";
  public readonly dimensions = AGRI_EMBEDDING_DIMENSIONS;
  public readonly usage: EmbeddingUsage = { requests: 0, texts: 0, tokens: 0 };
  private readonly client: GoogleGenAI;
  private readonly budget: TokenBudget;

  constructor(apiKey: string, public readonly model = "gemini-embedding-001", private readonly batchSize = 20, tokensPerMinute = 20_000) {
    this.client = new GoogleGenAI({ apiKey });
    this.budget = new TokenBudget(tokensPerMinute);
  }

  public async embedDocuments(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += this.batchSize) {
      const batch = texts.slice(offset, offset + this.batchSize);
      await this.budget.take(batch.reduce((sum, text) => sum + estimateTokens(text), 0));
      out.push(...await this.embed(batch, "RETRIEVAL_DOCUMENT"));
    }
    return out;
  }

  public async embedQuery(text: string): Promise<number[]> {
    return (await this.embed([text], "RETRIEVAL_QUERY"))[0];
  }

  private async embed(texts: string[], taskType: string): Promise<number[][]> {
    if (!texts.length) return [];
    const response = await withRetry(() => {
      this.usage.requests += 1;
      return this.client.models.embedContent({
        model: this.model,
        contents: texts,
        config: { taskType, outputDimensionality: this.dimensions },
      });
    });
    const vectors = checked((response.embeddings ?? []).map((embedding) => unit(embedding.values ?? [])), texts.length, this.dimensions, this.provider);
    this.usage.texts += texts.length;
    this.usage.tokens += texts.reduce((sum, text) => sum + estimateTokens(text), 0);
    return vectors;
  }
}

/** Cohere multilingual v3 returns 1024 dimensions, so it needs a re-created column before it can be used. */
export class CohereEmbedder implements Embedder {
  public readonly provider = "cohere";
  public readonly dimensions = AGRI_EMBEDDING_DIMENSIONS;
  public readonly usage: EmbeddingUsage = { requests: 0, texts: 0, tokens: 0 };

  constructor(private readonly apiKey: string, public readonly model = "embed-multilingual-v3.0", private readonly batchSize = 96) {}

  public async embedDocuments(texts: string[]): Promise<number[][]> {
    const out: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += this.batchSize) {
      out.push(...await this.embed(texts.slice(offset, offset + this.batchSize), "search_document"));
    }
    return out;
  }

  public async embedQuery(text: string): Promise<number[]> {
    return (await this.embed([text], "search_query"))[0];
  }

  private async embed(texts: string[], inputType: string): Promise<number[][]> {
    if (!texts.length) return [];
    const body = await withRetry(async () => {
      this.usage.requests += 1;
      const response = await fetch("https://api.cohere.com/v2/embed", {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.model, texts, input_type: inputType, embedding_types: ["float"] }),
      });
      if (!response.ok) throw new Error(`Cohere embed ${response.status}: ${(await response.text()).slice(0, 200)}`);
      return await response.json() as { embeddings?: { float?: number[][] } };
    });
    const vectors = checked(body.embeddings?.float ?? [], texts.length, this.dimensions, this.provider);
    this.usage.texts += texts.length;
    this.usage.tokens += texts.reduce((sum, text) => sum + estimateTokens(text), 0);
    return vectors;
  }
}

export function createEmbedder(options: { provider?: string; apiKey?: string; model?: string } = {}): Embedder {
  const provider = options.provider ?? config.embeddingProvider;
  if (provider === "cohere") {
    const key = options.apiKey ?? config.embeddingApiKey;
    if (!key) throw new Error("EMBEDDING_PROVIDER_UNAVAILABLE: EMBEDDING_API_KEY is required for Cohere.");
    return new CohereEmbedder(key, options.model ?? config.agriEmbeddingModel);
  }
  if (provider === "google" || provider === "gemini") {
    const key = options.apiKey ?? config.embeddingApiKey ?? config.geminiApiKey;
    if (!key) throw new Error("EMBEDDING_PROVIDER_UNAVAILABLE: EMBEDDING_API_KEY or GEMINI_API_KEY is required.");
    return new GeminiEmbedder(key, options.model ?? config.agriEmbeddingModel);
  }
  throw new Error(`EMBEDDING_PROVIDER_UNAVAILABLE: ${provider} has no agri corpus adapter; use gemini or cohere.`);
}

let singleton: Embedder | undefined;
/** Query embeddings for search_rag. A separate key keeps a long ingestion run from using up live queries. */
export function getAgriEmbedder(): Embedder {
  singleton ??= createEmbedder({ apiKey: config.agriQueryEmbeddingApiKey });
  return singleton;
}
