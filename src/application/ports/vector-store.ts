export type KnowledgeLanguage = "si" | "ta" | "en" | "mixed";

export interface EmbeddedChunk {
  id: string;
  documentId: string;
  revisionId: string;
  chunkIndex: number;
  text: string;
  tokenCount?: number;
  contentHash: string;
  language?: KnowledgeLanguage;
  embedding: number[];
  embeddingModel: string;
  embeddingVersion: string;
  sourceOrganization?: string;
  sourceType?: string;
  commodityIds?: number[];
  marketIds?: number[];
  publishedAt?: string;
  retrievedAt: string;
  title?: string;
  url: string;
  sectionHeading?: string;
  pageNumber?: number;
  tableTitle?: string;
  tableHeaders?: string[];
  tableRow?: Record<string, string>;
  storageBucket?: string;
  storageObjectPath?: string;
  metadata?: Record<string, unknown>;
}

export interface VectorSearchFilters {
  sourceOrganizations?: string[];
  commodityIds?: number[];
  marketIds?: number[];
  languages?: KnowledgeLanguage[];
  publishedFrom?: string;
  publishedTo?: string;
}

export interface VectorSearchQuery {
  queryText: string;
  queryEmbedding: number[];
  topK: number;
  filters?: VectorSearchFilters;
}

export interface VectorSearchResult {
  chunkId: string;
  documentId: string;
  text: string;
  vectorSimilarity?: number;
  lexicalRank?: number;
  combinedScore: number;
  sourceOrganization?: string;
  sourceType?: string;
  title?: string;
  url: string;
  language?: KnowledgeLanguage;
  publishedAt?: string;
  retrievedAt: string;
  metadata: Record<string, unknown>;
}

export interface VectorStoreHealth {
  status: "ok" | "degraded" | "unavailable";
  store: string;
  dimensions: number;
  detail?: string;
}

export interface VectorStore {
  upsertChunks(chunks: EmbeddedChunk[]): Promise<void>;
  search(query: VectorSearchQuery): Promise<VectorSearchResult[]>;
  /** Soft-deactivates vectors to preserve document lineage. */
  deleteDocument(documentId: string): Promise<void>;
  health(): Promise<VectorStoreHealth>;
}
