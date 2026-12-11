import { describe, it, expect } from "vitest";
import { ClaimVerificationEngine } from "../../src/claims/verifier.js";
import { Evidence } from "../../src/schemas/evidence.js";

describe("Claim Causality Hardening & Verification Guard", () => {
  const verifier = new ClaimVerificationEngine();

  it("Scenario A: Rain + Price Rise alone cannot be marked SUPPORTED (only PARTIAL / possible contributor)", () => {
    const evidence: Evidence[] = [
      {
        id: "ev_price",
        type: "price_db",
        claimText: "Tomato price increased from Rs. 380 to Rs. 480 in Dambulla.",
        relevance: 1.0,
        authority: 1.0,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
      {
        id: "ev_rain",
        type: "weather",
        claimText: "Heavy monsoonal rains recorded in Central province with 85mm rainfall.",
        relevance: 0.9,
        authority: 0.95,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
    ];

    const claims = [
      {
        id: "claim_causal_rain",
        claimText: "Heavy rain directly caused tomato prices to rise in Dambulla.",
        claimType: "causal_factor" as const,
      },
    ];

    const result = verifier.verifyClaims(claims, evidence);
    expect(result.claims.length).toBe(1);
    const verifiedClaim = result.claims[0];

    // INVARIANT: Must NOT be fully SUPPORTED without explicit supply disruption link
    expect(verifiedClaim.status).toBe("PARTIAL");
    expect(verifiedClaim.verificationNotes).toContain("Correlation observed between weather and price");
    expect(verifiedClaim.verificationNotes).toContain("possible contributor");
  });

  it("Scenario B: Rain + explicit supply/transport disruption IS marked SUPPORTED", () => {
    const evidence: Evidence[] = [
      {
        id: "ev_price",
        type: "price_db",
        claimText: "Tomato price increased from Rs. 380 to Rs. 480 in Dambulla.",
        relevance: 1.0,
        authority: 1.0,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
      {
        id: "ev_rain",
        type: "weather",
        claimText: "Heavy monsoonal rains recorded in Nuwara Eliya and Matale.",
        relevance: 0.9,
        authority: 0.95,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
      {
        id: "ev_supply",
        type: "rag",
        claimText: "HARTI report confirms supply arrivals in Dambulla dedicated economic centre plunged by 42% due to road flooding and harvest damage.",
        relevance: 1.0,
        authority: 0.98,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
    ];

    const claims = [
      {
        id: "claim_causal_supply",
        claimText: "Tomato prices rose due to reduced supply arrivals from heavy monsoonal rain disruption.",
        claimType: "causal_factor" as const,
      },
    ];

    const result = verifier.verifyClaims(claims, evidence);
    expect(result.claims.length).toBe(1);
    const verifiedClaim = result.claims[0];

    // INVARIANT: With explicit supply/transport link, it is fully SUPPORTED
    expect(verifiedClaim.status).toBe("SUPPORTED");
    expect(verifiedClaim.confidence).toBeGreaterThanOrEqual(0.85);
  });

  it("Scenario C: Conflicting source reports are detected and marked CONFLICTING", () => {
    const evidence: Evidence[] = [
      {
        id: "ev_harti_surplus",
        type: "rag",
        claimText: "Official HARTI bulletin reports tomato supply surplus and surplus stocks arriving from Jaffna.",
        relevance: 0.95,
        authority: 0.95,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
      {
        id: "ev_trader_shortage",
        type: "web",
        claimText: "Market trade report alleges extreme tomato supply shortage with empty stalls in market.",
        relevance: 0.9,
        authority: 0.8,
        freshness: 1.0,
        retrievedAt: new Date(),
      },
    ];

    const claims = [
      {
        id: "claim_supply_status",
        claimText: "Tomato market experienced severe supply shortage this week.",
        claimType: "causal_factor" as const,
      },
    ];

    const result = verifier.verifyClaims(claims, evidence);
    const verifiedClaim = result.claims[0];

    expect(verifiedClaim.status).toBe("CONFLICTING");
    expect(verifiedClaim.verificationNotes).toContain("Conflicting evidence detected");
  });
});
