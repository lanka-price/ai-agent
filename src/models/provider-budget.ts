import { bumpUsage } from "../admin/usage.js";
import { config } from "../config/index.js";

/**
 * Provider budget circuit breaker (see docs/public-ai-access.md, "Provider Budget Protection").
 *
 * Gemini's free-tier quota (measured directly: 20 requests/day) is a real, hard bottleneck for
 * Lanka Price — not the app's own rate limiter. Retrying a 429 daily-quota failure wastes a call
 * for nothing (the quota does not refill on a short backoff) and a doomed call still costs latency.
 * This module tracks approximate call volume in-process, PER PROVIDER, and opens the circuit
 * before the app even attempts a call once it's confident the provider will reject it.
 *
 * Provider-aware by design: Gemini's free-tier 20/day assumption must never be silently carried
 * over to a different provider (e.g. DeepSeek, which has no daily request cap — only concurrent-
 * request limits, per its own documentation — and needs its own, much higher, operational budget).
 * Each provider gets its own independent breaker instance, keyed by provider name.
 *
 * SINGLE_INSTANCE_ONLY, like the HTTP rate limiter — this is an in-process counter, not a shared
 * store. Acceptable for the current single-instance deployment; revisit before horizontal scaling.
 */
export class ProviderCallBudget {
  private windowStart = Date.now();
  private callsInWindow = 0;
  private lastRequest?: { status: "succeeded" | "failed"; at: string };
  private readonly windowMs = 24 * 60 * 60 * 1000;

  constructor(private readonly provider: string, private readonly model: string, private readonly dailyBudget: number) {}

  private rollWindowIfNeeded(): void {
    if (Date.now() - this.windowStart >= this.windowMs) {
      this.windowStart = Date.now();
      this.callsInWindow = 0;
    }
  }

  /** True once the tracked call count has reached the configured daily budget for this provider. */
  public isExhausted(): boolean {
    this.rollWindowIfNeeded();
    return this.callsInWindow >= this.dailyBudget;
  }

  public recordCall(): void {
    this.rollWindowIfNeeded();
    this.callsInWindow += 1;
    bumpUsage(this.provider, "calls");
  }

  public recordOutcome(status: "succeeded" | "failed"): void {
    this.lastRequest = { status, at: new Date().toISOString() };
    if (status === "failed") bumpUsage(this.provider, "errors");
  }

  public lastOutcome() {
    return this.lastRequest;
  }

  /** Records a real provider-reported quota exhaustion (429) — snaps the breaker fully open
   *  immediately, regardless of the local counter, since the provider is the source of truth. */
  public recordProviderQuotaExhausted(): void {
    this.rollWindowIfNeeded();
    this.callsInWindow = this.dailyBudget;
  }

  public status(): { provider: string; model: string; callsInWindow: number; budget: number; windowResetAt: string } {
    this.rollWindowIfNeeded();
    return {
      provider: this.provider,
      model: this.model,
      callsInWindow: this.callsInWindow,
      budget: this.dailyBudget,
      windowResetAt: new Date(this.windowStart + this.windowMs).toISOString(),
    };
  }

  /** Test-only: resets the window. Never called from production code. */
  public resetForTests(): void {
    this.windowStart = Date.now();
    this.callsInWindow = 0;
    this.lastRequest = undefined;
  }
}

const budgetsByProvider = new Map<string, ProviderCallBudget>();

function dailyBudgetFor(provider: string): number {
  if (provider === "deepseek") return config.deepseekDailyModelCallBudget;
  return config.assumedDailyModelCallBudget;
}

/** Returns (creating if needed) the single breaker instance for a given provider+model pair. */
export function getProviderCallBudget(provider: string, model: string): ProviderCallBudget {
  const key = `${provider}:${model}`;
  let budget = budgetsByProvider.get(key);
  if (!budget) {
    budget = new ProviderCallBudget(provider, model, dailyBudgetFor(provider));
    budgetsByProvider.set(key, budget);
  }
  return budget;
}

/**
 * Backward-compatible default budget for callers that don't specify a provider (e.g. existing
 * unit tests, or code paths not yet migrated to pass an explicit budget). Uses the Gemini
 * free-tier assumption, matching this module's original single-provider behavior.
 */
export const providerCallBudget = getProviderCallBudget("gemini", "gemini-3.6-flash");
