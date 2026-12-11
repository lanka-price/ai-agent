import { CausalEvidenceClass, Claim, ClaimStatus, ClaimVerificationResult } from "../schemas/claim.js";
import { Evidence } from "../schemas/evidence.js";

export class ClaimVerificationEngine {
  /**
   * Verifies a set of draft claims against retrieved provenance evidence.
   */
  public verifyClaims(
    draftClaims: { id?: string; claimText: string; claimType?: any }[],
    evidences: Evidence[]
  ): ClaimVerificationResult {
    const verifiedClaims: Claim[] = [];
    const unsupportedClaims: string[] = [];
    const verifiedCausalExplanations: string[] = [];

    for (let i = 0; i < draftClaims.length; i++) {
      const draft = draftClaims[i];
      const claimId = draft.id || `claim_${i + 1}`;
      const claimType = draft.claimType || "general_fact";
      const claimText = draft.claimText;

      const matchedEvidence: Evidence[] = [];
      const claimTokens = this.tokenize(claimText);

      // Crop-specific isolation: prevent evidence about crop A (e.g. tomato) from verifying claims about crop B (e.g. chilli)
      const knownCrops = [
        "chilli", "miris", "tomato", "thakkali", "onion", "lunu", "potato", "ala",
        "cabbage", "gova", "carrot", "leek", "beans", "bonchi", "brinjal", "wambatu",
        "pumpkin", "wattakka", "paddy", "rice"
      ];
      const claimLower = claimText.toLowerCase();
      const claimCrops = knownCrops.filter((c) => claimLower.includes(c));

      for (const ev of evidences) {
        const evText = ev.claimText.toLowerCase();

        if (!this.isStructurallyCompatible(claimText, ev)) continue;

        // If claim mentions specific crop(s), check if evidence is about a completely different crop
        if (claimCrops.length > 0) {
          const evCrops = knownCrops.filter((c) => evText.includes(c));
          // If evidence explicitly names crop(s) and none match claimCrops, and evidence is not a general weather report
          const hasDifferentCrop = evCrops.length > 0 && !evCrops.some((c) => claimCrops.includes(c));
          if (hasDifferentCrop && ev.type !== "weather") {
            continue;
          }
        }

        const evTokens = this.tokenize(ev.claimText);
        const overlap = this.computeOverlap(claimTokens, evTokens);
        const intersectCount = this.computeIntersectionCount(claimTokens, evTokens);
        const isWeatherMatch =
          ev.type === "weather" &&
          (claimLower.includes("rain") ||
            claimLower.includes("weather") ||
            claimLower.includes("flood") ||
            claimLower.includes("monsoon"));
        if (overlap >= 0.15 || intersectCount >= 2 || isWeatherMatch) {
          matchedEvidence.push(ev);
        }
      }

      let status: ClaimStatus = "UNSUPPORTED";
      let causalLinkVerified = false;
      let reasoning = "";
      let confidence = 0;
      let causalEvidenceClass: CausalEvidenceClass | undefined;

      if (matchedEvidence.length === 0) {
        status = "UNSUPPORTED";
        confidence = 0.0;
        reasoning = "No supporting evidence found in verified database or retrieved documents.";
        unsupportedClaims.push(claimText);
      } else if (claimType === "factual_price") {
        // Special Verification for Factual Prices (Zero Hallucination Rule)
        const hasDbEvidence = matchedEvidence.some((e) => e.type === "price_db");
        if (hasDbEvidence) {
          status = "SUPPORTED";
          confidence = 1.0;
          reasoning = "Directly verified against official price records.";
        } else {
          status = "UNSUPPORTED";
          confidence = 0.0;
          reasoning = "No verified database price record exists for this price value.";
          unsupportedClaims.push(claimText);
        }
      } else {
        // Check for conflicting evidence across sources (e.g. surplus vs shortage)
        const hasSurplus = matchedEvidence.some((e) =>
          e.claimText.toLowerCase().includes("surplus") ||
          e.claimText.toLowerCase().includes("normal arrivals") ||
          e.claimText.toLowerCase().includes("bumper harvest")
        );
        const hasShortage = matchedEvidence.some((e) =>
          e.claimText.toLowerCase().includes("shortage") ||
          e.claimText.toLowerCase().includes("deficit") ||
          e.claimText.toLowerCase().includes("empty stalls") ||
          e.claimText.toLowerCase().includes("plunged")
        );

        if (hasSurplus && hasShortage) {
          status = "CONFLICTING";
          confidence = 0.3;
          causalLinkVerified = false;
          causalEvidenceClass = "CONTRADICTORY";
          reasoning = "Conflicting evidence detected across sources (surplus vs shortage reports).";
        }
        // Special Verification for Causal Explanations (Correlation vs Causation Guard)
        else if (claimType === "causal_explanation" || claimType === "causal_factor" || this.isCausalClaim(claimText)) {
          const hasWeather = matchedEvidence.some((e) => e.type === "weather");
          causalEvidenceClass = this.classifyCausalEvidence(matchedEvidence);
          const hasDirectCausalLink = causalEvidenceClass === "MECHANISM_SUPPORT" || causalEvidenceClass === "DIRECT_REPORTED_CAUSE";

          // Rule 18: If only weather occurred without explicit supply/transport link -> "possible contributor"
          if (hasWeather && !hasDirectCausalLink) {
            status = "PARTIAL";
            confidence = 0.4;
            causalLinkVerified = false;
            reasoning =
              "Correlation observed between weather and price; acts as a possible contributor but direct supply/transport disruption lacks verified supply-chain evidence.";
          } else if (hasDirectCausalLink) {
            status = "SUPPORTED";
            confidence = causalEvidenceClass === "DIRECT_REPORTED_CAUSE" ? 0.95 : 0.85;
            causalLinkVerified = true;
            reasoning = causalEvidenceClass === "DIRECT_REPORTED_CAUSE"
              ? "A source directly reports the causal relationship and identifies the affected supply mechanism."
              : "The evidence identifies a concrete supply-chain mechanism consistent with the claimed effect.";
            verifiedCausalExplanations.push(claimText);
          } else {
            status = "PARTIAL";
            confidence = causalEvidenceClass === "TEMPORAL_SUPPORT" ? 0.5 : 0.4;
            causalLinkVerified = false;
            reasoning = causalEvidenceClass === "TEMPORAL_SUPPORT"
              ? "The timing is consistent with the claim, but no verified causal mechanism is demonstrated."
              : "Correlation is present, but neither timing nor a direct causal mechanism is conclusively demonstrated.";
          }
        } else {
          // General facts
          const avgAuthority =
            matchedEvidence.reduce((acc, e) => acc + (e.authority || 0.5), 0) / matchedEvidence.length;

          if (avgAuthority >= 0.7) {
            status = "SUPPORTED";
            confidence = 0.9;
            reasoning = `Supported by ${matchedEvidence.length} authoritative source(s).`;
          } else {
            status = "PARTIAL";
            confidence = 0.6;
            reasoning = "Partially supported by moderate-authority source.";
          }
        }
      }

      verifiedClaims.push({
        id: claimId,
        claimText,
        claimType,
        status,
        matchedEvidenceIds: matchedEvidence.map((e) => e.id),
        confidence,
        reasoning,
        verificationNotes: reasoning,
        causalLinkVerified,
        causalEvidenceClass,
      });
    }

    // Determine overall status
    let overallStatus: ClaimStatus = "SUPPORTED";
    if (unsupportedClaims.length > 0) {
      overallStatus = "PARTIAL";
    }
    if (verifiedClaims.every((c) => c.status === "UNSUPPORTED")) {
      overallStatus = "UNSUPPORTED";
    }

    return {
      claims: verifiedClaims,
      overallStatus,
      unsupportedClaims,
      verifiedCausalExplanations,
    };
  }

  private isCausalClaim(text: string): boolean {
    const causalTerms = [
      "caused",
      "because",
      "due to",
      "led to",
      "resulted in",
      "driven by",
      "හේතුවෙන්",
      "නිසා",
      "காரணமாக",
    ];
    const lower = text.toLowerCase();
    return causalTerms.some((t) => lower.includes(t));
  }

  private isStructurallyCompatible(claimText: string, evidence: Evidence): boolean {
    const evidenceText = `${evidence.claimText} ${JSON.stringify(evidence.metadata || {})}`;
    const vocabularies = [
      ["dambulla", "pettah", "colombo", "jaffna", "kandy", "meegoda", "keppetipola"],
      ["wholesale", "retail"],
      ["rs/kg", "rs. per kg", "rupees per kg", "rs/100kg", "rs. per 100 kg"],
    ];
    for (const vocabulary of vocabularies) {
      const claimValues = this.extractVocabularyValues(claimText, vocabulary);
      const evidenceValues = this.extractVocabularyValues(evidenceText, vocabulary);
      if (claimValues.size > 0 && evidenceValues.size > 0 && !this.hasIntersection(claimValues, evidenceValues)) return false;
    }
    const claimDates = this.extractDates(claimText);
    const evidenceDates = this.extractDates(evidenceText);
    return claimDates.size === 0 || evidenceDates.size === 0 || this.hasIntersection(claimDates, evidenceDates);
  }

  private classifyCausalEvidence(evidences: Evidence[]): CausalEvidenceClass {
    const texts = evidences.map((e) => e.claimText.toLowerCase());
    const contradictionTerms = ["not caused by", "unrelated to", "despite", "no disruption", "normal arrivals"];
    if (texts.some((text) => contradictionTerms.some((term) => text.includes(term)))) return "CONTRADICTORY";
    const mechanismTerms = ["arrival", "supply", "transport", "harvest loss", "crop damage", "road block", "roadblock", "logistics", "distribution", "production loss", "yield loss", "shortage"];
    const causalTerms = ["caused", "because", "due to", "led to", "resulted in", "attributed to", "driven by"];
    const hasMechanism = texts.some((text) => mechanismTerms.some((term) => text.includes(term)));
    const directlyReported = texts.some((text) => mechanismTerms.some((term) => text.includes(term)) && causalTerms.some((term) => text.includes(term)));
    if (directlyReported) return "DIRECT_REPORTED_CAUSE";
    if (hasMechanism) return "MECHANISM_SUPPORT";
    const temporalTerms = ["after", "before", "during", "followed", "coincided", "subsequently", "same period"];
    if (texts.some((text) => temporalTerms.some((term) => text.includes(term)))) return "TEMPORAL_SUPPORT";
    return "CORRELATION_ONLY";
  }

  private extractVocabularyValues(text: string, vocabulary: string[]): Set<string> {
    const lower = text.toLowerCase();
    return new Set(vocabulary.filter((value) => lower.includes(value)));
  }

  private extractDates(text: string): Set<string> {
    const dates = text.match(/\b(?:19|20)\d{2}[-/]\d{1,2}(?:[-/]\d{1,2})?\b/g) || [];
    return new Set(dates.map((date) => date.replaceAll("/", "-")));
  }

  private hasIntersection(a: Set<string>, b: Set<string>): boolean {
    return [...a].some((value) => b.has(value));
  }

  private tokenize(text: string): Set<string> {
    const words = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2);
    return new Set(words);
  }

  private computeOverlap(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    const intersect = this.computeIntersectionCount(a, b);
    return intersect / Math.min(a.size, b.size);
  }

  private computeIntersectionCount(a: Set<string>, b: Set<string>): number {
    let intersect = 0;
    for (const item of a) {
      if (b.has(item)) intersect++;
    }
    return intersect;
  }
}
