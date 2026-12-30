import { describe, it, expect } from "vitest";
import { agricultureDataService } from "../../src/services/data_intelligence.js";
import {
  getCurrentPriceTool,
  getHistoricalPricesTool,
  compareMarketsTool,
  comparePeriodsTool,
  searchHistoricalDataTool,
  getDataCoverageTool,
} from "../../src/tools/database/index.js";

describe("Historical Data Intelligence & Database Tools", () => {
  it("getCurrentPrice returns full provenance metadata (org, doc, pubDate, quality)", async () => {
    const result = await agricultureDataService.getCurrentPrice({
      productId: "tomato",
      marketId: "dambulla_dec",
      sourceOrganization: "HARTI",
      priceType: "wholesale",
      unit: "Rs/kg",
    });

    expect(result.found).toBe(true);
    expect(result.data).toBeDefined();
    expect(result.data?.modalPrice).toBeGreaterThan(0);
    expect(result.data?.source.organization).toBe("HARTI");
    expect(result.data?.source.sourceType).toBe("official_dataset");
    expect(result.data?.source.documentId).toBeTruthy();
    expect(result.data?.observedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("getHistoricalPrices supports multi-year history and raw aggregation", async () => {
    const result = await agricultureDataService.getHistoricalPrices({
      productId: "tomato",
      marketId: "dambulla_dec",
      aggregation: "raw",
      sourceOrganization: "HARTI",
      priceType: "wholesale",
      unit: "Rs/kg",
    });

    expect(result.found).toBe(true);
    expect(result.series.length).toBeGreaterThanOrEqual(5);
    expect(result.coverage.recordCount).toBeGreaterThanOrEqual(5);
    expect(result.statistics.mean).toBeGreaterThan(0);
    expect(result.statistics.median).toBeGreaterThan(0);
    expect(result.sourceBreakdown["HARTI"]).toBeGreaterThanOrEqual(1);
  });

  it("comparePeriods calculates deterministic mean, median, and percentage changes", async () => {
    // HARTI wholesale history 2018-2025 was quarantined (synthetic signature) pending PDF re-parse,
    // so this arithmetic test uses the CBSL series, which has verified Dambulla rows for both periods.
    const result = await agricultureDataService.comparePeriods({
      productId: "tomato",
      marketId: "dambulla_dec",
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

    expect(result.basePeriod.statistics.mean).toBeGreaterThan(0);
    expect(result.comparisonPeriod.statistics.mean).toBeGreaterThan(0);
    expect(Number.isFinite(result.percentageChangeMean)).toBe(true);
    expect(["up", "down", "stable"]).toContain(result.direction);
  });

  it("getMarketStatistics computes 5-year same-month median and percentile rank", async () => {
    const stats = await agricultureDataService.getMarketStatistics("tomato", "dambulla_dec");

    expect(stats.currentPrice).toBeGreaterThan(0);
    expect(stats.fiveYearSameMonthPrices.length).toBeGreaterThan(0);
    expect(stats.fiveYearSameMonthPrices.length).toBeLessThanOrEqual(5);
    expect(stats.historicalMonthMedian).toBeGreaterThan(0);
    expect(stats.historicalPercentile).toBeGreaterThanOrEqual(0);
  });

  it("getAvailableDataCoverage inspects available markets, sources, and date ranges", async () => {
    const coverage = await agricultureDataService.getAvailableDataCoverage("tomato");

    expect(coverage.product).toBe("Tomato");
    expect(coverage.markets).toContain("Dambulla");
    expect(coverage.sources).toContain("HARTI");
    expect(coverage.earliestDate).toBe("2015-06-22");
    expect(coverage.latestDate).toMatch(/^2026-/);
    // 16,239 real tomato rows at 2026-12-30, after 12,666 constant HARTI retail placeholders were removed.
    expect(coverage.recordCount).toBeGreaterThan(15_000);
  });

  it("LangChain database tools parse inputs and execute seamlessly", async () => {
    const jsonStr = await getCurrentPriceTool.invoke({
      productId: "chilli_green",
      marketId: "dambulla_dec",
    });
    const parsed = JSON.parse(jsonStr);

    expect(parsed.found).toBe(true);
    expect(parsed.data.modalPrice).toBeGreaterThan(0);
    expect(parsed.data.source.organization).toBe("HARTI");
  });
});
