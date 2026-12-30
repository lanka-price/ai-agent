import { describe, expect, it } from "vitest";
import { getSupabasePublicClient } from "../../src/infrastructure/database/supabase/client.js";
import { agricultureDataService } from "../../src/services/data_intelligence.js";

const enabled = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY);

describe.runIf(enabled)("real Supabase price reads (read-only)", () => {
  it("sees the substantial production price dataset", async () => {
    // Planner estimate: an exact count of the whole table can pass the 3 s anonymous limit on the free server.
    const { count, error } = await getSupabasePublicClient().from("price").select("id", { count: "planned", head: true });
    expect(error).toBeNull();
    // Threshold reflects the clean dataset after the 2026-12-11 quarantine of 242,130 synthetic-signature
    // HARTI rows (price had 505,264 rows afterwards). Raise it again when the verified re-parse restores rows.
    expect(count).toBeGreaterThan(450_000);
  });

  it("resolves multilingual commodity aliases and returns traceable current data", async () => {
    const result = await agricultureDataService.getCurrentPrice({
      productId: "තක්කාලි", marketId: "Dambulla", sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg",
    });
    expect(result.found).toBe(true);
    expect(result.data?.productName).toBe("Tomato");
    expect(result.data?.marketName).toBe("Dambulla");
    expect(result.data?.sourceOrganization).toBe("HARTI");
    expect(result.data?.sourceDocumentId).toBeTruthy();
    expect(result.data?.observedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.data?.ageDays).toBeGreaterThanOrEqual(0);
  });

  it("uses stable keyset pagination for bounded history", async () => {
    const first = await agricultureDataService.getHistoricalPrices({
      productId: "Tomato", marketId: "Dambulla", sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg",
      startDate: new Date("2026-08-01"), endDate: new Date("2026-08-31"), aggregation: "raw", limit: 3,
    });
    expect(first.series).toHaveLength(3);
    expect(first.nextCursor).toBeDefined();
    const second = await agricultureDataService.getHistoricalPrices({
      productId: "Tomato", marketId: "Dambulla", sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg",
      startDate: new Date("2026-08-01"), endDate: new Date("2026-08-31"), aggregation: "raw", limit: 3, cursor: first.nextCursor,
    });
    expect(second.series.length).toBeGreaterThan(0);
    expect(new Set([...first.series, ...second.series].map((row) => row.id)).size).toBe(first.series.length + second.series.length);
  });

  it("computes real coverage without loading price rows", async () => {
    const coverage = await agricultureDataService.getAvailableDataCoverage("Tomato");
    // 16,239 real tomato rows at 2026-12-30, after 12,666 constant HARTI retail placeholders were removed.
    expect(coverage.recordCount).toBeGreaterThan(15_000);
    expect(coverage.earliestDate).toBe("2015-06-22");
    expect(coverage.availableSources).toEqual(expect.arrayContaining(["HARTI", "CBSL"]));
    expect(coverage.availableMarkets.length).toBeGreaterThan(10);
    expect(Object.keys(coverage.coverageByYear).length).toBeGreaterThan(10);
  }, 30_000);
});
