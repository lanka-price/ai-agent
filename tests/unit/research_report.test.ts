import { describe, expect, it } from "vitest";
import type { Claim } from "../../src/schemas/claim.js";
import type { Evidence, SourceDocument } from "../../src/schemas/evidence.js";
import { buildResearchReport } from "../../src/graphs/research/report.js";
import { EvidenceEvaluator } from "../../src/graphs/research/evidence.js";

const source: SourceDocument = {
  id: "source-1",
  url: "https://doa.gov.lk/advisory",
  canonicalUrl: "https://doa.gov.lk/advisory",
  title: "Department advisory",
  organization: "Department of Agriculture",
  publishedAt: new Date("2026-01-03T00:00:00.000Z"),
  retrievedAt: new Date("2026-01-04T00:00:00.000Z"),
  language: "en",
  extractedText: "Tomato advisory evidence.",
  sourceType: "government",
  authorityScore: 0.95,
  freshnessStatus: "fresh",
};

const evidence: Evidence = {
  id: "evidence-1",
  type: "web",
  claimText: "The advisory recommends checking plants weekly.",
  sourceId: source.id,
  sourceUrl: source.url,
  sourceTitle: source.title,
  relevance: 0.9,
  authority: 0.95,
  freshness: 1,
  publishedAt: source.publishedAt,
  retrievedAt: source.retrievedAt,
};

const supportedClaim: Claim = {
  id: "claim-1",
  claimText: "The advisory recommends checking plants weekly.",
  claimType: "general_fact",
  status: "SUPPORTED",
  matchedEvidenceIds: [evidence.id],
  confidence: 1,
  reasoning: "The retrieved advisory states this.",
  causalLinkVerified: false,
};

describe("deep research report generation", () => {
  it("links verified findings to cited evidence and source documents in JSON and Markdown", () => {
    const report = buildResearchReport({
      question: "How should tomato plants be monitored?",
      objective: "crop_problem",
      claims: [supportedClaim],
      evidence: [evidence],
      sources: [source],
      missingEvidence: [],
      trace: [{
        iteration: 1,
        action: "DISCOVER_SOURCES",
        description: "Executed a targeted search.",
        details: { queries: ["site:doa.gov.lk tomato monitoring"] },
        timestamp: new Date("2026-01-04T00:00:00.000Z"),
      }],
      conflicts: [],
      iterations: 1,
      stopReason: "Research completed.",
      generatedAt: new Date("2026-01-04T00:00:00.000Z"),
    });

    expect(report.status).toBe("complete");
    expect(report.findings[0].evidenceIds).toEqual(["evidence-1"]);
    expect(report.evidence[0].citation).toBe("E1");
    expect(report.evidence[0].sourceCitation).toBe("S1");
    expect(report.sources[0].citation).toBe("S1");
    expect(report.methodology.queries).toEqual(["site:doa.gov.lk tomato monitoring"]);
    expect(report.markdown).toContain("[E1]");
    expect(report.markdown).toContain("[S1]");
    expect(report.markdown).toContain("Department advisory");
  });

  it("does not turn unsupported claims or an empty search into a positive finding", () => {
    const report = buildResearchReport({
      question: "Did rainfall cause the price increase?",
      objective: "weather_impact",
      claims: [{
        ...supportedClaim,
        status: "UNSUPPORTED",
        matchedEvidenceIds: [],
        confidence: 0,
      }],
      evidence: [],
      sources: [],
      missingEvidence: [{
        id: "weather-gap",
        concept: "weather_data",
        description: "Weather observations for the relevant area",
        priority: "critical",
        status: "missing",
        evidenceIds: [],
      }],
      trace: [],
      conflicts: [],
      iterations: 1,
      stopReason: "No additional reliable sources found.",
    });

    expect(report.status).toBe("insufficient_evidence");
    expect(report.findings).toEqual([]);
    expect(report.coverage.unresolved).toEqual(["Weather observations for the relevant area"]);
    expect(report.markdown).toContain("No claims could be verified");
    expect(report.markdown).not.toContain("rainfall caused");
  });

  it("keeps partial evidence gaps visible and reports them as limitations", () => {
    const report = buildResearchReport({
      question: "Explain the market situation.",
      objective: "current_market_explanation",
      claims: [supportedClaim],
      evidence: [evidence],
      sources: [source],
      missingEvidence: [{
        id: "supply-gap",
        concept: "supply_disruption",
        description: "Independent market-arrival evidence",
        priority: "critical",
        status: "partially_found",
        evidenceIds: [evidence.id],
      }],
      trace: [],
      conflicts: ["Two sources report different market scopes."],
      iterations: 2,
      stopReason: "Search budget exhausted.",
    });

    expect(report.status).toBe("partial");
    expect(report.coverage.score).toBe(0.5);
    expect(report.coverage.partiallyFound).toContain("Independent market-arrival evidence");
    expect(report.markdown).toContain("Two sources report different market scopes.");
    expect(report.markdown).toContain("Search budget exhausted.");
  });

  it("requires independent publishers before marking a research gap resolved", () => {
    const gap = [{
      id: "supply-gap",
      concept: "supply_disruption",
      description: "Independent market-arrival evidence",
      priority: "critical" as const,
      status: "missing" as const,
      evidenceIds: [],
    }];
    const samePublisher = [
      { ...evidence, id: "arrival-1", claimText: "Market arrivals increased.", metadata: { sourceOrganization: "HARTI" } },
      { ...evidence, id: "arrival-2", claimText: "Market supply changed.", metadata: { sourceOrganization: "HARTI" } },
    ];
    const onePublisher = EvidenceEvaluator.updateMissingEvidenceStatus(gap, samePublisher);
    expect(onePublisher.updatedMissing[0].status).toBe("partially_found");

    const lowAuthority = EvidenceEvaluator.updateMissingEvidenceStatus(gap, [
      samePublisher[0],
      { ...evidence, id: "arrival-unverified", claimText: "Supply arrivals were reported.", authority: 0.3, sourceUrl: "https://example.com/report" },
    ]);
    expect(lowAuthority.updatedMissing[0].status).toBe("partially_found");

    const independent = [
      ...samePublisher,
      { ...evidence, id: "arrival-3", claimText: "Supply arrivals were reported.", metadata: { sourceOrganization: "Department of Agriculture" } },
    ];
    const corroborated = EvidenceEvaluator.updateMissingEvidenceStatus(gap, independent);
    expect(corroborated.updatedMissing[0].status).toBe("resolved");
  });
});
