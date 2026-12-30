import { z } from "zod";
import { LanguageSchema } from "./common.js";
import { ClaimSchema } from "./claim.js";
import { SourceDocumentSchema } from "./evidence.js";
import { HypothesisSchema } from "./hypothesis.js";
import { ObservationSchema } from "./observation.js";
import { ResearchReportSchema } from "./research.js";

export const UIActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  actionType: z.enum([
    "inspect",
    "upload_photo",
    "learn",
    "research_deeper",
    "show_sources",
    "expert_help",
    "ask_followup",
  ]),
  payload: z.record(z.any()).optional(),
});

export type UIAction = z.infer<typeof UIActionSchema>;

// Discriminated union response schemas
export const PriceResponseSchema = z.object({
  type: z.literal("price"),
  language: LanguageSchema,
  product: z.object({
    id: z.string(),
    name: z.string(),
  }),
  market: z.object({
    id: z.string(),
    name: z.string(),
  }),
  date: z.string(),
  modalPrice: z.number().nullable(),
  minPrice: z.number().nullable(),
  maxPrice: z.number().nullable(),
  unit: z.string(),
  freshnessStatus: z.string(),
  formattedSummary: z.string(),
  isAvailable: z.boolean(),
  sourceOrganization: z.string().optional(),
  sourceType: z.string().optional(),
  sourceDocumentId: z.string().optional(),
  dataQuality: z.string().optional(),
  actions: z.array(UIActionSchema).default([]),
});

export const HistoricalContextSchema = z.object({
  fiveYearSameMonthMean: z.number().optional(),
  fiveYearSameMonthMedian: z.number().optional(),
  percentileRank: z.number().optional(),
  isUnusual: z.boolean().optional(),
  dataCoverage: z.string().optional(),
  sources: z.array(z.string()).optional(),
});
export type HistoricalContext = z.infer<typeof HistoricalContextSchema>;

export const TrendResponseSchema = z.object({
  type: z.literal("trend"),
  language: LanguageSchema,
  product: z.object({ id: z.string(), name: z.string() }),
  market: z.object({ id: z.string(), name: z.string() }),
  period: z.string(),
  percentageChange: z.number(),
  direction: z.enum(["up", "down", "stable"]),
  volatility: z.number(),
  movingAverage7d: z.number().optional(),
  movingAverage30d: z.number().optional(),
  anomaliesDetected: z.array(z.object({ date: z.string(), price: z.number(), zScore: z.number() })).default([]),
  historicalContext: HistoricalContextSchema.optional(),
  explanation: z.string().optional(),
  actions: z.array(UIActionSchema).default([]),
});

export const ComparisonResponseSchema = z.object({
  type: z.literal("comparison"),
  language: LanguageSchema,
  product: z.object({ id: z.string(), name: z.string() }),
  date: z.string(),
  markets: z.array(
    z.object({
      marketId: z.string(),
      marketName: z.string(),
      modalPrice: z.number(),
      minPrice: z.number(),
      maxPrice: z.number(),
      unit: z.string(),
    })
  ),
  spreadPercentage: z.number(),
  highestMarket: z.string(),
  lowestMarket: z.string(),
  summary: z.string(),
  actions: z.array(UIActionSchema).default([]),
});

export const CropInvestigationResultResponseSchema = z.object({
  type: z.literal("crop_result"),
  language: LanguageSchema,
  sessionId: z.string(),
  crop: z.string(),
  caseUnderstandingScore: z.number().min(0).max(1),
  differentialResolution: z.enum(["confirmed", "partially_resolved", "unresolved"]).default("partially_resolved"),
  confirmedObservations: z.array(ObservationSchema),
  topHypotheses: z.array(HypothesisSchema),
  unresolvedCauses: z.array(z.string()).default([]),
  immediateActions: z.array(z.string()),
  preventionAdvice: z.array(z.string()),
  differentiatingAdvice: z.string().optional(),
  actions: z.array(UIActionSchema).default([]),
});

export const QuestionResponseSchema = z.object({
  type: z.literal("question"),
  language: LanguageSchema,
  sessionId: z.string(),
  questionId: z.string(),
  questionText: z.string(),
  turnIndex: z.number(),
  options: z.array(z.string()).optional(),
  purpose: z.string(),
  actions: z.array(UIActionSchema).default([]),
});

export const ResearchResponseSchema = z.object({
  type: z.literal("research"),
  language: LanguageSchema,
  topic: z.string(),
  plan: z.array(z.string().max(300)).max(8).default([]),
  summary: z.string(),
  keyFindings: z.array(z.string()),
  findings: z
    .array(
      z.object({
        claim: z.string(),
        support: z.string(),
        evidenceIds: z.array(z.string()).default([]),
        confidence: z.number().default(1.0),
      })
    )
    .optional(),
  verifiedClaims: z.array(ClaimSchema),
  historicalContext: HistoricalContextSchema.optional(),
  unresolvedQuestions: z.array(z.string()).default([]),
  sourceCards: z
    .array(
      z.object({
        id: z.string(),
        organization: z.string(),
        title: z.string(),
        publishedDate: z.string().optional(),
        sourceType: z.string(),
        whyRelevant: z.string(),
        url: z.string(),
        authorityScore: z.number().optional(),
        pageNumbers: z.array(z.number().int().positive()).optional(),
        storageObjectPath: z.string().optional(),
      })
    )
    .optional(),
  researchMeta: z
    .object({
      iterations: z.number(),
      sourcesReviewed: z.number(),
      stopReason: z.string().optional(),
    })
    .optional(),
  report: ResearchReportSchema.optional(),
  sources: z.array(SourceDocumentSchema),
  actions: z.array(UIActionSchema).default([]),
});

export const LessonResponseSchema = z.object({
  type: z.literal("lesson"),
  language: LanguageSchema,
  topic: z.string(),
  stepIndex: z.number(),
  totalSteps: z.number(),
  title: z.string(),
  content: z.string(),
  practicalCheck: z.string().optional(),
  suggestedQuestions: z.array(z.string()).default([]),
  actions: z.array(UIActionSchema).default([]),
});

export const AnswerResponseSchema = z.object({
  type: z.literal("answer"),
  language: LanguageSchema,
  content: z.string(),
  verifiedClaims: z.array(ClaimSchema).default([]),
  sources: z.array(SourceDocumentSchema).default([]),
  actions: z.array(UIActionSchema).default([]),
  evidence: z.array(z.object({
    id: z.string(),
    source: z.string().optional(),
    note: z.string(),
  })).optional(),
  limitations: z.array(z.string()).optional(),
  followUp: z.string().max(300).optional(),
  usedTools: z.array(z.string()).optional(),
  report: z.array(z.object({
    type: z.enum(["text", "metric", "table", "evidence", "image", "video", "warning"]),
    title: z.string().optional(),
    text: z.string().optional(),
    label: z.string().optional(),
    value: z.string().optional(),
    headers: z.array(z.string()).optional(),
    rows: z.array(z.array(z.string())).optional(),
    id: z.string().optional(),
    summary: z.string().optional(),
    source: z.string().optional(),
    url: z.string().optional(),
    caption: z.string().optional(),
    thumbnail_url: z.string().optional(),
    duration: z.number().optional(),
    page: z.union([z.string(), z.number()]).optional(),
  })).optional(),
  dataFreshness: z.string().optional(),
});

export const SourceListResponseSchema = z.object({
  type: z.literal("source_list"),
  language: LanguageSchema,
  sources: z.array(SourceDocumentSchema),
  totalSources: z.number(),
  actions: z.array(UIActionSchema).default([]),
});

export const ErrorResponseSchema = z.object({
  type: z.literal("error"),
  language: LanguageSchema,
  code: z.string(),
  message: z.string(),
  details: z.string().optional(),
  actions: z.array(UIActionSchema).default([]),
});

export const ClarificationOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
});

export type ClarificationOption = z.infer<typeof ClarificationOptionSchema>;

/**
 * A genuinely ambiguous user reference (e.g. "onion" matching both Big Onion and Red Onion) is a
 * normal product outcome, not a failure — the graph must be able to terminate here without
 * throwing. See docs/pilot-hardening.md, "Ambiguous Entity Fix". Never fabricate a guess at which
 * option the user meant; always ask.
 */
export const ClarificationResponseSchema = z.object({
  type: z.literal("clarification"),
  language: LanguageSchema,
  // "situation" is a guidance question from the Ask dialogue (disaster, crop problem, harvest).
  entityType: z.enum(["commodity", "market", "situation"]),
  query: z.string(),
  message: z.string(),
  options: z.array(ClarificationOptionSchema),
  actions: z.array(UIActionSchema).default([]),
});

export type ClarificationResponse = z.infer<typeof ClarificationResponseSchema>;

export const CompositeSectionSchema = z.object({
  id: z.string(),
  type: z.enum(["price", "trend", "comparison", "explanation", "weather", "crop", "research"]),
  title: z.string(),
  content: z.string(),
  data: z.any().optional(),
});

export type CompositeSection = z.infer<typeof CompositeSectionSchema>;

export const CompositeAnswerResponseSchema = z.object({
  type: z.literal("composite_answer"),
  language: LanguageSchema,
  summary: z.string(),
  sections: z.array(CompositeSectionSchema).default([]),
  sources: z.array(SourceDocumentSchema).default([]),
  unresolvedItems: z.array(z.string()).default([]),
  verifiedClaims: z.array(ClaimSchema).default([]),
  actions: z.array(UIActionSchema).default([]),
});

export type CompositeAnswerResponse = z.infer<typeof CompositeAnswerResponseSchema>;

export const StructuredResponseSchema = z.discriminatedUnion("type", [
  PriceResponseSchema,
  TrendResponseSchema,
  ComparisonResponseSchema,
  CropInvestigationResultResponseSchema,
  QuestionResponseSchema,
  ResearchResponseSchema,
  LessonResponseSchema,
  AnswerResponseSchema,
  SourceListResponseSchema,
  ErrorResponseSchema,
  CompositeAnswerResponseSchema,
  ClarificationResponseSchema,
]);

export type StructuredResponse = z.infer<typeof StructuredResponseSchema>;
