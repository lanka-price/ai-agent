import { describe, it, expect, beforeEach } from "vitest";
import { SupabaseRateLimiter, SupabaseProviderBudgetStore, resetSharedStoreProbeForTests } from "../../src/api/distributed-store.js";
import { InMemoryRateLimiter } from "../../src/api/rate-limiter.js";
import { ProviderCallBudget } from "../../src/models/provider-budget.js";

/**
 * The shared-Postgres-counter migration (prisma/migrations/manual/0001_distributed_rate_and_budget.sql)
 * has not been applied to this test environment's database (nor to production — see
 * src/api/distributed-store.ts's policy comment), so `increment_shared_counter` genuinely does not
 * exist here. That makes this the real, not simulated, "shared store unavailable" case — these
 * tests verify the disclosed fail-open (rate limiting) / fail-closed-relative-to-baseline (provider
 * budget) policy actually holds, not just that it's documented.
 */
describe("Distributed store fallback policy (real RPC absence, not mocked)", () => {
  beforeEach(() => {
    resetSharedStoreProbeForTests();
  });

  it("SupabaseRateLimiter fails open to the in-process fallback, still bounded by the same limit", async () => {
    const fallback = new InMemoryRateLimiter(2, 60_000);
    const limiter = new SupabaseRateLimiter(2, 60_000, fallback);
    const key = `test_key_${Date.now()}`;

    const r1 = await limiter.hitAsync(key);
    const r2 = await limiter.hitAsync(key);
    const r3 = await limiter.hitAsync(key);

    expect(r1.count).toBe(1);
    expect(r2.count).toBe(2);
    expect(r3.count).toBe(3); // still bounded — caller enforces count > limit, never unbounded
    expect(r3.limit).toBe(2);
  });

  it("SupabaseProviderBudgetStore falls back to the same in-process ProviderCallBudget bound (never unlimited)", async () => {
    const fallback = new ProviderCallBudget("test-provider", "test-model", 3);
    const store = new SupabaseProviderBudgetStore(fallback);

    const s1 = await store.recordCallAndCheck("test-provider", "test-model", 3);
    const s2 = await store.recordCallAndCheck("test-provider", "test-model", 3);
    const s3 = await store.recordCallAndCheck("test-provider", "test-model", 3);

    expect(s1.exhausted).toBe(false);
    expect(s2.exhausted).toBe(false);
    expect(s3.exhausted).toBe(true); // 3rd call reaches the budget of 3 — same bound as before this slice (ProviderCallBudget.isExhausted() is >=, not >)
    expect(s3.budget).toBe(3);
  });
});
