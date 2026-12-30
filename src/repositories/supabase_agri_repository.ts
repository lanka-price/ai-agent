import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { config } from "../config/index.js";
import { ApplicationError } from "../domain/errors.js";
import { getSupabaseServerClient } from "../infrastructure/database/supabase/client.js";
import { AGRI_EMBEDDING_DIMENSIONS, getAgriEmbedder, type Embedder } from "../ingestion/embedder.js";
import type { AgriChunkMetadata } from "../ingestion/types.js";

export interface AgriMatch {
  id: number;
  content: string;
  metadata: AgriChunkMetadata;
  similarity: number;
  lexicalRank: number;
  score: number;
}

export interface AgriMatchFilter {
  crop?: string;
  district?: string;
  doc_type?: string;
  language?: string;
  published_after?: string;
}

export interface NewAgriRow {
  content: string;
  metadata: AgriChunkMetadata;
  embedding: number[];
}

export interface StoredAgriRow {
  id: number;
  contentHash: string;
  metadata: AgriChunkMetadata;
}

export interface IngestionState {
  source: string;
  lastRunAt?: string;
  lastSuccessAt?: string;
  lastStats?: Record<string, unknown>;
}

/** Same value Postgres stores in the generated agri_documents.content_hash column. */
export function agriContentHash(content: string): string {
  return createHash("md5").update(content, "utf8").digest("hex");
}

function failed(operation: string, error: { message: string; code?: string } | null): never {
  throw new ApplicationError("DATABASE_UNAVAILABLE", `${operation}: ${error?.code ?? "DATABASE_ERROR"}: ${error?.message ?? "unknown error"}`);
}

const PAGE = 1000;

export interface PendingEmbeddingRow {
  id: number;
  content: string;
  docTitle?: string;
  docType?: string;
}

export class SupabaseAgriRepository {
  /** After migration 73 the Gemini vectors live in embedding_gemini. */
  private geminiColumn: "embedding" | "embedding_gemini" = "embedding";

  constructor(
    private readonly clientFactory: () => SupabaseClient = getSupabaseServerClient,
    private readonly embedderFactory: () => Embedder = getAgriEmbedder,
  ) {}

  private get client(): SupabaseClient {
    return this.clientFactory();
  }

  /** Query-side embedding from the configured provider (Cohere search_query when EMBEDDING_PROVIDER=cohere). */
  public async embedQuery(query: string): Promise<number[]> {
    const embedder = this.embedderFactory();
    const vector = await embedder.embedQuery(query);
    if (vector.length !== embedder.dimensions) {
      throw new Error(`EMBEDDING_DIMENSION_MISMATCH: ${embedder.provider} returned ${vector.length} dimensions; expected ${embedder.dimensions}.`);
    }
    return vector;
  }

  public async matchDocuments(embedding: number[], queryText: string, matchCount = 8, filter: AgriMatchFilter = {}): Promise<AgriMatch[]> {
    const cleanFilter = Object.fromEntries(Object.entries(filter).filter(([, value]) => typeof value === "string" && value.trim()));
    const args = {
      query_embedding: JSON.stringify(embedding),
      query_text: queryText,
      match_count: matchCount,
      filter: cleanFilter,
    };
    let { data, error } = await this.client.rpc("match_documents", args);
    // The API role cancels a slow match at 8s. A second try often finishes once the corpus is warm.
    if (error && /57014|statement timeout/i.test(`${error.code ?? ""} ${error.message}`)) {
      ({ data, error } = await this.client.rpc("match_documents", args));
    }
    if (error) failed("AGRI_MATCH_FAILED", error);
    return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
      id: Number(row.id),
      content: String(row.content ?? ""),
      metadata: (row.metadata ?? {}) as AgriChunkMetadata,
      similarity: Number(row.similarity ?? 0),
      lexicalRank: Number(row.lexical_rank ?? 0),
      score: Number(row.score ?? 0),
    }));
  }

  /** Crop- or topic-tagged textbook and guide chunks used by the lessons listing. */
  public async lessonRows(): Promise<Array<{ id: number; content: string; metadata: AgriChunkMetadata }>> {
    const rows: Array<{ id: number; content: string; metadata: AgriChunkMetadata }> = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.client.from("agri_documents")
        .select("id,content,metadata")
        .or("metadata->>doc_type.eq.textbook,metadata->>doc_type.eq.guide")
        .or("metadata->>crop.not.is.null,metadata->>topic.not.is.null")
        .order("id")
        .range(from, from + PAGE - 1);
      if (error) failed("AGRI_READ_FAILED", error);
      rows.push(...(data ?? []).map((row) => ({
        id: Number(row.id),
        content: String(row.content ?? ""),
        metadata: row.metadata as AgriChunkMetadata,
      })));
      if (!data || data.length < PAGE) return rows;
    }
  }

  /** Every stored chunk of one source document, paged past the PostgREST row cap. */
  public async rowsForSource(sourceUrl: string): Promise<StoredAgriRow[]> {
    const rows: StoredAgriRow[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.client.from("agri_documents")
        .select("id,content_hash,metadata").eq("source_url", sourceUrl).order("id").range(from, from + PAGE - 1);
      if (error) failed("AGRI_READ_FAILED", error);
      rows.push(...(data ?? []).map((row) => ({ id: Number(row.id), contentHash: String(row.content_hash), metadata: row.metadata as AgriChunkMetadata })));
      if (!data || data.length < PAGE) return rows;
    }
  }

  public async hasSource(sourceUrl: string): Promise<boolean> {
    const { count, error } = await this.client.from("agri_documents").select("id", { count: "exact", head: true }).eq("source_url", sourceUrl);
    if (error) failed("AGRI_READ_FAILED", error);
    return (count ?? 0) > 0;
  }

  /** Inserts in batches; a row whose (content, source_url) already exists is skipped, so reruns add nothing. */
  public async insertRows(rows: NewAgriRow[], batchSize = 100): Promise<number> {
    let inserted = 0;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const slice = rows.slice(offset, offset + batchSize);
      const gemini = slice.every((row) => row.embedding.length === AGRI_EMBEDDING_DIMENSIONS);
      const write = (column: "embedding" | "embedding_gemini") => this.client.from("agri_documents")
        .upsert(slice.map((row) => ({
          content: row.content,
          metadata: row.metadata,
          [column]: JSON.stringify(row.embedding),
        })), { onConflict: "content_hash,source_url", ignoreDuplicates: true })
        .select("id");
      let { data, error } = await write(gemini ? this.geminiColumn : "embedding");
      if (error && gemini && this.geminiColumn === "embedding" && /expected 1024 dimensions/i.test(error.message)) {
        this.geminiColumn = "embedding_gemini";
        ({ data, error } = await write(this.geminiColumn));
      }
      if (error) failed("AGRI_WRITE_FAILED", error);
      inserted += data?.length ?? 0;
    }
    return inserted;
  }

  /** Fails unless migration 73 has added the 1024-d embedding column. */
  public async assertCohereSchema(): Promise<void> {
    const { error } = await this.client.from("agri_documents").select("embedding_gemini").limit(1);
    if (error) throw new Error("COHERE_SCHEMA_MISSING: apply docs/sql/73_embedding_cohere.sql first.");
  }

  public async countRows(pendingOnly = false): Promise<number> {
    let query = this.client.from("agri_documents").select("id", { count: "exact", head: true });
    if (pendingOnly) query = query.is("embedding", null);
    const { count, error } = await query;
    if (error) failed("AGRI_READ_FAILED", error);
    return count ?? 0;
  }

  /** Rows after `afterId` that still have no Cohere vector, in id order. */
  public async pendingEmbeddingRows(afterId: number, limit: number): Promise<PendingEmbeddingRow[]> {
    const { data, error } = await this.client.from("agri_documents")
      .select("id,content,doc_title:metadata->>doc_title,doc_type:metadata->>doc_type")
      .is("embedding", null).gt("id", afterId).order("id").limit(limit);
    if (error) failed("AGRI_READ_FAILED", error);
    return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((row) => ({
      id: Number(row.id),
      content: String(row.content),
      docTitle: row.doc_title ? String(row.doc_title) : undefined,
      docType: row.doc_type ? String(row.doc_type) : undefined,
    }));
  }

  /** Fills empty Cohere vectors in one statement; rows already filled are left alone. */
  public async setEmbeddings(items: Array<{ id: number; embedding: number[] }>): Promise<number> {
    const { data, error } = await this.client.rpc("set_agri_embeddings", {
      items: items.map((item) => ({ id: item.id, embedding: JSON.stringify(item.embedding) })),
    });
    if (error) failed("AGRI_UPDATE_FAILED", error);
    return Number(data ?? 0);
  }

  /** Rewrites one row's metadata; content and embedding are untouched. */
  public async updateMetadata(id: number, metadata: AgriChunkMetadata): Promise<void> {
    const { error } = await this.client.from("agri_documents").update({ metadata }).eq("id", id);
    if (error) failed("AGRI_UPDATE_FAILED", error);
  }

  public async deleteIds(ids: number[], batchSize = 200): Promise<number> {
    let deleted = 0;
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      const batch = ids.slice(offset, offset + batchSize);
      const { error } = await this.client.from("agri_documents").delete().in("id", batch);
      if (error) failed("AGRI_DELETE_FAILED", error);
      deleted += batch.length;
    }
    return deleted;
  }

  /** Live rows of one disaster event (same event type and place), whatever bulletin they came from. */
  public async rowsForEvent(eventKey: string): Promise<StoredAgriRow[]> {
    const { data, error } = await this.client.from("agri_documents")
      .select("id,content_hash,metadata").eq("metadata->>event_key", eventKey).limit(PAGE);
    if (error) failed("AGRI_READ_FAILED", error);
    return (data ?? []).map((row) => ({ id: Number(row.id), contentHash: String(row.content_hash), metadata: row.metadata as AgriChunkMetadata }));
  }

  /** Newest disaster bulletins. Callers still drop expired ones with warningIsActive. */
  public async warningRows(): Promise<Array<{ id: number; content: string; metadata: AgriChunkMetadata }>> {
    const { data, error } = await this.client.from("agri_documents")
      .select("id,content,metadata").eq("metadata->>doc_type", "disaster_warning")
      .order("id", { ascending: false }).limit(PAGE);
    if (error) failed("AGRI_READ_FAILED", error);
    return (data ?? []).map((row) => ({ id: Number(row.id), content: String(row.content), metadata: row.metadata as AgriChunkMetadata }));
  }

  /** Newest guide and video chunks, used to list freshly ingested corpus items. */
  public async freshCorpusRows(limit = 80, language?: string): Promise<Array<{ id: number; content: string; metadata: AgriChunkMetadata }>> {
    let query = this.client.from("agri_documents")
      .select("id,content,metadata")
      .in("metadata->>doc_type", ["guide", "video_transcript", "product_guide"]);
    if (language) query = query.eq("metadata->>language", language);
    const { data, error } = await query.order("id", { ascending: false }).limit(limit);
    if (error) failed("AGRI_READ_FAILED", error);
    return (data ?? []).map((row) => ({ id: Number(row.id), content: String(row.content), metadata: row.metadata as AgriChunkMetadata }));
  }

  /** Disaster bulletins of the given event types that have not expired, newest first. */
  public async disasterEvents(eventTypes: string[]): Promise<Array<{ id: number; content: string; metadata: AgriChunkMetadata }>> {
    const { data, error } = await this.client.from("agri_documents")
      .select("id,content,metadata").eq("metadata->>doc_type", "disaster_warning")
      .in("metadata->>event_type", eventTypes)
      .or(`metadata->>valid_until.is.null,metadata->>valid_until.gte.${new Date().toISOString()}`)
      .order("id", { ascending: false }).limit(PAGE);
    if (error) failed("AGRI_READ_FAILED", error);
    return (data ?? []).map((row) => ({ id: Number(row.id), content: String(row.content), metadata: row.metadata as AgriChunkMetadata }));
  }

  /** Warnings whose validity ended before the cutoff. */
  public async expiredWarningIds(beforeIso: string): Promise<number[]> {
    const { data, error } = await this.client.from("agri_documents")
      .select("id").eq("metadata->>doc_type", "disaster_warning").lt("metadata->>valid_until", beforeIso).limit(PAGE);
    if (error) failed("AGRI_READ_FAILED", error);
    return (data ?? []).map((row) => Number(row.id));
  }

  public async getState(source: string): Promise<IngestionState | undefined> {
    const { data, error } = await this.client.from("ingestion_state").select("*").eq("source", source).maybeSingle();
    if (error) failed("INGESTION_STATE_READ_FAILED", error);
    if (!data) return undefined;
    return { source, lastRunAt: data.last_run_at ?? undefined, lastSuccessAt: data.last_success_at ?? undefined, lastStats: data.last_stats ?? {} };
  }

  public async getStates(): Promise<IngestionState[]> {
    const { data, error } = await this.client.from("ingestion_state").select("*");
    if (error) failed("INGESTION_STATE_READ_FAILED", error);
    return (data ?? []).map((row) => ({
      source: String(row.source),
      lastRunAt: row.last_run_at ?? undefined,
      lastSuccessAt: row.last_success_at ?? undefined,
      lastStats: row.last_stats ?? {},
    }));
  }

  public async saveState(state: IngestionState): Promise<void> {
    const row: Record<string, unknown> = { source: state.source, updated_at: new Date().toISOString() };
    if (state.lastRunAt) row.last_run_at = state.lastRunAt;
    if (state.lastSuccessAt) row.last_success_at = state.lastSuccessAt;
    if (state.lastStats) row.last_stats = state.lastStats;
    const { error } = await this.client.from("ingestion_state").upsert(row, { onConflict: "source" });
    if (error) failed("INGESTION_STATE_WRITE_FAILED", error);
  }

  /** Overwrites the same path on reruns, so a document keeps stable image URLs. */
  public async uploadImage(path: string, bytes: Uint8Array, contentType: string): Promise<string> {
    const bucket = this.client.storage.from(config.agriImageBucket);
    const { error } = await bucket.upload(path, bytes, { contentType, upsert: true, cacheControl: "604800" });
    if (error) throw new ApplicationError("DATABASE_UNAVAILABLE", `AGRI_IMAGE_UPLOAD_FAILED: ${error.message}`);
    return bucket.getPublicUrl(path).data.publicUrl;
  }
}

export const agriRepository = new SupabaseAgriRepository();
