import { GoogleGenAI } from "@google/genai";
import { OpenAIEmbeddings } from "@langchain/openai";
import { EmbeddingProvider } from "../../application/ports/embedding-provider.js";
import { config } from "../../config/index.js";

function isTransient(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /429|rate|timeout|timed out|5\d\d|ECONNRESET|temporar/i.test(message);
}

async function retryTransient<T>(operation: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return await operation(); }
    catch (error) {
      last = error;
      if (!isTransient(error) || attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** (attempt - 1)));
    }
  }
  throw last;
}

/** EMBEDDING_PROVIDER=cohere switches agri_documents only; the document_chunks archive stays on Gemini. */
export function archiveEmbeddingProvider(): Exclude<typeof config.embeddingProvider, "cohere"> {
  return config.embeddingProvider === "cohere" ? "google" : config.embeddingProvider;
}

export class LangChainEmbeddingProvider implements EmbeddingProvider {
  public readonly providerId = archiveEmbeddingProvider();
  public readonly modelId = config.embeddingModel;
  public readonly dimensions = config.embeddingDimensions;
  private readonly googleClient?: GoogleGenAI;
  private readonly openaiClient?: OpenAIEmbeddings;

  constructor() {
    if (this.providerId === "google") {
      if (!config.geminiApiKey) throw new Error("EMBEDDING_PROVIDER_UNAVAILABLE: GEMINI_API_KEY is missing.");
      this.googleClient = new GoogleGenAI({ apiKey: config.geminiApiKey });
    } else {
      if (!config.openaiApiKey) throw new Error("EMBEDDING_PROVIDER_UNAVAILABLE: OPENAI_API_KEY is missing.");
      this.openaiClient = new OpenAIEmbeddings({ apiKey: config.openaiApiKey, model: this.modelId, dimensions: this.dimensions });
    }
  }

  public async embedQuery(text: string): Promise<number[]> {
    const vector = this.googleClient
      ? await retryTransient(() => this.embedGoogle([`Retrieval query: ${text}`]).then((vectors) => vectors[0]))
      : await retryTransient(() => this.openaiClient!.embedQuery(text));
    this.assertDimensions(vector);
    return vector;
  }

  public async embedDocuments(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const vectors: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += config.embeddingBatchSize) {
      const batch = texts.slice(offset, offset + config.embeddingBatchSize);
      const embedded = this.googleClient
        ? await retryTransient(() => this.embedGoogle(batch.map((text) => `Retrieval document: ${text}`)))
        : await retryTransient(() => this.openaiClient!.embedDocuments(batch));
      if (embedded.length !== batch.length) throw new Error("EMBEDDING_COUNT_MISMATCH");
      embedded.forEach((vector) => this.assertDimensions(vector));
      vectors.push(...embedded);
    }
    return vectors;
  }

  public async health(): Promise<{ status: "ok" | "unavailable"; dimensions?: number; error?: string }> {
    try {
      await this.embedQuery("Lanka Price embedding health check");
      return { status: "ok", dimensions: this.dimensions };
    } catch (error) {
      return { status: "unavailable", dimensions: this.dimensions, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private assertDimensions(vector: number[]): void {
    if (vector.length !== this.dimensions || vector.some((value) => !Number.isFinite(value))) {
      throw new Error(`EMBEDDING_DIMENSION_MISMATCH: expected ${this.dimensions}, received ${vector.length}.`);
    }
  }

  private async embedGoogle(texts: string[]): Promise<number[][]> {
    const response = await this.googleClient!.models.embedContent({
      model: this.modelId,
      contents: texts.map((text) => ({ role: "user", parts: [{ text }] })),
      config: { outputDimensionality: this.dimensions },
    });
    return (response.embeddings ?? []).map((embedding) => embedding.values ?? []);
  }
}

let singleton: EmbeddingProvider | undefined;
export function getEmbeddingProvider(): EmbeddingProvider {
  singleton ??= new LangChainEmbeddingProvider();
  return singleton!;
}

let healthCache: { checkedAt: number; status: "ok" | "unavailable"; detail?: string } | undefined;
export async function embeddingProviderHealth(): Promise<{ status: "ok" | "unavailable"; provider: string; model: string; dimensions: number; detail?: string }> {
  if (!healthCache || Date.now() - healthCache.checkedAt > 5 * 60_000) {
    try {
      await getEmbeddingProvider().embedQuery("Lanka Price embedding health check");
      healthCache = { checkedAt: Date.now(), status: "ok" };
    } catch (error) {
      healthCache = { checkedAt: Date.now(), status: "unavailable", detail: error instanceof Error ? error.message : String(error) };
    }
  }
  return { status: healthCache.status, provider: archiveEmbeddingProvider(), model: config.embeddingModel, dimensions: config.embeddingDimensions, detail: healthCache.detail };
}
