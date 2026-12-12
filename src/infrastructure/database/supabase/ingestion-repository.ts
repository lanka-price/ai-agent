import { IngestionRepository, PersistentDocumentInput, PreparedDocument, RunUpdate, SourceIdentity } from "../../../application/ports/ingestion-repository.js";
import { isFixtureReference } from "../../../ingestion/fixture-guard.js";
import { getSupabaseServerClient } from "./client.js";

function fail(operation: string, error: { code?: string; message: string } | null): never {
  throw new Error(`${operation}: ${error?.code ?? "DATABASE_ERROR"}: ${error?.message ?? "unknown error"}`);
}

export class SupabaseIngestionRepository implements IngestionRepository {
  public async beginRun(input: { runId: string; eventId: string; source: string; mode: string; sourceId?: string }): Promise<void> {
    const now = new Date().toISOString();
    const { error } = await getSupabaseServerClient().from("ingestion_runs").upsert({
      run_id: input.runId, event_id: input.eventId, source: input.source, source_id: input.sourceId,
      mode: input.mode, status: "PENDING", stage: "PENDING", started_at: now, updated_at: now,
    }, { onConflict: "run_id" });
    if (error) fail("DATABASE_FAILED_BEGIN_RUN", error);
  }

  public async updateRun(runId: string, update: RunUpdate): Promise<void> {
    const row: Record<string, unknown> = {
      status: update.status, stage: update.stage, updated_at: new Date().toISOString(),
    };
    if (update.documentId !== undefined) row.document_id = update.documentId;
    if (update.contentHash !== undefined) row.content_hash = update.contentHash;
    if (update.chunksCreated !== undefined) row.chunks_created = update.chunksCreated;
    if (update.embeddingsCreated !== undefined) row.embeddings_created = update.embeddingsCreated;
    if (update.errorCode !== undefined) row.error_code = update.errorCode;
    if (update.errorMessage !== undefined) row.error_message = update.errorMessage.slice(0, 1_000);
    if (update.storageObjectPath !== undefined) row.storage_object_path = update.storageObjectPath;
    if (update.pageCount !== undefined) row.page_count = update.pageCount;
    if (update.tablesExtracted !== undefined) row.tables_extracted = update.tablesExtracted;
    if (update.completed) row.finished_at = new Date().toISOString();
    const { error } = await getSupabaseServerClient().from("ingestion_runs").update(row).eq("run_id", runId);
    if (error) fail("DATABASE_FAILED_UPDATE_RUN", error);
  }

  public async upsertSource(source: SourceIdentity): Promise<void> {
    if (isFixtureReference({ url: source.baseUrl, title: source.sourceName })) throw new Error("FIXTURE_NOT_ALLOWED");
    const { error } = await getSupabaseServerClient().from("source_registry").upsert({
      source_id: source.sourceId, source_name: source.sourceName, organization: source.organization,
      base_url: source.baseUrl, canonical_base_url: source.baseUrl, source_type: source.sourceType,
      active: true, ingestion_policy: "APPROVED", updated_at: new Date().toISOString(),
    }, { onConflict: "source_id" });
    if (error) fail("DATABASE_FAILED_UPSERT_SOURCE", error);
  }

  public async prepareDocument(input: PersistentDocumentInput): Promise<PreparedDocument> {
    if (isFixtureReference({ url: input.sourceUrl, title: input.title })) throw new Error("FIXTURE_NOT_ALLOWED");
    const client = getSupabaseServerClient();
    const { data: existingRevision, error: lookupError } = await client.from("source_document_revisions")
      .select("revision_id,revision_number").eq("document_id", input.documentId)
      .eq("content_hash", input.contentHash).maybeSingle();
    if (lookupError) fail("DATABASE_FAILED_FIND_REVISION", lookupError);
    if (existingRevision) {
      const { data: document, error: documentLookupError } = await client.from("source_documents")
        .select("active_revision_id").eq("document_id", input.documentId).maybeSingle();
      if (documentLookupError) fail("DATABASE_FAILED_FIND_ACTIVE_REVISION", documentLookupError);
      const { count: activeChunkCount, error: chunkLookupError } = await client.from("document_chunks")
        .select("chunk_id", { head: true, count: "exact" }).eq("revision_id", existingRevision.revision_id).eq("active", true);
      if (chunkLookupError) fail("DATABASE_FAILED_FIND_ACTIVE_CHUNKS", chunkLookupError);
      return {
        documentId: input.documentId,
        revisionId: existingRevision.revision_id,
        revisionNumber: existingRevision.revision_number,
        unchanged: document?.active_revision_id === existingRevision.revision_id && (activeChunkCount ?? 0) > 0,
      };
    }

    const documentDate = input.publishedAt?.slice(0, 10) ?? input.retrievedAt.slice(0, 10);
    const { error: documentError } = await client.from("source_documents").upsert({
      document_id: input.documentId, source_id: input.sourceId, document_date: documentDate,
      publication_date: input.publishedAt?.slice(0, 10) ?? null, source_url: input.sourceUrl,
      canonical_url: input.canonicalUrl, sha256: input.contentHash, download_status: "DOWNLOADED",
      parse_status: "PARSED", fetch_status: "FETCHED", title: input.title, language: input.language,
      content_type: input.contentType, retrieved_at: input.retrievedAt, ingested_at: input.retrievedAt,
      storage_bucket: input.storageBucket ?? null, storage_path: input.storageObjectPath ?? null,
      raw_byte_size: input.rawByteSize ?? null, page_count: input.pageCount ?? null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "document_id" });
    if (documentError) fail("DATABASE_FAILED_UPSERT_DOCUMENT", documentError);

    const { data: last, error: lastError } = await client.from("source_document_revisions")
      .select("revision_number").eq("document_id", input.documentId).order("revision_number", { ascending: false }).limit(1).maybeSingle();
    if (lastError) fail("DATABASE_FAILED_FIND_REVISION_NUMBER", lastError);
    const revisionNumber = (last?.revision_number ?? 0) + 1;
    const revisionId = `${input.documentId}_r_${input.contentHash.slice(0, 16)}`;
    const { error: revisionError } = await client.from("source_document_revisions").upsert({
      revision_id: revisionId, document_id: input.documentId, revision_number: revisionNumber,
      content_hash: input.contentHash, extracted_text: input.extractedText, content_type: input.contentType,
      title: input.title, language: input.language, published_at: input.publishedAt ?? null,
      retrieved_at: input.retrievedAt,
      raw_storage_bucket: input.storageBucket ?? null, raw_storage_path: input.storageObjectPath ?? null,
      raw_byte_size: input.rawByteSize ?? null, page_count: input.pageCount ?? null,
      tables_extracted: input.tablesExtracted ?? 0, extraction_metadata: input.extractionMetadata ?? {},
    }, { onConflict: "revision_id" });
    if (revisionError) fail("DATABASE_FAILED_UPSERT_REVISION", revisionError);
    return { documentId: input.documentId, revisionId, revisionNumber, unchanged: false };
  }

  public async activateRevision(documentId: string, revisionId: string): Promise<void> {
    const client = getSupabaseServerClient();
    const { error: staleError } = await client.from("document_chunks")
      .update({ active: false, updated_at: new Date().toISOString() }).eq("document_id", documentId).neq("revision_id", revisionId);
    if (staleError) fail("DATABASE_FAILED_DEACTIVATE_OLD_REVISION", staleError);
    const { error: activeError } = await client.from("document_chunks")
      .update({ active: true, updated_at: new Date().toISOString() }).eq("revision_id", revisionId);
    if (activeError) fail("DATABASE_FAILED_ACTIVATE_CHUNKS", activeError);
    const { error } = await client.from("source_documents")
      .update({ active_revision_id: revisionId, updated_at: new Date().toISOString() }).eq("document_id", documentId);
    if (error) fail("DATABASE_FAILED_ACTIVATE_REVISION", error);
  }

  public async recordError(input: { runId: string; source: string; documentUrl: string; stage: string; errorCode: string; errorMessage: string; documentId?: string }): Promise<void> {
    const { error } = await getSupabaseServerClient().from("ingestion_errors").insert({
      run_id: input.runId, source: input.source, document_url: input.documentUrl,
      stage: input.stage, error_code: input.errorCode, error_message: input.errorMessage.slice(0, 1_000),
      document_id: input.documentId, safe_details: {},
    });
    if (error) fail("DATABASE_FAILED_RECORD_ERROR", error);
  }
}
