import { getSupabaseServerClient } from "../infrastructure/database/supabase/client.js";
import { createGraphLogger } from "../observability/logger.js";
import { RateLimiter } from "./rate-limiter.js";
import { ProviderCallBudget } from "../models/provider-budget.js";

const logger = createGraphLogger({ graph: "distributed-store" });

/**
 * Distributed rate-limit / provider-budget backing store, on top of the infrastructure this
 * project already runs (Postgres via Supabase) — no Redis was added, per explicit instruction not
 * to introduce new infrastructure the deployment doesn't already justify.
 *
 * NOT YET APPLIED TO PRODUCTION. `prisma/schema.prisma`'s own header is explicit: "Schema changes
 * require a separately reviewed additive migration" and "Never use `migrate reset` or `db push`
 * against production." This session has no standing authorization to run unreviewed DDL against
 * the live database, and the same constraint was hit and respected in an earlier slice (the crop
 * session-token design deliberately avoided a schema change for exactly this reason — see
 * src/domain/crop/session-token.ts). The migration this needs is provided, reviewed-and-ready, at
 * prisma/migrations/manual/0001_distributed_rate_and_budget.sql, but has not been run.
 *
 * FAIL-OPEN / FAIL-CLOSED POLICY (explicit, not hidden — see docs/pilot-hardening.md,
 * "Distributed Rate Limiting" / "Distributed Provider Budget"):
 *   - Abuse rate limiting (SupabaseRateLimiter): fails open to the existing in-process
 *     InMemoryRateLimiter, bounded by the same configured limit. A single instance briefly
 *     under-enforcing a per-minute/per-hour public rate limit during a database hiccup is an
 *     acceptable, bounded risk — it never becomes "no limit at all."
 *   - Provider cost budget (SupabaseProviderBudgetStore): also falls back to the existing
 *     in-process ProviderCallBudget, which is the SAME conservative bound this codebase already
 *     ran under before this slice — not a weaker one. It never fails open to "unlimited calls."
 * Both stores probe the required RPC function once and cache whether it exists, so a missing
 * migration costs one failed network call per process lifetime, not one per request.
 */

let rpcAvailable: boolean | undefined;

async function isSharedStoreAvailable(): Promise<boolean> {
  if (rpcAvailable !== undefined) return rpcAvailable;
  try {
    const { error } = await getSupabaseServerClient().rpc("increment_shared_counter", {
      p_key: "__availability_probe__",
      p_window_ms: 1000,
      p_limit: 1_000_000_000,
    });
    rpcAvailable = !error;
    if (error) {
      logger.warn({ error: error.message }, "Distributed shared-counter RPC unavailable — falling back to in-process state (see distributed-store.ts policy comment).");
    }
  } catch (err) {
    rpcAvailable = false;
    logger.warn({ error: err instanceof Error ? err.message : String(err) }, "Distributed shared-counter store unreachable — falling back to in-process state.");
  }
  return rpcAvailable;
}

/** Test-only: forces the next call to re-probe the RPC instead of using the cached result. */
export function resetSharedStoreProbeForTests(): void {
  rpcAvailable = undefined;
}

/**
 * Rate limiter backed by a shared Postgres counter (via the `increment_shared_counter` RPC, once
 * its migration is applied), falling back to a local InMemoryRateLimiter with the same limit/window
 * if the shared store is unavailable — see the fail-open policy above.
 */
export class SupabaseRateLimiter implements RateLimiter {
  private readonly fallback: RateLimiter;

  constructor(private readonly limit: number, private readonly windowMs: number, fallback: RateLimiter) {
    this.fallback = fallback;
  }

  public async hitAsync(key: string): Promise<{ count: number; limit: number }> {
    if (!(await isSharedStoreAvailable())) return this.fallback.hit(key);
    try {
      const { data, error } = await getSupabaseServerClient().rpc("increment_shared_counter", {
        p_key: key,
        p_window_ms: this.windowMs,
        p_limit: this.limit,
      });
      if (error) throw error;
      return { count: data as number, limit: this.limit };
    } catch (err) {
      logger.warn({ key, error: err instanceof Error ? err.message : String(err) }, "Shared rate-limit RPC call failed — falling back to in-process counter for this request.");
      return this.fallback.hit(key);
    }
  }

  /** Synchronous interface compatibility for callers that can't await — always uses the
   *  in-process fallback. Prefer `hitAsync` in the Express middleware (see server.ts). */
  public hit(key: string): { count: number; limit: number } {
    return this.fallback.hit(key);
  }
}

export interface ProviderBudgetSnapshot {
  callsInWindow: number;
  budget: number;
  exhausted: boolean;
}

/**
 * Provider-keyed call budget backed by the same shared Postgres counter, falling back to the
 * existing in-process ProviderCallBudget (the pre-existing, already-conservative bound) if the
 * shared store is unavailable — see the fail-closed-relative-to-baseline policy above.
 */
export class SupabaseProviderBudgetStore {
  constructor(private readonly fallback: ProviderCallBudget) {}

  public async recordCallAndCheck(provider: string, model: string, dailyBudget: number): Promise<ProviderBudgetSnapshot> {
    const key = `provider_budget:${provider}:${model}`;
    const windowMs = 24 * 60 * 60 * 1000;
    if (!(await isSharedStoreAvailable())) {
      this.fallback.recordCall();
      const status = this.fallback.status();
      return { callsInWindow: status.callsInWindow, budget: status.budget, exhausted: this.fallback.isExhausted() };
    }
    try {
      const { data, error } = await getSupabaseServerClient().rpc("increment_shared_counter", {
        p_key: key,
        p_window_ms: windowMs,
        p_limit: dailyBudget,
      });
      if (error) throw error;
      const callsInWindow = data as number;
      return { callsInWindow, budget: dailyBudget, exhausted: callsInWindow > dailyBudget };
    } catch (err) {
      logger.warn({ provider, model, error: err instanceof Error ? err.message : String(err) }, "Shared provider-budget RPC call failed — falling back to in-process budget for this call.");
      this.fallback.recordCall();
      const status = this.fallback.status();
      return { callsInWindow: status.callsInWindow, budget: status.budget, exhausted: this.fallback.isExhausted() };
    }
  }
}
