export type AgriLanguage = "si" | "ta" | "en";
export type AgriDocType = "guide" | "research" | "disaster_warning" | "textbook" | "video_transcript" | "product_guide";
export type ChunkQuality = "ok" | "low_ocr_confidence" | "garbled_text_layer";

/** Stored in agri_documents.metadata. The first ten keys are the contract match_documents filters on. */
export interface AgriChunkMetadata {
  source_name: string;
  source_url: string;
  doc_title: string;
  crop: string | null;
  /** Grade 10/11 general-chapter slug. Crop chapters use crop instead. */
  topic?: string | null;
  chapter?: number;
  chapter_title?: string;
  district: string | null;
  language: AgriLanguage;
  published_date: string | null;
  doc_type: AgriDocType;
  image_urls: string[];
  /** Where each stored image was copied from, in the same order as image_urls. */
  image_sources?: string[];
  /**
   * Pest and disease topics each picture shows, comma-separated, in the same order as image_urls;
   * "" for a picture of no particular problem. search_rag shows a picture only for a question about its topic.
   */
  image_topics?: string[];
  /** Fingerprint of the document's image set; a different one makes a refresh re-link the pictures. */
  image_version?: string;
  source_id?: string;
  section?: string;
  page?: number;
  chunk_index?: number;
  quality?: ChunkQuality;
  ocr_confidence?: number;
  video_url?: string;
  video_title?: string;
  video_duration_seconds?: number;
  thumbnail_url?: string;
  channel?: string;
  published_at?: string;
  transcript_method?: "gemini_video";
  /** Disaster warnings: one live row set per event type and place. */
  event_key?: string;
  event_type?: string;
  issued_at?: string;
  valid_until?: string;
  severity?: "low" | "moderate" | "high" | "critical" | null;
}

export interface Section {
  heading?: string;
  text: string;
  page?: number;
}

export interface ImageCandidate {
  /** Original location: an image URL, or the PDF URL with #page=N for figures cut from a PDF. */
  sourceUrl: string;
  /** Present for figures already extracted from a PDF; remote images are fetched on upload. */
  bytes?: Uint8Array;
  page?: number;
  sectionIndex?: number;
  alt?: string;
  /** The figure's caption, or failing that the text printed right beside it. */
  caption?: string;
}

export interface StoredImage {
  publicUrl: string;
  sourceUrl: string;
  page?: number;
  sectionIndex?: number;
  /** Pest and disease topics the picture shows; empty for a picture of no particular problem. */
  topics: string[];
}

/** A parsed document ready for chunking. */
export interface ParsedAgriDocument {
  url: string;
  title: string;
  language?: AgriLanguage;
  publishedDate?: string;
  sections: Section[];
  images: ImageCandidate[];
  quality: ChunkQuality;
  /** Per page quality and OCR confidence for PDFs. */
  pageQuality?: Record<number, { quality: ChunkQuality; ocrConfidence?: number }>;
  warnings: string[];
  extra?: Partial<AgriChunkMetadata>;
}

/** Already-short chunks that bypass the chunker (one warning event per row). */
export interface EventChunk {
  content: string;
  metadata: Partial<AgriChunkMetadata> & { event_key: string; event_type: string; issued_at: string };
}
