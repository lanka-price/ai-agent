import { describe, expect, it, vi } from "vitest";
import { warnForStaleSources } from "../../src/ingestion/health.js";

describe("ingestion healthcheck", () => {
  it("warns for sources stale over 48 hours with their most recent recorded error", () => {
    const now = Date.parse("2026-12-20T12:00:00Z");
    const log = vi.fn();
    const unhealthy = warnForStaleSources([
      { source: "disaster", lastSuccessAt: "2026-12-18T11:00:00Z", lastStats: { errors: ["older", "HTTP_503"] } },
      { source: "doa", lastSuccessAt: "2026-12-19T12:00:00Z", lastStats: { errors: [] } },
      { source: "unknown", lastStats: {} },
      { source: "harti", lastRunAt: "2026-12-20T03:30:00Z", lastStats: { errors: ["fetch failed"] } },
    ], log, now);
    expect(unhealthy).toBe(2);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(
      { source: "disaster", ageHours: 49, lastError: "HTTP_503" },
      "Agriculture ingestion source is stale",
    );
    expect(log).toHaveBeenCalledWith(
      { source: "harti", ageHours: 8, lastError: "fetch failed" },
      "Agriculture ingestion source has never succeeded",
    );
  });

  it("gives weekly sources eight days before calling them stale", () => {
    const now = Date.parse("2026-12-30T04:30:00Z");
    const log = vi.fn();
    expect(warnForStaleSources([{ source: "slgap", lastSuccessAt: "2026-12-26T20:30:00Z", lastStats: {} }], log, now)).toBe(0);
    expect(warnForStaleSources([{ source: "slgap", lastSuccessAt: "2026-12-19T20:30:00Z", lastStats: {} }], log, now)).toBe(1);
  });
});
