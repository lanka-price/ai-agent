import type { EvidenceUnit } from "./evidence-scope.js";
import { decideClaim, extractAtomicClaims, type ClaimDecision } from "../../claims/atomic.js";

export type ClaimKind = "DIRECT_FACT" | "CALCULATION" | "SUPPORTED_INFERENCE" | "POSSIBLE_INTERPRETATION" | "UNSUPPORTED";

export interface ClaimReview {
  id: string;
  text: string;
  kind: ClaimKind;
  supportStatus: "SUPPORTED" | "UNSUPPORTED";
  evidenceIds: string[];
  reason: string;
}

function reviewFromDecision(decision: ClaimDecision): ClaimReview | undefined {
  if (decision.claim.type === "UNCERTAINTY_STATEMENT" || decision.claim.type === "CONDITIONAL" || (/\bif\b/i.test(decision.claim.text) && decision.verdict === "SUPPORTED")) {
    return { id: decision.claim.id, text: decision.claim.text, kind: "POSSIBLE_INTERPRETATION", supportStatus: "SUPPORTED", evidenceIds: [], reason: decision.reason };
  }
  if (decision.verdict === "SUPPORTED" && decision.tier === 1 && decision.reason.includes("zone")) {
    return { id: decision.claim.id, text: decision.claim.text, kind: "SUPPORTED_INFERENCE", supportStatus: "SUPPORTED", evidenceIds: decision.evidenceIds, reason: decision.reason };
  }
  if (decision.verdict === "SUPPORTED" && (decision.claim.type === "CAUSAL_CLAIM" || decision.claim.type === "DIAGNOSIS" || decision.claim.type === "TREATMENT")) {
    return { id: decision.claim.id, text: decision.claim.text, kind: "DIRECT_FACT", supportStatus: "SUPPORTED", evidenceIds: decision.evidenceIds, reason: decision.reason };
  }
  if (decision.verdict === "SUPPORTED") return undefined;
  return {
    id: decision.claim.id,
    text: decision.claim.text,
    kind: "UNSUPPORTED",
    supportStatus: "UNSUPPORTED",
    evidenceIds: decision.evidenceIds,
    reason: decision.reason,
  };
}

/** One sentence, checked as its own claim. A supported restatement is not flagged. */
export function reviewSentence(sentence: string, units: EvidenceUnit[], index: number): ClaimReview | undefined {
  const extracted = extractAtomicClaims(sentence)[0];
  const claim = {
    id: `c${index + 1}`,
    text: sentence,
    type: extracted?.type ?? "RELATIONAL_FACT" as const,
    entities: extracted?.entities ?? [],
    evidenceIds: [],
    sentenceIndex: 0,
  };
  return reviewFromDecision(decideClaim(claim, units));
}

export function applyRelationChecks(sentence: string, units: EvidenceUnit[], index: number): { keep: string | undefined; review?: ClaimReview } {
  const review = reviewSentence(sentence, units, index);
  if (!review || review.supportStatus === "SUPPORTED") return { keep: sentence, review };
  return { keep: undefined, review };
}
