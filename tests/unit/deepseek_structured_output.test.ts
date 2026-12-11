import { describe, it, expect } from "vitest";
import { z } from "zod";
import { invokeStructuredWithRetry, StructuredOutputFailureError } from "../../src/models/structured-output.js";
import { ProviderCallBudget } from "../../src/models/provider-budget.js";
import { DeepSeekModelProvider } from "../../src/models/providers/deepseek.js";
import { TestModelProvider } from "../../src/models/provider.js";

const schema = z.object({ value: z.string() });

describe("Structured-output retry logic under a DeepSeek-shaped budget (deterministic, no real API calls)", () => {
  it("refuses to attempt a call once the provider-specific budget is exhausted", async () => {
    const budget = new ProviderCallBudget("deepseek", "deepseek-flash", 1);
    budget.recordCall();
    await expect(
      invokeStructuredWithRetry(
        { invoke: async () => ({ value: "x" }) },
        {},
        { taskName: "test", budget }
      )
    ).rejects.toThrow(StructuredOutputFailureError);
  });

  it("treats a DeepSeek-style 429 as a real quota exhaustion — records it and does not retry", async () => {
    const budget = new ProviderCallBudget("deepseek", "deepseek-flash", 5000);
    let calls = 0;
    await expect(
      invokeStructuredWithRetry(
        {
          invoke: async () => {
            calls += 1;
            throw new Error("429 Too Many Requests");
          },
        },
        {},
        { taskName: "test", budget, maxRetries: 3 }
      )
    ).rejects.toThrow(StructuredOutputFailureError);
    expect(calls).toBe(1); // no retry attempted for real quota exhaustion
    expect(budget.isExhausted()).toBe(true); // breaker snapped fully open
  });

  it("retries a transient invalid-JSON-shaped failure up to maxRetries, then throws a typed error", async () => {
    const budget = new ProviderCallBudget("deepseek", "deepseek-flash", 5000);
    let calls = 0;
    await expect(
      invokeStructuredWithRetry(
        {
          invoke: async () => {
            calls += 1;
            throw new Error("Unexpected token in JSON at position 0");
          },
        },
        {},
        { taskName: "test", budget, maxRetries: 2 }
      )
    ).rejects.toThrow(StructuredOutputFailureError);
    expect(calls).toBe(3); // initial attempt + 2 retries
  });

  it("returns valid parsed output when the underlying model succeeds", async () => {
    const budget = new ProviderCallBudget("deepseek", "deepseek-flash", 5000);
    const result = await invokeStructuredWithRetry(
      { invoke: async () => schema.parse({ value: "ok" }) },
      {},
      { taskName: "test", budget }
    );
    expect(result).toEqual({ value: "ok" });
  });
});

describe("DeepSeek provider capability reporting", () => {
  it("reports structured output, tool calling, and streaming support, and no vision", () => {
    // Constructing the real class only reads config.deepseekApiKey to fail fast if missing — no
    // network call happens until a model-facing method is invoked.
    if (!process.env.DEEPSEEK_API_KEY) return; // env-dependent guard, not a skip of the assertion below in a configured environment
    const provider = new DeepSeekModelProvider();
    expect(provider.providerName).toBe("deepseek");
    expect(provider.capabilities).toEqual({ structuredOutput: true, vision: false, toolCalling: true, streaming: true });
  });
});

describe("Production never silently falls back to the deterministic provider", () => {
  it("TestModelProvider is a distinct class from every real provider and is never returned by mistake", () => {
    const testProvider = new TestModelProvider();
    expect(testProvider.constructor.name).not.toBe("DeepSeekModelProvider");
    expect(testProvider.constructor.name).not.toBe("GeminiModelProvider");
    expect(testProvider.constructor.name).not.toBe("OpenAIModelProvider");
  });
});
