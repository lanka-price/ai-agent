import { z } from "zod";
import { EvidenceSchema, SourceDocumentSchema } from "./evidence.js";
import { ClaimSchema } from "./claim.js";

export const ResearchObjectiveSchema = z.enum([
  "historical_analysis",
  "current_market_explanation",
  "current_news",
  "policy_change",
  "crop_problem",
  "disease_outbreak",
  "weather_impact",
  "import_export",
  "market_supply",
  "agriculture_education",
  "source_verification",
]);
export type ResearchObjective = z.infer<typeof ResearchObjectiveSchema>;

export const MissingEvidencePrioritySchema = z.enum(["critical", "important", "optional"]);
export type MissingEvidencePriority = z.infer<typeof MissingEvidencePrioritySchema>;

export const MissingEvidenceStatusSchema = z.enum(["missing", "partially_found", "resolved"]);
export type MissingEvidenceStatus = z.infer<typeof MissingEvidenceStatusSchema>;

export const MissingEvidenceSchema = z.object({
  id: z.string(),
  description: z.string(),
  concept: z.string(),
  priority: MissingEvidencePrioritySchema,
  status: MissingEvidenceStatusSchema,
  evidenceIds: z.array(z.string()).default([]),
});
export type MissingEvidence = z.infer<typeof MissingEvidenceSchema>;

export const SearchStrategyModeSchema = z.enum([
  "official_first",
  "news_first",
  "academic_first",
  "source_specific",
  "broad_web",
]);
export type SearchStrategyMode = z.infer<typeof SearchStrategyModeSchema>;

export const SearchStrategySchema = z.object({
  mode: SearchStrategyModeSchema,
  goals: z.array(z.string()),
  preferredDomains: z.array(z.string()),
  requiredSourceTypes: z.array(z.string()),
  dateWindow: z
    .object({
      from: z.string().optional(),
      to: z.string().optional(),
    })
    .optional(),
  stopConditions: z.array(z.string()),
});
export type SearchStrategy = z.infer<typeof SearchStrategySchema>;

export const ResearchQuerySchema = z.object({
  queryText: z.string(),
  language: z.enum(["en", "si", "ta"]),
  targetConcept: z.string(),
  iteration: z.number().int().min(1),
  expectedEvidenceType: z.string(),
  executed: z.boolean().default(false),
  resultCount: z.number().default(0),
});
export type ResearchQuery = z.infer<typeof ResearchQuerySchema>;

export const ResearchBudgetsSchema = z.object({
  maxIterations: z.number().int().default(3),
  maxQueries: z.number().int().default(8),
  maxSources: z.number().int().default(10),
  maxFollowLinks: z.number().int().default(4),
  maxFetchedBytes: z.number().int().default(2 * 1024 * 1024), // 2MB
  maxTokens: z.number().int().optional(),
});
export type ResearchBudgets = z.infer<typeof ResearchBudgetsSchema>;

export const ResearchCompletionSchema = z.object({
  evidenceCoverage: z.number().min(0).max(1).default(0),
  sourceDiversity: z.number().min(0).max(1).default(0),
  claimCoverage: z.number().min(0).max(1).default(0),
  unresolvedQuestions: z.array(z.string()).default([]),
  stopReason: z.string().optional(),
});
export type ResearchCompletion = z.infer<typeof ResearchCompletionSchema>;

export const ResearchTraceItemSchema = z.object({
  iteration: z.number(),
  action: z.string(),
  description: z.string(),
  details: z.record(z.any()).optional(),
  timestamp: z.date().default(() => new Date()),
});
export type ResearchTraceItem = z.infer<typeof ResearchTraceItemSchema>;

export const ResearchSourceCardSchema = z.object({
  id: z.string(),
  organization: z.string(),
  title: z.string(),
  publishedDate: z.string().optional(),
  sourceType: z.string(),
  whyRelevant: z.string(),
  url: z.string(),
  authorityScore: z.number(),
  pageNumbers: z.array(z.number().int().positive()).optional(),
  storageObjectPath: z.string().optional(),
});
export type ResearchSourceCard = z.infer<typeof ResearchSourceCardSchema>;

export const ResearchStateSchema = z.object({
  researchId: z.string(),
  question: z.string(),
  language: z.enum(["si", "ta", "en"]),
  objective: ResearchObjectiveSchema,
  knownFacts: z.array(EvidenceSchema).default([]),
  missingEvidence: z.array(MissingEvidenceSchema).default([]),
  searchStrategy: SearchStrategySchema.optional(),
  queries: z.array(ResearchQuerySchema).default([]),
  discoveredSources: z.array(z.any()).default([]),
  fetchedSources: z.array(SourceDocumentSchema).default([]),
  evidence: z.array(EvidenceSchema).default([]),
  claims: z.array(ClaimSchema).default([]),
  iteration: z.number().int().default(1),
  budgets: ResearchBudgetsSchema,
  completion: ResearchCompletionSchema,
  trace: z.array(ResearchTraceItemSchema).default([]),
  sourceCards: z.array(ResearchSourceCardSchema).default([]),
});
export type ResearchState = z.infer<typeof ResearchStateSchema>;
