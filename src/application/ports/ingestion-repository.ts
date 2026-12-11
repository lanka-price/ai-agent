import { KnowledgeLanguage } from "./vector-store.js";

export type IngestionStatus = "PENDING" | "FETCHING" | "PARSING" | "PERSISTING" | "EMBEDDING" | "INDEXING" | "COMPLETE" | "FAILED" | "SKIPPED_UNCHANGED";

export interface SourceIdentity {
  sourceId: string;
  sourceName: string;
  organization: string;
  baseUrl: string;
  sourceType: string;
}

export interface PersistentDocumentInput {
  documentId: string;
  sourceId: string;
  sourceUrl: string;
  canonicalUrl: string;
  contentHash: string;
  title: string;
  language: KnowledgeLanguage;
  contentType: string;
  publishedAt?: string;
  retrievedAt: string;
  extractedText: string;
  storageBucket?: string;
  storageObjectPath?: string;
  rawByteSize?: number;
  pageCount?: number;
  tablesExtracted?: number;
  extractionMetadata?: Record<string, unknown>;
}

export interface PreparedDocument {
  documentId: string;
  revisionId: string;
  revisionNumber: number;
  unchanged: boolean;
}

export interface RunUpdate {
  status: IngestionStatus;
  stage: string;
  documentId?: string;
  contentHash?: string;
  chunksCreated?: number;
  embeddingsCreated?: number;
  errorCode?: string;
  errorMessage?: string;
  completed?: boolean;
  storageObjectPath?: string;
  pageCount?: number;
  tablesExtracted?: number;
}

export interface IngestionRepository {
  beginRun(input: { runId: string; eventId: string; source: string; mode: string; sourceId?: string }): Promise<void>;
  updateRun(runId: string, update: RunUpdate): Promise<void>;
  upsertSource(source: SourceIdentity): Promise<void>;
  prepareDocument(input: PersistentDocumentInput): Promise<PreparedDocument>;
  activateRevision(documentId: string, revisionId: string): Promise<void>;
  recordError(input: { runId: string; source: string; documentUrl: string; stage: string; errorCode: string; errorMessage: string; documentId?: string }): Promise<void>;
}
