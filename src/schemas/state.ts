import { z } from "zod";
import { LanguageSchema, TimeRangeSchema, AgentErrorSchema } from "./common.js";
import { IntentSchema } from "./intent.js";
import { CropInvestigationStateSchema } from "./hypothesis.js";
import { EvidenceSchema, SourceDocumentSchema } from "./evidence.js";
import { ClaimSchema } from "./claim.js";
import { StructuredResponseSchema } from "./response.js";
import {
  UserContextSchema,
  IntentAnalysisSchema,
  TaskDagSchema,
  ReplanDecisionSchema,
  ExecutionBudgetsSchema,
} from "./planning.js";

export const TaskPlanSchema = z.object({
  objective: z.string(),
  tasks: z.array(z.string()),
  needsDatabase: z.boolean().default(false),
  needsAnalytics: z.boolean().default(false),
  needsResearch: z.boolean().default(false),
  needsWeather: z.boolean().default(false),
  needsCropInvestigation: z.boolean().default(false),
});

export type TaskPlan = z.infer<typeof TaskPlanSchema>;

export const ToolResultSchema = z.object({
  toolName: z.string(),
  input: z.record(z.any()),
  output: z.any(),
  timestamp: z.coerce.date().default(() => new Date()),
  success: z.boolean().default(true),
  error: z.string().optional(),
});

export type ToolResult = z.infer<typeof ToolResultSchema>;

export const LankaPriceStateSchema = z.object({
  requestId: z.string(),
  sessionId: z.string().optional(),
  language: LanguageSchema.default("en"),
  userMessage: z.string(),
  imageEvidenceIds: z.array(z.string().max(200)).max(5).optional(),
  userContext: UserContextSchema.optional(),
  conversationSummary: z.string().optional(),
  intent: IntentSchema.optional(),
  intentAnalysis: IntentAnalysisSchema.optional(),
  entities: z
    .object({
      crops: z.array(z.string()).default([]),
      markets: z.array(z.string()).default([]),
      locations: z.array(z.string()).default([]),
      timeRange: TimeRangeSchema.optional(),
    })
    .default({ crops: [], markets: [], locations: [] }),
  plan: TaskPlanSchema.optional(),
  taskDag: TaskDagSchema.optional(),
  replansCount: z.number().default(0),
  replanDecisions: z.array(ReplanDecisionSchema).default([]),
  executionBudgets: ExecutionBudgetsSchema.optional(),
  cropInvestigation: CropInvestigationStateSchema.optional(),
  evidence: z.array(EvidenceSchema).default([]),
  claims: z.array(ClaimSchema).default([]),
  sources: z.array(SourceDocumentSchema).default([]),
  toolResults: z.array(ToolResultSchema).default([]),
  response: StructuredResponseSchema.optional(),
  errors: z.array(AgentErrorSchema).default([]),
});

export type LankaPriceState = z.infer<typeof LankaPriceStateSchema>;
