export interface EmbeddingProvider {
  readonly providerId: string;
  readonly modelId: string;
  readonly dimensions: number;
  embedQuery(text: string): Promise<number[]>;
  embedDocuments(texts: string[]): Promise<number[][]>;
  health(): Promise<{ status: "ok" | "unavailable"; dimensions?: number; error?: string }>;
}
