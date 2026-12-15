import { describe, it, expect, beforeEach, vi } from "vitest";
import { invokeStructuredWithRetry, StructuredOutputFailureError } from "../../src/models/structured-output.js";
import { providerCallBudget } from "../../src/models/provider-budget.js";

describe("Provider budget circuit breaker + 429 no-retry policy", () => {
  beforeEach(() => {
    providerCallBudget.resetForTests();
  });

  it("does not retry a real provider quota exhaustion (429) — fails fast on the first attempt", async () => {
    let calls = 0;
    const model = {
      invoke: vi.fn(async () => {
        calls += 1;
        throw new Error("[GoogleGenerativeAI Error]: [429 Too Many Requests] Quota exceeded for metric: generate_content_free_tier_requests, limit: 20");
      }),
    };

    await expect(invokeStructuredWithRetry(model, {}, { taskName: "testTask", maxRetries: 1 })).rejects.toThrow(StructuredOutputFailureError);
    // Exactly one real attempt — a 429 must never be retried (retrying a daily quota failure wastes
    // a call for nothing, see docs/public-ai-access.md).
    expect(calls).toBe(1);
  });

  it("still retries a transient malformed-output failure up to maxRetries", async () => {
    let calls = 0;
    const model = {
      invoke: vi.fn(async () => {
        calls += 1;
        if (calls === 1) throw new Error("Unexpected token in JSON at position 0");
        return { ok: true };
      }),
    };

    const result = await invokeStructuredWithRetry(model, {}, { taskName: "testTask", maxRetries: 1 });
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("reports a provider connection failure without making another model call", async () => {
    class APIConnectionError extends Error {}
    const model = { invoke: vi.fn().mockRejectedValue(new APIConnectionError("Connection error.")) };

    await expect(invokeStructuredWithRetry(model, {}, { taskName: "testTask", maxRetries: 1 }))
      .rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    expect(model.invoke).toHaveBeenCalledTimes(1);
  });

  it("does not retry a permanent schema incompatibility", async () => {
    let calls = 0;
    const model = {
      invoke: vi.fn(async () => {
        calls += 1;
        throw new Error("Invalid JSON payload received. Unknown name \"type\" at 'generation_config.response_schema...'");
      }),
    };

    await expect(invokeStructuredWithRetry(model, {}, { taskName: "testTask", maxRetries: 1 })).rejects.toThrow(StructuredOutputFailureError);
    expect(calls).toBe(1);
  });

  it("opens the circuit and refuses to attempt a call once the budget is already exhausted", async () => {
    providerCallBudget.recordProviderQuotaExhausted();
    let calls = 0;
    const model = { invoke: vi.fn(async () => { calls += 1; return { ok: true }; }) };

    await expect(invokeStructuredWithRetry(model, {}, { taskName: "testTask" })).rejects.toMatchObject({
      code: "AI_CAPACITY_TEMPORARILY_UNAVAILABLE",
    });
    // The call was never even attempted — the breaker fails fast before touching the network.
    expect(calls).toBe(0);
  });
});
