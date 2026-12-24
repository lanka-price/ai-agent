import { describe, expect, it, vi } from "vitest";
import { warnForStaleSources } from "../../src/ingestion/health.js";

describe("ingestion healthcheck", () => {
  it("warns for sources stale over 48 hours with their most recent recorded error", () => {
    const now = Date.parse("2026-12-20T12:00:00Z");
    const log = vi.fn();
    warnForStaleSources([
      { source: "disaster", lastSuccessAt: "2026-12-18T11:00:00Z", lastStats: { errors: ["older", "HTTP_503"] } },
      { source: "doa", lastSuccessAt: "2026-12-19T12:00:00Z", lastStats: { errors: [] } },
      { source: "unknown", lastStats: {} },
    ], log, now);
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(
      { source: "disaster", ageHours: 49, lastError: "HTTP_503" },
      "Agriculture ingestion source is stale",
    );
  });
});
