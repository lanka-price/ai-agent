import { createHash } from "node:crypto";
import { chunkSections, type Chunk } from "./chunker.js";
import type { Embedder } from "./embedder.js";
import { usableImage } from "./images.js";
import type { AgriChunkMetadata, EventChunk, ImageCandidate, ParsedAgriDocument, StoredImage } from "./types.js";
import { agriContentHash, type NewAgriRow, type SupabaseAgriRepository } from "../repositories/supabase_agri_repository.js";

export type DocumentDefaults = Omit<AgriChunkMetadata, "image_urls" | "language" | "doc_title" | "source_url" | "published_date"> & {
  language?: AgriChunkMetadata["language"];
  published_date?: string | null;
};

export interface WriteStats {
  chunks: number;
  inserted: number;
  unchanged: number;
  deleted: number;
  images: number;
  skipped?: string;
}

export interface WriterOptions {
  dryRun?: boolean;
  images?: boolean;
  maxImagesPerDocument?: number;
  /** Fetches a remote image; the crawler supplies this so robots rules and delays apply. */
  fetchImage?: (url: string) => Promise<Uint8Array>;
  log?: (message: string) => void;
}

const MAX_IMAGES_PER_CHUNK = 3;
const EXPIRED_WARNING_GRACE_MS = 2 * 24 * 3600_000;

export function docSlug(url: string): string {
  const parsed = new URL(url);
  const last = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() ?? parsed.hostname).replace(/\.[a-z0-9]{2,5}$/i, "");
  const ascii = `${last}${parsed.search ? `-${parsed.search}` : ""}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  const hash = createHash("sha1").update(url).digest("hex").slice(0, 6);
  return ascii ? `${ascii}-${hash}` : hash;
}

/** Image of a chunk: same page for PDFs, same or neighbouring section for web pages. */
function imagesForChunk(chunk: Chunk, images: StoredImage[]): StoredImage[] {
  const onPage = images.filter((image) => image.page !== undefined && chunk.pages.includes(image.page));
  const inSection = images.filter((image) => image.sectionIndex !== undefined && chunk.sectionIndexes.includes(image.sectionIndex));
  return [...new Set([...onPage, ...inSection])].slice(0, MAX_IMAGES_PER_CHUNK);
}

export class SupabaseAgriWriter {
  constructor(
    private readonly repository: SupabaseAgriRepository,
    private readonly embedder: Embedder,
    private readonly options: WriterOptions = {},
  ) {}

  private log(message: string): void {
    this.options.log?.(message);
  }

  private async storeImages(sourceKey: string, url: string, candidates: ImageCandidate[]): Promise<StoredImage[]> {
    if (this.options.images === false || this.options.dryRun || !candidates.length) return [];
    const stored: StoredImage[] = [];
    const slug = docSlug(url);
    for (const candidate of candidates) {
      if (stored.length >= (this.options.maxImagesPerDocument ?? 12)) break;
      try {
        const bytes = candidate.bytes ?? (this.options.fetchImage ? await this.options.fetchImage(candidate.sourceUrl) : undefined);
        if (!bytes) continue;
        const info = usableImage(bytes, candidate.sourceUrl);
        if (!info) continue;
        const path = `${sourceKey}/${slug}/${stored.length + 1}.${info.ext}`;
        const publicUrl = await this.repository.uploadImage(path, bytes, info.contentType);
        stored.push({ publicUrl, sourceUrl: candidate.sourceUrl, page: candidate.page, sectionIndex: candidate.sectionIndex });
      } catch (error) {
        this.log(`image skipped ${candidate.sourceUrl}: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
      }
    }
    return stored;
  }

  /**
   * Replaces one document's chunks. Unchanged chunks keep their rows and embeddings,
   * new ones are embedded and inserted, and chunks that vanished from the source are deleted.
   */
  public async writeDocument(sourceKey: string, doc: ParsedAgriDocument, defaults: DocumentDefaults): Promise<WriteStats> {
    const chunks = chunkSections(doc.sections);
    if (!chunks.length) return { chunks: 0, inserted: 0, unchanged: 0, deleted: 0, images: 0, skipped: "NO_TEXT" };
    const existing = this.options.dryRun ? [] : await this.repository.rowsForSource(doc.url);
    const existingHashes = new Set(existing.map((row) => row.contentHash));
    const wanted = new Set(chunks.map((chunk) => agriContentHash(chunk.content)));
    const fresh = chunks.filter((chunk) => !existingHashes.has(agriContentHash(chunk.content)));
    const stale = existing.filter((row) => !wanted.has(row.contentHash)).map((row) => row.id);
    if (!fresh.length) {
      const deleted = stale.length ? await this.repository.deleteIds(stale) : 0;
      return { chunks: chunks.length, inserted: 0, unchanged: chunks.length, deleted, images: 0 };
    }

    const images = await this.storeImages(sourceKey, doc.url, doc.images);
    const language = doc.language ?? defaults.language ?? "en";
    const rows: Array<Omit<NewAgriRow, "embedding">> = fresh.map((chunk) => {
      const chunkImages = imagesForChunk(chunk, images);
      const page = chunk.pages[0];
      const pageQuality = page !== undefined ? doc.pageQuality?.[page] : undefined;
      const metadata: AgriChunkMetadata = {
        ...defaults,
        ...doc.extra,
        source_url: doc.url,
        doc_title: doc.title,
        language,
        published_date: doc.publishedDate ?? defaults.published_date ?? null,
        image_urls: chunkImages.map((image) => image.publicUrl),
        image_sources: chunkImages.map((image) => image.sourceUrl),
        section: chunk.heading,
        page,
        chunk_index: chunk.index,
        quality: pageQuality?.quality ?? doc.quality,
        ...(pageQuality?.ocrConfidence !== undefined ? { ocr_confidence: pageQuality.ocrConfidence } : {}),
      };
      if (!metadata.image_sources?.length) delete metadata.image_sources;
      if (metadata.section === undefined) delete metadata.section;
      if (metadata.page === undefined) delete metadata.page;
      return { content: chunk.content, metadata };
    });
    if (this.options.dryRun) {
      this.log(`dry run ${doc.url}: ${rows.length} chunks`);
      return { chunks: chunks.length, inserted: rows.length, unchanged: chunks.length - fresh.length, deleted: stale.length, images: images.length };
    }
    const embeddings = await this.embedder.embedDocuments(rows.map((row) => `${doc.title}\n${row.content}`));
    const inserted = await this.repository.insertRows(rows.map((row, index) => ({ ...row, embedding: embeddings[index] })));
    const deleted = stale.length ? await this.repository.deleteIds(stale) : 0;
    return { chunks: chunks.length, inserted, unchanged: chunks.length - fresh.length, deleted, images: images.length };
  }

  /**
   * One live row per event: a newer bulletin for the same event type and place replaces the old row,
   * an older or identical one is ignored, and warnings past their validity are removed.
   */
  public async writeEvents(events: EventChunk[], defaults: Omit<DocumentDefaults, "doc_type"> & { doc_title: string; source_url: string }): Promise<WriteStats> {
    const stats: WriteStats = { chunks: events.length, inserted: 0, unchanged: 0, deleted: 0, images: 0 };
    const latest = new Map<string, EventChunk>();
    for (const event of events) {
      const current = latest.get(event.metadata.event_key);
      if (!current || current.metadata.issued_at < event.metadata.issued_at) latest.set(event.metadata.event_key, event);
    }
    const toInsert: Array<{ event: EventChunk; replace: number[] }> = [];
    for (const event of latest.values()) {
      const existing = this.options.dryRun ? [] : await this.repository.rowsForEvent(event.metadata.event_key);
      const newer = existing.some((row) => (row.metadata.issued_at ?? "") > event.metadata.issued_at);
      const same = existing.some((row) => row.contentHash === agriContentHash(event.content));
      if (newer || same) {
        stats.unchanged += 1;
        continue;
      }
      toInsert.push({ event, replace: existing.map((row) => row.id) });
    }
    if (toInsert.length && !this.options.dryRun) {
      const embeddings = await this.embedder.embedDocuments(toInsert.map(({ event }) => event.content));
      const rows: NewAgriRow[] = toInsert.map(({ event }, index) => ({
        content: event.content,
        embedding: embeddings[index],
        metadata: {
          ...defaults,
          crop: defaults.crop ?? null,
          district: defaults.district ?? null,
          language: defaults.language ?? "en",
          published_date: event.metadata.issued_at.slice(0, 10),
          image_urls: [],
          ...event.metadata,
          doc_type: "disaster_warning",
        } as AgriChunkMetadata,
      }));
      stats.inserted = await this.repository.insertRows(rows);
      stats.deleted = await this.repository.deleteIds(toInsert.flatMap(({ replace }) => replace));
    } else {
      stats.inserted = this.options.dryRun ? toInsert.length : 0;
    }
    if (!this.options.dryRun) {
      const expired = await this.repository.expiredWarningIds(new Date(Date.now() - EXPIRED_WARNING_GRACE_MS).toISOString());
      if (expired.length) stats.deleted += await this.repository.deleteIds(expired);
    }
    return stats;
  }
}
