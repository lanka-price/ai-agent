import {
  EmbeddedChunk, VectorSearchQuery, VectorSearchResult, VectorStore, VectorStoreHealth,
} from "../../application/ports/vector-store.js";
import { config } from "../../config/index.js";
import { isFixtureReference } from "../../ingestion/fixture-guard.js";
import { getSupabaseServerClient } from "../database/supabase/client.js";

function throwDatabase(operation: string, error: { message: string; code?: string } | null): never {
  throw new Error(`${operation}: ${error?.code ?? "DATABASE_ERROR"}: ${error?.message ?? "unknown error"}`);
}

export class SupabasePgVectorStore implements VectorStore {
  public async upsertChunks(chunks: EmbeddedChunk[]): Promise<void> {
    if (!chunks.length) return;
    if (chunks.some((chunk) => isFixtureReference({ url: chunk.url, title: chunk.title, text: chunk.text }))) {
      throw new Error("FIXTURE_NOT_ALLOWED");
    }
    for (const chunk of chunks) {
      if (chunk.embedding.length !== config.embeddingDimensions) {
        throw new Error(`EMBEDDING_DIMENSION_MISMATCH: expected ${config.embeddingDimensions}, received ${chunk.embedding.length}.`);
      }
    }
    const client = getSupabaseServerClient();
    for (let offset = 0; offset < chunks.length; offset += 100) {
      const batch = chunks.slice(offset, offset + 100);
      const { error } = await client.from("document_chunks").upsert(batch.map((chunk) => ({
        chunk_id: chunk.id, document_id: chunk.documentId, revision_id: chunk.revisionId,
        chunk_index: chunk.chunkIndex, text: chunk.text, token_count: chunk.tokenCount,
        content_hash: chunk.contentHash, language: chunk.language,
        embedding: JSON.stringify(chunk.embedding), embedding_model: chunk.embeddingModel,
        embedding_version: chunk.embeddingVersion, source_organization: chunk.sourceOrganization,
        source_type: chunk.sourceType, published_at: chunk.publishedAt,
        retrieved_at: chunk.retrievedAt, title: chunk.title, url: chunk.url,
        section_heading: chunk.sectionHeading, page_number: chunk.pageNumber,
        table_title: chunk.tableTitle, table_headers: chunk.tableHeaders,
        table_row: chunk.tableRow, storage_bucket: chunk.storageBucket,
        storage_object_path: chunk.storageObjectPath, metadata: chunk.metadata ?? {}, active: true,
        updated_at: new Date().toISOString(),
      })), { onConflict: "chunk_id" });
      if (error) throwDatabase("VECTOR_WRITE_FAILED", error);

      const commodities = batch.flatMap((chunk) => (chunk.commodityIds ?? []).map((commodityId) => ({ chunk_id: chunk.id, commodity_id: commodityId })));
      const markets = batch.flatMap((chunk) => (chunk.marketIds ?? []).map((marketId) => ({ chunk_id: chunk.id, market_id: marketId })));
      if (commodities.length) {
        const { error: mappingError } = await client.from("document_chunk_commodities").upsert(commodities, { onConflict: "chunk_id,commodity_id", ignoreDuplicates: true });
        if (mappingError) throwDatabase("COMMODITY_MAPPING_WRITE_FAILED", mappingError);
      }
      if (markets.length) {
        const { error: mappingError } = await client.from("document_chunk_markets").upsert(markets, { onConflict: "chunk_id,market_id", ignoreDuplicates: true });
        if (mappingError) throwDatabase("MARKET_MAPPING_WRITE_FAILED", mappingError);
      }
    }
  }

  public async search(query: VectorSearchQuery): Promise<VectorSearchResult[]> {
    if (query.queryEmbedding.length !== config.embeddingDimensions) throw new Error("EMBEDDING_DIMENSION_MISMATCH");
    const { data, error } = await getSupabaseServerClient().rpc("search_document_chunks_hybrid", {
      query_text: query.queryText,
      query_embedding: JSON.stringify(query.queryEmbedding),
      match_count: Math.min(Math.max(query.topK, 1), 50),
      filter_source_organizations: query.filters?.sourceOrganizations ?? null,
      filter_commodity_ids: query.filters?.commodityIds ?? null,
      filter_market_ids: query.filters?.marketIds ?? null,
      filter_languages: query.filters?.languages ?? null,
      filter_published_from: query.filters?.publishedFrom ?? null,
      filter_published_to: query.filters?.publishedTo ?? null,
    });
    if (error) throwDatabase("VECTOR_STORE_UNAVAILABLE", error);
    return ((data ?? []) as any[]).map((row) => ({
      chunkId: row.chunk_id, documentId: row.document_id, text: row.chunk_text,
      vectorSimilarity: row.vector_similarity == null ? undefined : Number(row.vector_similarity),
      lexicalRank: row.lexical_rank == null ? undefined : Number(row.lexical_rank),
      combinedScore: Number(row.combined_score), sourceOrganization: row.source_organization ?? undefined,
      sourceType: row.source_type ?? undefined, title: row.title ?? undefined, url: row.url,
      language: row.language ?? undefined, publishedAt: row.published_at ?? undefined,
      retrievedAt: row.retrieved_at, metadata: row.metadata ?? {},
    }));
  }

  public async deleteDocument(documentId: string): Promise<void> {
    const { error } = await getSupabaseServerClient().from("document_chunks")
      .update({ active: false, updated_at: new Date().toISOString() }).eq("document_id", documentId);
    if (error) throwDatabase("VECTOR_DEACTIVATION_FAILED", error);
  }

  public async health(): Promise<VectorStoreHealth> {
    try {
      const { error } = await getSupabaseServerClient().from("document_chunks").select("chunk_id", { head: true, count: "exact" });
      if (error) return { status: "unavailable", store: "supabase", dimensions: config.embeddingDimensions, detail: error.code };
      return { status: "ok", store: "supabase", dimensions: config.embeddingDimensions };
    } catch (error) {
      return { status: "unavailable", store: "supabase", dimensions: config.embeddingDimensions, detail: error instanceof Error ? error.message : String(error) };
    }
  }
}
