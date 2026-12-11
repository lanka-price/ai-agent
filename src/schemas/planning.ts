import { z } from "zod";
import { IntentSchema } from "./intent.js";
import { LanguageSchema } from "./common.js";

export const TaskTypeSchema = z.enum([
  "price_lookup",
  "price_trend",
  "price_comparison",
  "weather_lookup",
  "weather_crop_impact",
  "research_causes",
  "crop_investigation",
  "lesson_step",
  "synthesize",
  "search_historical_reports",
]);

export type TaskType = z.infer<typeof TaskTypeSchema>;

export const TaskStatusSchema = z.enum([
  "pending",
  "running",
  "complete",
  "failed",
  "skipped",
]);

export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const ToolDecisionReasonCodeSchema = z.enum([
  "best_capability_match",
  "database_first",
  "historical_required",
  "freshness_required",
  "research_required",
  "fallback",
]);

export type ToolDecisionReasonCode = z.infer<typeof ToolDecisionReasonCodeSchema>;

export const ToolDecisionSchema = z.object({
  taskId: z.string(),
  selectedTool: z.string(),
  alternatives: z.array(z.string()).default([]),
  score: z.number(),
  reasonCode: ToolDecisionReasonCodeSchema,
  requiredInputsAvailable: z.boolean().default(true),
  resultContractSatisfied: z.boolean().default(true),
  fallbackUsed: z.boolean().default(false),
});

export type ToolDecision = z.infer<typeof ToolDecisionSchema>;

export const TaskOutputContractSchema = z.object({
  requiredFields: z.array(z.string()).default([]),
  evidenceRequirements: z.array(z.string()).default([]),
  freshnessRequirement: z.string().optional(),
});

export type TaskOutputContract = z.infer<typeof TaskOutputContractSchema>;

export const PlannedTaskSchema = z.object({
  id: z.string(),
  type: TaskTypeSchema,
  goal: z.string(),
  dependsOn: z.array(z.string()).default([]),
  graph: z.enum(["market", "research", "crop", "lesson", "direct_tool"]),
  requiredTools: z.array(z.string()).default([]),
  status: TaskStatusSchema.default("pending"),
  priority: z.number().default(1),
  output: z.any().optional(),
  error: z.string().optional(),
  contract: TaskOutputContractSchema.optional(),
  toolDecision: ToolDecisionSchema.optional(),
});

export type PlannedTask = z.infer<typeof PlannedTaskSchema>;

export const TaskDagSchema = z.object({
  tasks: z.array(PlannedTaskSchema).default([]),
  parallelGroups: z.array(z.array(z.string())).default([]),
});

export type TaskDag = z.infer<typeof TaskDagSchema>;

export const UserContextSchema = z.object({
  preferredLanguage: LanguageSchema.optional(),
  location: z
    .object({
      district: z.string().optional(),
      city: z.string().optional(),
    })
    .optional(),
  crops: z.array(z.string()).default([]),
  selectedMarket: z.string().optional(),
  selectedProduct: z.string().optional(),
  chartPeriod: z.string().optional(),
  activePageContext: z
    .object({
      type: z.enum(["product", "market", "weather", "crop"]),
      id: z.string().optional(),
    })
    .optional(),
});

export type UserContext = z.infer<typeof UserContextSchema>;

export const UserAskTypeSchema = z.enum([
  "fact_lookup",
  "comparison",
  "trend",
  "explanation",
  "forecast",
  "impact",
  "diagnosis",
  "research",
  "learning",
  "source_request",
  "recommendation",
]);

export type UserAskType = z.infer<typeof UserAskTypeSchema>;

export const UserAskSchema = z.object({
  id: z.string(),
  type: UserAskTypeSchema,
  subject: z.string(),
  entities: z.object({
    crops: z.array(z.string()).default([]),
    markets: z.array(z.string()).default([]),
    locations: z.array(z.string()).default([]),
    timeRange: z.any().optional(),
  }).default({ crops: [], markets: [], locations: [] }),
  temporalContext: z.any().optional(),
  dependencyHints: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1).default(0.9),
  sourceSpan: z.string().optional(),
});

export type UserAsk = z.infer<typeof UserAskSchema>;

export const CoverageCheckSchema = z.object({
  coveredAskIds: z.array(z.string()).default([]),
  uncoveredAskIds: z.array(z.string()).default([]),
  redundantTaskIds: z.array(z.string()).default([]),
  coverageRatio: z.number().min(0).max(1).default(1.0),
  action: z.enum(["accept", "repair_plan"]).default("accept"),
  repairedTasks: z.array(PlannedTaskSchema).optional(),
});

export type CoverageCheck = z.infer<typeof CoverageCheckSchema>;

export const ToolCapabilitySchema = z.object({
  name: z.string(),
  domain: z.enum(["price", "market", "historical", "weather", "search", "rag", "crop", "source"]),
  capabilities: z.array(z.string()),
  bestFor: z.array(z.string()),
  notFor: z.array(z.string()),
  requiredInputs: z.array(z.string()),
  optionalInputs: z.array(z.string()).default([]),
  outputs: z.array(z.string()),
  evidenceTypes: z.array(z.string()),
  freshness: z.enum(["live", "current", "historical", "static"]),
  costClass: z.enum(["very_low", "low", "medium", "high"]),
  latencyClass: z.enum(["very_fast", "fast", "medium", "slow"]),
  dataAuthority: z.enum(["database_truth", "official_source", "derived", "external"]),
  prerequisites: z.array(z.string()).optional(),
  conflictsWith: z.array(z.string()).optional(),
});

export type ToolCapability = z.infer<typeof ToolCapabilitySchema>;

export const IntentAnalysisSchema = z.object({
  primaryIntent: IntentSchema,
  secondaryIntents: z.array(IntentSchema).default([]),
  asks: z.array(UserAskSchema).default([]),
  confidence: z
    .union([
      z.number().min(0).max(1),
      z.object({
        primary: z.number().min(0).max(1).default(0.95),
        secondaryCoverage: z.number().min(0).max(1).default(0.9),
        entityResolution: z.number().min(0).max(1).default(0.9),
      }),
    ])
    .default(0.95),
  ambiguity: z.array(z.string()).default([]),
  entities: z.object({
    crops: z.array(z.string()).default([]),
    markets: z.array(z.string()).default([]),
    locations: z.array(z.string()).default([]),
    timeRange: z
      .object({
        start: z.string().optional(),
        end: z.string().optional(),
        granularity: z.enum(["day", "week", "month", "year"]).default("day"),
        relativeLabel: z.string().optional(),
      })
      .optional(),
  }),
  tasks: z.array(PlannedTaskSchema).default([]),
  requiresComplexPlanner: z.boolean().default(false),
  reasoning: z.string().optional(),
});

export type IntentAnalysis = z.infer<typeof IntentAnalysisSchema>;

export const ReplanReasonCodeSchema = z.enum([
  "missing_data",
  "unexpected_result",
  "task_resolved",
  "redundant_task",
  "conflicting_evidence",
  "insufficient_evidence",
  "tool_failure",
  "MISSING_DATA",
  "CONTRADICTORY_EVIDENCE",
  "TASK_RESOLVED",
  "TOOL_FAILURE",
]);

export type ReplanReasonCode = z.infer<typeof ReplanReasonCodeSchema>;

export const ReplanActionSchema = z.enum([
  "continue",
  "replan",
  "skip_tasks",
  "escalate_research",
  "finish",
  "accept",
]);

export type ReplanAction = z.infer<typeof ReplanActionSchema>;

export const ReplanDecisionSchema = z.object({
  action: ReplanActionSchema,
  addTasks: z.array(PlannedTaskSchema).optional(),
  removeTasks: z.array(z.string()).optional(),
  reasonCode: ReplanReasonCodeSchema,
  reason: z.string().optional(),
  explanation: z.string().optional(),
  hypothesisRevision: z
    .object({
      action: z.enum(["weaken", "reject", "strengthen", "replace"]).optional(),
      newHypothesis: z.string().optional(),
      divergence: z.string().optional(),
    })
    .optional(),
});

export type ReplanDecision = z.infer<typeof ReplanDecisionSchema>;

export const ExecutionBudgetsSchema = z.object({
  maxTasks: z.number().default(8),
  maxReplans: z.number().default(2),
  maxStrongModelCalls: z.number().default(2),
  maxToolCalls: z.number().default(10),
  maxResearchEscalations: z.number().default(1),
});

export type ExecutionBudgets = z.infer<typeof ExecutionBudgetsSchema>;

export const HypothesisRevisionSchema = z.object({
  id: z.string(),
  text: z.string(),
  status: z.enum(["proposed", "supported", "weakened", "rejected", "conflicting"]),
  reasons: z.array(z.string()).default([]),
});

export type HypothesisRevision = z.infer<typeof HypothesisRevisionSchema>;

export const ErrorTaxonomySchema = z.enum([
  "NO_DATA",
  "STALE_DATA",
  "TOOL_TIMEOUT",
  "TOOL_FAILURE",
  "MODEL_FAILURE",
  "SCHEMA_FAILURE",
  "AMBIGUOUS_ENTITY",
  "INSUFFICIENT_EVIDENCE",
  "CONFLICTING_EVIDENCE",
  "BUDGET_EXHAUSTED",
]);

export type ErrorTaxonomy = z.infer<typeof ErrorTaxonomySchema>;
