import { CausalEvidenceClass, Claim, ClaimVerificationResult } from "../schemas/claim.js";
import { Evidence } from "../schemas/evidence.js";
import { decideClaim, type AtomicClaim, type AtomicClaimType } from "./atomic.js";
import type { EvidenceDimension, EvidenceUnit } from "../graphs/farmer/evidence-scope.js";

function dimensionsFor(evidence: Evidence): EvidenceDimension[] {
  const text = evidence.claimText.toLowerCase();
  if (evidence.type === "price_db" || evidence.type === "analytics") return ["price", "market"];
  if (evidence.type === "weather") return ["weather"];
  const dims: EvidenceDimension[] = [];
  if (/caused|because|due to|resulted/.test(text)) dims.push("causal");
  if (/price|rs/.test(text)) dims.push("price");
  if (/rain|weather/.test(text)) dims.push("weather");
  if (/suitab|cultivat|crop/.test(text)) dims.push("crop_suitability");
  if (/(?:is|lies|located|belongs)\s+in\s+.{0,40}zone/.test(text)) dims.push("agro_ecological_zone");
  return dims.length ? dims : ["crop_suitability"];
}

function unitsFrom(evidences: Evidence[]): EvidenceUnit[] {
  return evidences.map((evidence) => ({
    id: evidence.id,
    tool: evidence.type,
    text: evidence.claimText,
    entities: [],
    dimensions: dimensionsFor(evidence),
    geographicScope: [],
    authorityDomains: evidence.type === "price_db" || evidence.type === "analytics" ? ["market_prices"] : evidence.type === "weather" ? ["weather"] : ["retrieved_document"],
  }));
}

function claimType(raw: string | undefined, text: string): AtomicClaimType {
  if (raw === "factual_price") return "OBSERVED_FACT";
  if (raw === "causal_explanation" || raw === "causal_factor") return "CAUSAL_CLAIM";
  if (raw === "crop_diagnosis") return "DIAGNOSIS";
  if (/caused|because|due to|resulted/.test(text.toLowerCase())) return "CAUSAL_CLAIM";
  return "RELATIONAL_FACT";
}

/**
 * Production claim check. Decisions come from the atomic verifier.
 * Two records cannot be fused into a cause, a zone, or a diagnosis.
 */
export class ClaimVerificationEngine {
  public verifyClaims(
    draftClaims: { id?: string; claimText: string; claimType?: string }[],
    evidences: Evidence[],
  ): ClaimVerificationResult {
    const units = unitsFrom(evidences);
    const claims: Claim[] = [];
    const unsupportedClaims: string[] = [];
    const verifiedCausalExplanations: string[] = [];

    draftClaims.forEach((draft, index) => {
      const atomic: AtomicClaim = {
        id: draft.id || `claim_${index + 1}`,
        text: draft.claimText,
        type: claimType(draft.claimType, draft.claimText),
        entities: [],
        evidenceIds: [],
        sentenceIndex: index,
      };
      const decision = decideClaim(atomic, units);
      const causal = atomic.type === "CAUSAL_CLAIM";
      const temporal = evidences.some((evidence) => /\bafter\b/i.test(evidence.claimText)) && decision.verdict !== "SUPPORTED";
      let causalEvidenceClass: CausalEvidenceClass | undefined;
      if (causal && decision.verdict === "SUPPORTED") causalEvidenceClass = "DIRECT_REPORTED_CAUSE";
      else if (causal && temporal) causalEvidenceClass = "TEMPORAL_SUPPORT";
      else if (causal) causalEvidenceClass = "CORRELATION_ONLY";

      const status = decision.verdict === "SUPPORTED" ? "SUPPORTED" : decision.verdict === "CONTRADICTED" ? "CONFLICTING" : "UNSUPPORTED";
      const causalLinkVerified = causal && decision.verdict === "SUPPORTED";
      const reasoning = decision.reason;
      if (status === "UNSUPPORTED" || status === "CONFLICTING") unsupportedClaims.push(draft.claimText);
      if (causalLinkVerified) verifiedCausalExplanations.push(draft.claimText);
      claims.push({
        id: atomic.id,
        claimText: draft.claimText,
        claimType: draft.claimType === "causal_factor" ? "causal_explanation" : (draft.claimType as Claim["claimType"]) || "general_fact",
        status,
        matchedEvidenceIds: decision.evidenceIds,
        confidence: status === "SUPPORTED" ? 1 : 0,
        reasoning,
        verificationNotes: reasoning,
        causalLinkVerified,
        causalEvidenceClass,
      });
    });

    const overallStatus = claims.every((claim) => claim.status === "UNSUPPORTED")
      ? "UNSUPPORTED"
      : unsupportedClaims.length ? "PARTIAL" : "SUPPORTED";
    return { claims, overallStatus, unsupportedClaims, verifiedCausalExplanations };
  }
}
