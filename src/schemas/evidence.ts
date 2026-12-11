import { z } from "zod";

export const EvidenceTypeSchema = z.enum([
  "price_db",
  "analytics",
  "weather",
  "web",
  "rag",
  "user_observation",
  "image",
]);

export type EvidenceType = z.infer<typeof EvidenceTypeSchema>;

export const EvidenceSchema = z.object({
  id: z.string(),
  type: EvidenceTypeSchema,
  claimText: z.string(),
  sourceId: z.string().optional(),
  sourceUrl: z.string().optional(),
  sourceTitle: z.string().optional(),
  relevance: z.number().min(0).max(1).default(1),
  authority: z.number().min(0).max(1).default(1),
  freshness: z.number().min(0).max(1).default(1),
  publishedAt: z.coerce.date().optional(),
  retrievedAt: z.coerce.date().default(() => new Date()),
  metadata: z.record(z.any()).optional(),
});

export type Evidence = z.infer<typeof EvidenceSchema>;

export const SourceDocumentSchema = z.object({
  id: z.string(),
  url: z.string(),
  canonicalUrl: z.string().optional(),
  title: z.string(),
  organization: z.string().optional(),
  publishedAt: z.coerce.date().optional(),
  retrievedAt: z.coerce.date().default(() => new Date()),
  language: z.enum(["si", "ta", "en"]).default("en"),
  rawHtmlHash: z.string().optional(),
  extractedText: z.string(),
  sourceType: z.enum(["government", "market_board", "university", "research_org", "news", "unknown"]).default("unknown"),
  authorityScore: z.number().min(0).max(1).default(0.5),
  freshnessStatus: z.enum(["fresh", "aging", "stale", "unknown"]).default("unknown"),
  pageNumbers: z.array(z.number().int().positive()).optional(),
  storageObjectPath: z.string().optional(),
});

export type SourceDocument = z.infer<typeof SourceDocumentSchema>;
