import { z } from "zod";

export const ClaimStatusSchema = z.enum([
  "SUPPORTED",
  "PARTIAL",
  "CONFLICTING",
  "UNSUPPORTED",
]);

export type ClaimStatus = z.infer<typeof ClaimStatusSchema>;

export const ClaimTypeSchema = z.enum([
  "factual_price",
  "causal_explanation",
  "crop_diagnosis",
  "weather_observation",
  "agronomic_recommendation",
  "general_fact",
]);

export type ClaimType = z.infer<typeof ClaimTypeSchema>;

export const CausalEvidenceClassSchema = z.enum([
  "CORRELATION_ONLY",
  "TEMPORAL_SUPPORT",
  "MECHANISM_SUPPORT",
  "DIRECT_REPORTED_CAUSE",
  "CONTRADICTORY",
]);

export type CausalEvidenceClass = z.infer<typeof CausalEvidenceClassSchema>;

export const ClaimSchema = z.object({
  id: z.string(),
  claimText: z.string(),
  claimType: ClaimTypeSchema.default("general_fact"),
  status: ClaimStatusSchema,
  matchedEvidenceIds: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1).default(0),
  reasoning: z.string(),
  verificationNotes: z.string().optional(),
  causalLinkVerified: z.boolean().default(false),
  causalEvidenceClass: CausalEvidenceClassSchema.optional(),
});

export type Claim = z.infer<typeof ClaimSchema>;

export const ClaimVerificationResultSchema = z.object({
  claims: z.array(ClaimSchema),
  overallStatus: ClaimStatusSchema,
  unsupportedClaims: z.array(z.string()).default([]),
  verifiedCausalExplanations: z.array(z.string()).default([]),
});

export type ClaimVerificationResult = z.infer<typeof ClaimVerificationResultSchema>;
