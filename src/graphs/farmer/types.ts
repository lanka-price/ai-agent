import { z } from "zod";
import type { StructuredResponse } from "../../schemas/response.js";
import type { Claim } from "../../schemas/claim.js";
import type { Intent } from "../../schemas/intent.js";

export const ToolStatusSchema = z.enum(["OK", "NO_DATA", "AMBIGUOUS", "UNAVAILABLE", "NEEDS_USER", "ERROR"]);
export type ToolStatus = z.infer<typeof ToolStatusSchema>;

export interface ToolEnvelope<T = unknown> {
  status: ToolStatus;
  data?: T;
  evidenceRefs?: string[];
  warnings?: string[];
  nextActions?: string[];
  meta: { tool: string; latencyMs: number; cacheHit?: boolean };
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type FarmerMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls: ToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export interface ToolExecutionRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  envelope: ToolEnvelope;
}

export interface FarmerBudgets {
  maxIterations: number;
  maxToolCalls: number;
  maxWebSearches: number;
  maxFetchedSources: number;
  maxEvidenceBlocks: number;
  maxRuntimeMs: number;
}

export const DEFAULT_BUDGETS: FarmerBudgets = {
  maxIterations: 6,
  maxToolCalls: 8,
  maxWebSearches: 2,
  maxFetchedSources: 3,
  maxEvidenceBlocks: 6,
  maxRuntimeMs: 45_000,
};

export interface ScreenContext {
  commodityName?: string;
  marketName?: string;
  /** Card date shown on screen — hint only; tools re-fetch verified rows. */
  observedDate?: string;
  unit?: string;
  screen?: "home" | "prices" | "detail" | "ask" | "season";
  candidateCommodityNames?: string[];
  candidateMarketNames?: string[];
}

/** What the automatic photo check saw in a photo the farmer sent. Observations, never a diagnosis. */
export interface PhotoObservation {
  findings: { category: string; name: string; confidence: number; visible_evidence: string[] }[];
  imageQualityNote: string;
  /** The crop the farmer named for the photo, when the app or the farmer gave one. */
  crop?: string;
}

export interface FarmerInput {
  message: string;
  language?: "en" | "si" | "ta";
  runId?: string;
  sessionId?: string;
  screen?: ScreenContext;
  understanding?: import("./understanding.js").FarmerUnderstanding;
  photo?: PhotoObservation;
}

/** The photo check as one record of the run, so its findings count as something the farmer reported seeing. */
export function photoRecord(photo: PhotoObservation): ToolExecutionRecord {
  return {
    id: "photo:analysis",
    name: "analyze_photo",
    args: {},
    envelope: {
      status: "OK",
      data: {
        source: "Photo check (not a diagnosis)",
        imageQualityNote: photo.imageQualityNote,
        findings: photo.findings.map((finding) => ({ name: finding.name, category: finding.category, confidence: finding.confidence, visible_evidence: finding.visible_evidence })),
      },
      evidenceRefs: ["photo:analysis"],
      meta: { tool: "analyze_photo", latencyMs: 0, cacheHit: true },
    },
  };
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
}

export interface ContextTurn {
  operation: string;
  inputTokens?: number;
  outputTokens?: number;
  systemTokens: number;
  toolSchemaTokens: number;
  historyTokens: number;
  toolResultTokens: number;
  estimated: boolean;
}

export interface FarmerOutput {
  requestId: string;
  sessionId?: string;
  intent: Intent;
  language: "en" | "si" | "ta";
  response: StructuredResponse;
  claims: Claim[];
  evidenceCount: number;
  sourceCount: number;
  toolTrace: string[];
  /** How many tool results the model could see at each decision. Proves later calls follow earlier results. */
  decideToolCounts: number[];
  /** Operational graph trace only; contains node names and the terminal reason, never hidden reasoning. */
  execution: {
    nodes: string[];
    edges: string[];
    stopReason: string;
  };
  usage: TokenUsage;
  /** Per model call. Token parts are character estimates. Provider totals are exact when the API sends them. */
  turns?: ContextTurn[];
  /** Same-record paraphrase checks. Kept separate from the agent loop totals. */
  semantic?: {
    inputTokens: number;
    outputTokens: number;
    calls: number;
    cacheHits: number;
  };
}

export interface ModelDecision {
  text: string;
  toolCalls: ToolCall[];
  inputTokens?: number;
  outputTokens?: number;
}

export interface ToolCallingChat {
  decide(input: { messages: FarmerMessage[]; tools: FarmerToolSpec[]; requestId?: string }): Promise<ModelDecision>;
}

export interface FarmerToolSpec {
  name: string;
  group: CapabilityGroup;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
}

export const CAPABILITY_GROUPS = ["MARKET", "WEATHER", "CROP", "RESEARCH", "DOCUMENT", "IMAGE", "LEARNING"] as const;
export type CapabilityGroup = (typeof CAPABILITY_GROUPS)[number];

export interface ToolContext {
  priceObservation?: import("./price-answer.js").PriceFacts;
  prior: ToolExecutionRecord[];
  language: "en" | "si" | "ta";
  budgets: FarmerBudgets;
  webSearches: number;
  fetches: number;
  need?: import("./relevance.js").RetrievalNeed;
  judgeEvidence?: (items: import("./relevance.js").EvidenceExcerpt[], need: import("./relevance.js").RetrievalNeed) => Promise<import("./relevance.js").JudgedRelevance[] | undefined>;
}

export interface FarmerTools {
  call(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolEnvelope>;
}

export interface FarmerDeps {
  chat: ToolCallingChat;
  tools: FarmerTools;
  /** Model-driven. Restricts which tool groups are visible. It does not choose the answer. */
  selectCapabilities?: (message: string) => Promise<CapabilityGroup[]>;
  judgeEvidence?: ToolContext["judgeEvidence"];
  /** Finds a district situation report when a landslide or flood warning question has no active warning. */
  situationFallback?: (message: string, district: string | undefined) => Promise<import("./warning-fallback.js").SituationFallback | undefined>;
  budgets?: FarmerBudgets;
  now?: () => number;
}
