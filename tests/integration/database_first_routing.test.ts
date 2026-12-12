import { describe, it, expect } from "vitest";
import { rootGraph } from "../../src/graphs/root/index.js";
import { agricultureDataService } from "../../src/services/data_intelligence.js";

describe("Database-First Intelligence Routing Demonstrations", () => {
  it("Demonstration A: Single crop price lookup includes full official source provenance", async () => {
    const state = await rootGraph.execute("What is the current tomato price in Dambulla?", {
      language: "en",
    });

    expect(state.response.type).toBe("price");
    const resp: any = state.response;
    expect(resp.modalPrice).toBeGreaterThan(0);
    expect(resp.sourceOrganization).toBe("HARTI");
    expect(resp.sourceType).toBe("official_dataset");
    expect(resp.sourceDocumentId).toBeTruthy();
    expect(resp.dataQuality).toBe("verified");
    expect(resp.formattedSummary).toContain("[Source: HARTI]");
  });

  it("Demonstration B: Trend query uses multi-year historical baseline and percentile without web search", async () => {
    const state = await rootGraph.execute("Tomato price trend in Dambulla over the last 30 days", {
      language: "en",
    });

    expect(state.response.type).toBe("trend");
    const resp: any = state.response;
    expect(resp.percentageChange).toBeDefined();
    expect(resp.historicalContext).toBeDefined();
    expect(resp.historicalContext.fiveYearSameMonthMean).toBeGreaterThan(0);
    expect(resp.historicalContext.fiveYearSameMonthMedian).toBeGreaterThan(0);
    expect(resp.historicalContext.percentileRank).toBeGreaterThanOrEqual(0);
    expect(resp.historicalContext.sources).toContain("HARTI");
  });

  it("Demonstration C: MoM / YoY comparison uses deterministic period calculations", async () => {
    const comparison = await agricultureDataService.comparePeriods({
      productId: "tomato",
      marketId: "dambulla_dec",
      // CBSL: HARTI 2025 history is quarantined pending PDF re-parse (see data_intelligence.test.ts).
      sourceOrganization: "CBSL",
      basePeriod: {
        start: new Date("2026-08-01"),
        end: new Date("2026-08-20"),
        label: "August 2026",
      },
      comparisonPeriod: {
        start: new Date("2025-08-01"),
        end: new Date("2025-08-31"),
        label: "August 2025",
      },
    });

    expect(comparison.basePeriod.statistics.mean).toBeGreaterThan(0);
    expect(comparison.comparisonPeriod.statistics.mean).toBeGreaterThan(0);
    expect(Number.isFinite(comparison.percentageChangeMean)).toBe(true);
    expect(["up", "down", "stable"]).toContain(comparison.direction);
  });

  it("Demonstration D: Research query consults internal DB and RAG before external web search", async () => {
    const state = await rootGraph.execute("Research official HARTI tomato price reports and circulars", {
      language: "en",
    });

    expect(state.response.type).toBe("research");
    expect(state.sources.length).toBeGreaterThanOrEqual(1);
    
    const priceEvidence = state.evidence.find((e) => e.type === "price_db");
    expect(priceEvidence).toBeDefined();
    expect(priceEvidence?.metadata).toHaveProperty("sourceOrganization");
  });

  it("Demonstration E: Missing data triggers verified availability status rather than arbitrary fallback", async () => {
    const state = await rootGraph.execute("What is the price of dragonfruit in Dambulla?", {
      language: "en",
    });

    expect(state.response.content).toMatch(/Unknown commodity: dragonfruit|No verified price data available\./);
    expect(state.response.content).not.toMatch(/Rs\.?\s*\d/i);
    expect(state.evidence.length).toBe(0);
  });
});
