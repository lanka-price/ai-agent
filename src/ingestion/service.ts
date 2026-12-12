import { createHash } from "node:crypto";
import { EmbeddedChunk, KnowledgeLanguage } from "../application/ports/vector-store.js";
import { PersistentDocumentInput, SourceIdentity } from "../application/ports/ingestion-repository.js";
import { getEmbeddingProvider } from "../infrastructure/embeddings/provider.js";
import { SupabaseIngestionRepository } from "../infrastructure/database/supabase/ingestion-repository.js";
import { getVectorStore } from "../infrastructure/vector/index.js";
import { AuthorityRegistry, SearchDeduplicator } from "../search/discovery/provider.js";
import { assertSafeRemoteUrl, FetchEngine, FetchResult } from "../search/fetch/engine.js";
import { HtmlParserEngine, ParsedDocument } from "../search/html/index.js";
import { HtmlCleaner } from "../search/html/cleaner.js";
import { DocumentChunker, TextChunk } from "../search/indexing/chunker.js";
import { PdfExtractionResult, PdfExtractor } from "./pdf/extractor.js";
import { StoredSourceObject, SupabaseSourceStorage } from "../infrastructure/storage/source-storage.js";
import { config } from "../config/index.js";
import { classifySourceUrl, SourceTrustDecision } from "./source-policy.js";

export interface IngestionRequest {
  runId: string;
  eventId: string;
  url: string;
  authorityScore?: number;
  commodityIds?: number[];
  marketIds?: number[];
}

export interface ParsedIngestionDocument {
  parsed?: ParsedDocument;
  pdf?: PdfExtractionResult;
  title: string;
  publishedAt?: string;
  canonicalUrl: string;
  organization: string;
  sourceType: string;
  language: KnowledgeLanguage;
  contentHash: string;
  extractedText: string;
  retrievedAt: string;
  contentType: string;
  rawSource?: StoredSourceObject;
}

export function safeError(error: unknown): { code: string; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const code = raw.match(/\b(UNSAFE_URL|FETCH_TIMEOUT|FETCH_FAILED|UNSUPPORTED_CONTENT|SOURCE_SIZE_EXCEEDED|STORAGE_WRITE_FAILED|STORAGE_READ_FAILED|PDF_PARSE_FAILED|PARSE_FAILED|DATABASE_FAILED|EMBEDDING_FAILED|VECTOR_WRITE_FAILED|EMBEDDING_DIMENSION_MISMATCH|VECTOR_STORE_UNAVAILABLE)\b/)?.[1]
    ?? (raw.includes("URL") || raw.includes("network destinations") ? "UNSAFE_URL" : "DATABASE_FAILED");
  return { code, message: raw.replace(/(?:key|token|secret|password)=[^\s&]+/gi, "[REDACTED]").slice(0, 1_000) };
}

function detectLanguage(text: string, declared?: "si" | "ta" | "en"): KnowledgeLanguage {
  const sinhala = (text.match(/[\u0D80-\u0DFF]/gu) ?? []).length;
  const tamil = (text.match(/[\u0B80-\u0BFF]/gu) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  const present = [sinhala, tamil, latin].filter((count) => count > 20).length;
  if (present > 1) return "mixed";
  if (sinhala > tamil && sinhala > latin / 2) return "si";
  if (tamil > sinhala && tamil > latin / 2) return "ta";
  return declared ?? "en";
}

function stableId(prefix: string, value: string, maxLength = 64): string {
  return `${prefix}_${createHash("sha256").update(value).digest("hex").slice(0, maxLength - prefix.length - 1)}`;
}

export class PersistentIngestionService {
  private readonly repository = new SupabaseIngestionRepository();
  private readonly fetcher = new FetchEngine();
  private readonly parser = new HtmlParserEngine();
  private readonly chunker = new DocumentChunker();
  private readonly pdfExtractor = new PdfExtractor();
  private readonly storage = new SupabaseSourceStorage();

  public async begin(request: IngestionRequest): Promise<void> {
    const sourceLabel = new URL(request.url).hostname.slice(0, 32);
    await this.repository.beginRun({ runId: request.runId, eventId: request.eventId, source: sourceLabel, mode: "DOCUMENT", sourceId: undefined });
  }

  public async validateSource(request: IngestionRequest): Promise<{ url: string; sourceTrust: SourceTrustDecision }> {
    const url = await assertSafeRemoteUrl(request.url);
    const policy = classifySourceUrl(url.toString());
    if (policy.decision === "REJECTED") {
      throw new Error(`SOURCE_NOT_TRUSTED: ${policy.host || request.url} (${policy.reason})`);
    }
    return { url: url.toString(), sourceTrust: policy.decision };
  }

  public async fetch(request: IngestionRequest): Promise<FetchResult> {
    await this.repository.updateRun(request.runId, { status: "FETCHING", stage: "FETCHING" });
    const result = await this.fetcher.fetch(request.url, { timeoutMs: 6 * 60_000, maxRetries: 2, maxSizeInBytes: config.maxSourceBytes });
    if (!result.isExtractable || (!result.html && !result.body) || result.statusCode < 200 || result.statusCode >= 300) {
      const code = result.statusTag === "unsupported_content_type" ? "UNSUPPORTED_CONTENT" : result.error?.toLowerCase().includes("timeout") ? "FETCH_TIMEOUT" : "FETCH_FAILED";
      throw new Error(`${code}: ${result.statusTag}; HTTP ${result.statusCode}; ${result.error ?? "no detail"}`);
    }
    return result;
  }

  /** Stores immutable source bytes before parsing so failed extraction remains auditable. */
  public async storeRaw(request: IngestionRequest, fetched: FetchResult): Promise<StoredSourceObject | undefined> {
    const policy = classifySourceUrl(request.url);
    if (policy.decision === "REJECTED") throw new Error(`SOURCE_NOT_TRUSTED: ${policy.host || request.url} (${policy.reason})`);
    if (!fetched.contentType.includes("application/pdf")) return undefined;
    const authoritativeFetch = fetched.body ? fetched : await this.fetcher.fetch(request.url, {
      timeoutMs: 6 * 60_000, maxRetries: 2, maxSizeInBytes: config.maxSourceBytes, bypassCache: true,
    });
    if (!authoritativeFetch.body || !authoritativeFetch.contentType.includes("application/pdf") || authoritativeFetch.statusCode < 200 || authoritativeFetch.statusCode >= 300) {
      throw new Error(`FETCH_FAILED: PDF could not be retrieved for durable storage; HTTP ${authoritativeFetch.statusCode}`);
    }
    const pdfBytes = authoritativeFetch.body;
    const canonicalUrl = SearchDeduplicator.canonicalizeUrl(authoritativeFetch.finalUrl);
    const contentHash = createHash("sha256").update(pdfBytes).digest("hex");
    const documentId = stableId("doc", canonicalUrl);
    const revisionId = `${documentId}_r_${contentHash.slice(0, 16)}`;
    const host = new URL(canonicalUrl).hostname.toLowerCase().replace(/[^a-z0-9.-]+/g, "-");
    const year = new Date().getUTCFullYear();
    const path = `${host}/${year}/${documentId}/${revisionId}/original.pdf`;
    const stored = await this.storage.storePdf(path, pdfBytes);
    await this.repository.updateRun(request.runId, { status: "PARSING", stage: "STORE_RAW", documentId, contentHash, storageObjectPath: stored.path });
    return stored;
  }

  public async parse(request: IngestionRequest, fetched: FetchResult, rawSource?: StoredSourceObject): Promise<ParsedIngestionDocument> {
    await this.repository.updateRun(request.runId, { status: "PARSING", stage: "PARSING" });
    try {
      if (fetched.contentType.includes("application/pdf")) {
        const pdfBytes = fetched.body ?? (rawSource ? await this.storage.download(rawSource.path) : undefined);
        if (!pdfBytes) throw new Error("PDF_PARSE_FAILED: source bytes are missing");
        const canonicalUrl = SearchDeduplicator.canonicalizeUrl(fetched.finalUrl);
        const registry = AuthorityRegistry.getDomainInfo(new URL(canonicalUrl).hostname);
        const pdf = await this.pdfExtractor.extract(pdfBytes, decodeURIComponent(new URL(canonicalUrl).pathname.split("/").pop() || "Untitled PDF"));
        const extractedText = HtmlCleaner.sanitizePromptDirectives(pdf.pages.map((page) => `Page ${page.pageNumber}\n${page.text}`).join("\n\n")).trim();
        const contentHash = createHash("sha256").update(pdfBytes).digest("hex");
        await this.repository.updateRun(request.runId, { status: "PARSING", stage: "EXTRACT", pageCount: pdf.pageCount, tablesExtracted: pdf.tables.length, storageObjectPath: rawSource?.path });
        return {
          pdf, title: pdf.title, canonicalUrl,
          organization: registry?.name || new URL(canonicalUrl).hostname,
          sourceType: registry?.category || "unknown", language: detectLanguage(extractedText),
          contentHash, extractedText, retrievedAt: new Date().toISOString(),
          contentType: "application/pdf", rawSource,
        };
      }
      const parsed = this.parser.parse(fetched.html!, fetched.finalUrl);
      const extractedText = HtmlCleaner.sanitizePromptDirectives(parsed.mainContent).trim();
      if (extractedText.length < 100) throw new Error("extracted content is too short");
      const canonicalUrl = SearchDeduplicator.canonicalizeUrl(parsed.metadata.canonicalUrl || fetched.finalUrl);
      const registry = AuthorityRegistry.getDomainInfo(new URL(canonicalUrl).hostname);
      return {
        parsed: { ...parsed, mainContent: extractedText }, title: parsed.metadata.title,
        publishedAt: parsed.metadata.publishedAt?.toISOString(), canonicalUrl,
        organization: parsed.metadata.organization || registry?.name || new URL(canonicalUrl).hostname,
        sourceType: registry?.category || "unknown", language: detectLanguage(extractedText, parsed.metadata.language),
        contentHash: this.chunker.hashContent(extractedText), extractedText,
        retrievedAt: new Date().toISOString(), contentType: fetched.contentType.split(";")[0] || "text/html",
      };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("PDF_PARSE_FAILED")) throw error;
      throw new Error(`PARSE_FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  public sourceIdentity(document: ParsedIngestionDocument): SourceIdentity {
    const origin = new URL(document.canonicalUrl).origin;
    return {
      sourceId: stableId("src", document.organization.toLowerCase(), 32), sourceName: document.organization,
      organization: document.organization, baseUrl: origin, sourceType: document.sourceType,
    };
  }

  public documentInput(document: ParsedIngestionDocument, source: SourceIdentity): PersistentDocumentInput {
    const rawPublishedAt = document.publishedAt ?? document.parsed?.metadata.publishedAt as Date | string | undefined;
    const publishedAt = rawPublishedAt ? new Date(rawPublishedAt).toISOString() : undefined;
    return {
      documentId: stableId("doc", document.canonicalUrl), sourceId: source.sourceId,
      sourceUrl: document.canonicalUrl, canonicalUrl: document.canonicalUrl,
      contentHash: document.contentHash, title: document.title,
      language: document.language, contentType: document.contentType,
      publishedAt, retrievedAt: document.retrievedAt,
      extractedText: document.extractedText,
      storageBucket: document.rawSource?.bucket, storageObjectPath: document.rawSource?.path,
      rawByteSize: document.rawSource?.byteSize, pageCount: document.pdf?.pageCount,
      tablesExtracted: document.pdf?.tables.length,
      extractionMetadata: document.pdf ? { format: "pdf", author: document.pdf.author, subject: document.pdf.subject, parser: "pdfjs-dist", tableDetection: "position-gap-heuristic" } : { format: "html" },
    };
  }

  public chunks(document: ParsedIngestionDocument): TextChunk[] {
    if (document.pdf) return document.pdf.chunks;
    if (!document.parsed) return [];
    return this.chunker.chunkDocument(document.parsed, { language: document.language }, 600, 80);
  }

  public async embed(request: IngestionRequest, chunks: TextChunk[]): Promise<number[][]> {
    await this.repository.updateRun(request.runId, { status: "EMBEDDING", stage: "EMBEDDING", chunksCreated: chunks.length });
    try { return await getEmbeddingProvider().embedDocuments(chunks.map((chunk) => chunk.content)); }
    catch (error) { throw new Error(`EMBEDDING_FAILED: ${error instanceof Error ? error.message : String(error)}`); }
  }

  public embeddedChunks(input: PersistentDocumentInput, revisionId: string, source: SourceIdentity, chunks: TextChunk[], embeddings: number[][], request: IngestionRequest, sourceTrust: SourceTrustDecision = "REVIEW_REQUIRED"): EmbeddedChunk[] {
    const provider = getEmbeddingProvider();
    // A REVIEW_REQUIRED source (not on the trusted-domain allowlist) is never allowed to be
    // treated as fully authoritative, even if the caller supplied a high authorityScore.
    const requestedAuthority = request.authorityScore ?? AuthorityRegistry.getBaseAuthority(new URL(input.canonicalUrl).hostname);
    const authorityScore = sourceTrust === "TRUSTED" ? requestedAuthority : Math.min(requestedAuthority, 0.4);
    return chunks.map((chunk, index) => {
      const contentHash = this.chunker.hashContent(chunk.content);
      return {
        id: stableId("chk", `${revisionId}:${chunk.chunkIndex}:${contentHash}`), documentId: input.documentId,
        revisionId, chunkIndex: chunk.chunkIndex, text: chunk.content, tokenCount: chunk.tokenCountEstimate,
        contentHash, language: input.language, embedding: embeddings[index], embeddingModel: provider.modelId,
        embeddingVersion: "1", sourceOrganization: source.organization, sourceType: source.sourceType,
        commodityIds: request.commodityIds, marketIds: request.marketIds,
        publishedAt: input.publishedAt, retrievedAt: input.retrievedAt, title: input.title,
        url: input.canonicalUrl, sectionHeading: chunk.metadata.sectionHeading,
        pageNumber: chunk.metadata.pageNumber, tableTitle: chunk.metadata.tableTitle,
        tableHeaders: chunk.metadata.tableHeaders, tableRow: chunk.metadata.tableRow,
        storageBucket: input.storageBucket, storageObjectPath: input.storageObjectPath,
        metadata: { ...chunk.metadata, storageBucket: input.storageBucket, storageObjectPath: input.storageObjectPath,
          authorityScore, sourceTrust },
      };
    });
  }

  public get repo(): SupabaseIngestionRepository { return this.repository; }
  public get vectorStore() { return getVectorStore(); }
}
