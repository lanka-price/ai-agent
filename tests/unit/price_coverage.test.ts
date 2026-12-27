import { afterEach, describe, expect, it, vi } from "vitest";
import { MARKET_ALIASES, resolveNamedEntity } from "../../src/infrastructure/database/supabase/entity-resolution.js";
import {
  cachedCoverage, rememberCoverage, resetCoverageCacheForTests, unfilteredCoverage, withOneRetry,
} from "../../src/infrastructure/database/supabase/price-query.js";
import { logger } from "../../src/observability/logger.js";
import { databaseUnavailable } from "../../src/domain/errors.js";

const markets = [
  { id: 19, name: "Colombo" },
  { id: 6, name: "Pettah" },
  { id: 1, name: "Dambulla" },
];

afterEach(() => resetCoverageCacheForTests());

describe("price coverage safeguards", () => {
  it("maps Colombo to the Pettah wholesale market", () => {
    expect(MARKET_ALIASES.colombo).toBe("Pettah");
    expect(resolveNamedEntity("Colombo", markets, "market").name).toBe("Pettah");
    expect(resolveNamedEntity("කොළඹ", markets, "market").name).toBe("Pettah");
    expect(resolveNamedEntity("Dambulla", markets, "market").name).toBe("Dambulla");
  });

  it("caches only an unfiltered commodity coverage count", () => {
    const coverage = { recordCount: 12, earliestDate: "2020-01-01", latestDate: "2026-12-24" };
    expect(unfilteredCoverage({ commodityId: 4 })).toBe(true);
    expect(unfilteredCoverage({ commodityId: 4, marketId: 6 })).toBe(false);
    rememberCoverage({ commodityId: 4 }, coverage);
    expect(cachedCoverage({ commodityId: 4 })).toEqual(coverage);
    expect(cachedCoverage({ commodityId: 4, marketId: 6 })).toBeUndefined();
  });

  it("retries a failed price query once and logs the underlying error with the tool name", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);
    const operation = vi.fn()
      .mockRejectedValueOnce(databaseUnavailable({ message: "canceling statement due to statement timeout", code: "57014" }))
      .mockResolvedValueOnce({ recordCount: 3 });
    await expect(withOneRetry("price.coverage", operation)).resolves.toEqual({ recordCount: 3 });
    expect(operation).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "price.coverage", error: "canceling statement due to statement timeout" }),
      "Price query failed; retrying once",
    );
    warn.mockRestore();
  });
});
