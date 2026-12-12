import { z } from "zod";
import { isFixtureReference } from "../../ingestion/fixture-guard.js";
import { getEmbeddingProvider } from "../../infrastructure/embeddings/provider.js";
import { commodityRepository, marketRepository } from "../../infrastructure/database/repositories.js";
import { getSupabaseServerClient } from "../../infrastructure/database/supabase/client.js";
import { getVectorStore } from "../../infrastructure/vector/index.js";

export const RAGQueryInputSchema = z.object({
  query: z.string().trim().min(2).max(2_000),
  sourceOrganizations: z.array(z.string().min(1)).max(20).optional(),
  commodities: z.array(z.string().min(1)).max(20).optional(),
  markets: z.array(z.string().min(1)).max(20).optional(),
  language: z.enum(["si", "ta", "en", "mixed"]).optional(),
  dateRange: z.object({ from: z.string().datetime().optional(), to: z.string().datetime().optional() }).optional(),
  topK: z.number().int().min(1).max(20).default(4),
  crop: z.string().optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

export interface RAGEvidenceResult {
  evidenceId: string;
  documentId: string;
  chunkId: string;
  text: string;
  sourceOrganization?: string;
  sourceType?: string;
  title?: string;
  url: string;
  publishedAt?: string;
  retrievedAt: string;
  relevance: number;
  vectorSimilarity?: number;
  lexicalRank?: number;
  metadata: Record<string, unknown>;
}

async function resolveIds(values: string[] | undefined, resolver: (value: string) => Promise<{ id: number }>): Promise<number[] | undefined> {
  if (!values?.length) return undefined;
  return Promise.all(values.map(async (value) => (await resolver(value)).id));
}

export class RAGService {
  public async search(rawInput: z.input<typeof RAGQueryInputSchema>): Promise<RAGEvidenceResult[]> {
    const input = RAGQueryInputSchema.parse(rawInput);
    const requestedCommodities = input.commodities ?? (input.crop ? [input.crop] : undefined);
    const topK = input.limit ?? input.topK;
    const [{ count, error }, commodityIds, marketIds] = await Promise.all([
      getSupabaseServerClient().from("document_chunks").select("chunk_id", { count: "exact", head: true }).eq("active", true),
      resolveIds(requestedCommodities, (value) => commodityRepository.resolve(value)),
      resolveIds(input.markets, (value) => marketRepository.resolve(value)),
    ]);
    if (error) throw new Error(`VECTOR_STORE_UNAVAILABLE: ${error.message}`);
    if (!count) return [];
    const queryEmbedding = await getEmbeddingProvider().embedQuery(input.query);
    const results = await getVectorStore().search({
      queryText: input.query, queryEmbedding, topK,
      filters: {
        sourceOrganizations: input.sourceOrganizations, commodityIds, marketIds,
        languages: input.language ? [input.language] : undefined,
        publishedFrom: input.dateRange?.from, publishedTo: input.dateRange?.to,
      },
    });
    return results.filter((result) => !isFixtureReference({ url: result.url, title: result.title, text: result.text })).map((result) => ({
      evidenceId: `rag_${result.chunkId}`, documentId: result.documentId, chunkId: result.chunkId,
      text: result.text, sourceOrganization: result.sourceOrganization, sourceType: result.sourceType,
      title: result.title, url: result.url, publishedAt: result.publishedAt,
      retrievedAt: result.retrievedAt, relevance: result.combinedScore,
      vectorSimilarity: result.vectorSimilarity, lexicalRank: result.lexicalRank, metadata: result.metadata,
    }));
  }
}

export class AgriRAGTool {
  constructor(private readonly service = new RAGService()) {}
  public async retrieve(input: z.input<typeof RAGQueryInputSchema>): Promise<RAGEvidenceResult[]> {
    return this.service.search(input);
  }
}

export const agriRAGTool = new AgriRAGTool();
