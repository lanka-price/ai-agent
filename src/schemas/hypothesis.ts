import { z } from "zod";
import { ObservationSchema } from "./observation.js";

export const HypothesisCategorySchema = z.enum([
  "pest",
  "fungal disease",
  "bacterial disease",
  "viral disease",
  "nutrient deficiency",
  "water stress",
  "soil problem",
  "chemical injury",
  "weather injury",
  "physiological issue",
  "unknown",
]);

export type HypothesisCategory = z.infer<typeof HypothesisCategorySchema>;

export const HypothesisStrengthSchema = z.enum([
  "strong",
  "moderate",
  "possible",
  "insufficient",
]);

export type HypothesisStrength = z.infer<typeof HypothesisStrengthSchema>;

export const HypothesisSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: HypothesisCategorySchema,
  scientificName: z.string().optional(),
  evidenceFor: z.array(z.string()).default([]),
  evidenceAgainst: z.array(z.string()).default([]),
  missingEvidence: z.array(z.string()).default([]),
  strength: HypothesisStrengthSchema,
  confidenceScore: z.number().min(0).max(1).optional(),
  label: z.string().optional(),
  supportingEvidenceIds: z.array(z.string()).default([]),
  contradictingEvidenceIds: z.array(z.string()).default([]),
  missingDiscriminators: z.array(z.string()).default([]),
  status: z.enum(["candidate", "supported", "weakened", "rejected"]).default("candidate"),
  confidenceBand: z.enum(["low", "medium", "high"]).default("low"),
  /**
   * Whether this hypothesis belongs in the user-facing working differential (see
   * applyDifferentialQualityStage in application/services/crop/reasoning.ts and
   * docs/pilot-hardening.md, "DeepSeek Differential Quality"). All hypotheses the model generates
   * are always kept in `CropInvestigationState.hypotheses` for audit/debugging — this flag only
   * controls what a `finalize` response actually shows the user, so a broader differential can be
   * reasoned over internally (question selection, case-understanding scoring) while the person
   * only sees a focused, deduplicated, category-diverse shortlist.
   */
  workingSet: z.boolean().default(true),
});

export type Hypothesis = z.infer<typeof HypothesisSchema>;

export const CropInvestigationStateSchema = z.object({
  sessionId: z.string(),
  threadId: z.string(),
  stateVersion: z.number().int().positive().default(1),
  crop: z.string().optional(),
  turnCount: z.number().default(0),
  caseUnderstanding: z.number().min(0).max(1).default(0),
  differentialResolution: z.enum(["confirmed", "partially_resolved", "unresolved"]).default("partially_resolved"),
  observations: z.array(ObservationSchema).default([]),
  hypotheses: z.array(HypothesisSchema).default([]),
  missingDiscriminators: z.array(z.string()).default([]),
  askedQuestions: z.array(z.string()).default([]),
  currentQuestion: z
    .object({
      id: z.string(),
      text: z.string(),
      language: z.enum(["si", "ta", "en"]),
      options: z.array(z.string()).optional(),
      discriminatesBetween: z.array(z.string()).optional(),
      score: z.number().optional(),
    })
    .optional(),
  resolvedCauses: z.array(z.string()).default([]),
  status: z.enum([
    "ACTIVE", "WAITING_FOR_USER", "RESUMING", "RESOLVED", "PARTIALLY_RESOLVED",
    "UNRESOLVED", "EXPERT_ESCALATION", "EXPIRED",
  ]).default("ACTIVE"),
  semanticObservation: z.object({
    cropId: z.string().optional(), rawCropName: z.string().optional(), symptoms: z.array(z.string()),
    affectedPlantParts: z.array(z.string()), growthStage: z.string().optional(), distribution: z.string().optional(),
    onset: z.string().optional(), progression: z.string().optional(), pestSightings: z.array(z.string()).optional(),
    environmentalContext: z.array(z.string()).optional(), imageEvidenceIds: z.array(z.string()).optional(),
    location: z.string().optional(), confidenceByField: z.record(z.number()),
  }).optional(),
  askedQuestionIntents: z.array(z.string()).default([]),
  stopReason: z.string().optional(),
  /**
   * Bookkeeping for the deferred `evaluateCaseUnderstanding`-skip optimization (see
   * docs/pilot-hardening.md, "Crop Optimization Benchmark") — a digest of the observation set the
   * last real `evaluateCaseUnderstanding` call was scored against, and the score it returned. If
   * the next turn's observation set digests identically (the user's answer added no new,
   * material information), the previous score is reused instead of spending another real model
   * call on an input that hasn't changed. Optional/internal — never surfaced in any API response.
   */
  lastAssessedObservationDigest: z.string().optional(),
  lastAssessedCaseUnderstanding: z.number().min(0).max(1).optional(),
});

export type CropInvestigationState = z.infer<typeof CropInvestigationStateSchema>;
