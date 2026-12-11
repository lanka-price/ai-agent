import { describe, it, expect } from "vitest";
import { ClaimVerificationEngine } from "../../src/claims/verifier.js";
import { Evidence } from "../../src/schemas/evidence.js";

describe("Claim Verification & Causation vs Correlation Guard", () => {
  const verifier = new ClaimVerificationEngine();

  it("marks factual price claim as SUPPORTED when matched with verified price_db evidence", () => {
    const evidences: Evidence[] = [
      {
        id: "ev_1",
        type: "price_db",
        claimText: "Green Chilli in Dambulla DEC was Rs. 650 per kg on 2026-09-07.",
        relevance: 1.0,
        authority: 1.0,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
    ];

    const draft = [
      {
        id: "c_1",
        claimText: "Green Chilli wholesale price is Rs. 650 in Dambulla.",
        claimType: "factual_price",
      },
    ];

    const res = verifier.verifyClaims(draft, evidences);
    expect(res.claims[0].status).toBe("SUPPORTED");
    expect(res.claims[0].confidence).toBe(1.0);
  });

  it("marks factual price claim as UNSUPPORTED when no DB record matches", () => {
    const draft = [
      {
        id: "c_fake",
        claimText: "Carrot in Pettah is Rs. 999.",
        claimType: "factual_price",
      },
    ];

    const res = verifier.verifyClaims(draft, []);
    expect(res.claims[0].status).toBe("UNSUPPORTED");
    expect(res.unsupportedClaims).toContain("Carrot in Pettah is Rs. 999.");
  });

  it("guards against correlation vs causation: weather alone without market/supply link is PARTIAL", () => {
    const evidences: Evidence[] = [
      {
        id: "ev_weather",
        type: "weather",
        claimText: "Heavy monsoonal rainfall of 285mm recorded in Matale and Dambulla.",
        relevance: 0.9,
        authority: 0.9,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
    ];

    const draft = [
      {
        id: "c_cause",
        claimText: "Heavy rainfall caused tomato prices to rise by 40% in Dambulla.",
        claimType: "causal_explanation",
      },
    ];

    const res = verifier.verifyClaims(draft, evidences);
    // Because there is only weather evidence and NO supply/market arrival evidence,
    // the causal link MUST NOT be marked fully verified
    expect(res.claims[0].status).toBe("PARTIAL");
    expect(res.claims[0].causalLinkVerified).toBe(false);
    expect(res.claims[0].causalEvidenceClass).toBe("CORRELATION_ONLY");
    expect(res.claims[0].reasoning).toContain("lacks verified supply-chain evidence");
  });

  it("fully supports causal claim when both weather and supply constriction are corroborated", () => {
    const evidences: Evidence[] = [
      {
        id: "ev_weather",
        type: "weather",
        claimText: "Heavy rainfall in Matale damaged lowland fields.",
        relevance: 0.9,
        authority: 0.9,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
      {
        id: "ev_supply",
        type: "web",
        claimText: "Tomato arrivals at Dambulla dropped by 60% due to rain-induced harvest loss and road blocks.",
        relevance: 0.95,
        authority: 0.95,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
    ];

    const draft = [
      {
        id: "c_cause_verified",
        claimText: "Heavy rainfall caused tomato supply arrivals to plummet and wholesale prices to rise.",
        claimType: "causal_explanation",
      },
    ];

    const res = verifier.verifyClaims(draft, evidences);
    expect(res.claims[0].status).toBe("SUPPORTED");
    expect(res.claims[0].causalLinkVerified).toBe(true);
    expect(res.claims[0].causalEvidenceClass).toBe("DIRECT_REPORTED_CAUSE");
    expect(res.verifiedCausalExplanations.length).toBe(1);
  });

  it("rejects lexically similar evidence from a different market and date", () => {
    const evidences: Evidence[] = [{
      id: "ev_wrong_scope", type: "price_db",
      claimText: "Tomato wholesale price in Pettah was Rs. 650 per kg on 2025-09-07.",
      relevance: 1, authority: 1, freshness: 1, retrievedAt: new Date(),
    }];
    const res = verifier.verifyClaims([{
      claimText: "Tomato wholesale price in Dambulla was Rs. 650 per kg on 2026-09-07.",
      claimType: "factual_price",
    }], evidences);
    expect(res.claims[0].status).toBe("UNSUPPORTED");
    expect(res.claims[0].matchedEvidenceIds).toEqual([]);
  });

  it("grades timing-only evidence without upgrading it to verified causation", () => {
    const evidences: Evidence[] = [{
      id: "ev_timing", type: "web",
      claimText: "Tomato prices rose after the rainfall during the same period in Dambulla.",
      relevance: 0.9, authority: 0.8, freshness: 1, retrievedAt: new Date(),
    }];
    const res = verifier.verifyClaims([{
      claimText: "Rainfall caused tomato prices to rise in Dambulla.",
      claimType: "causal_explanation",
    }], evidences);
    expect(res.claims[0].status).toBe("PARTIAL");
    expect(res.claims[0].causalLinkVerified).toBe(false);
    expect(res.claims[0].causalEvidenceClass).toBe("TEMPORAL_SUPPORT");
  });
});
