import { describe, it, expect } from "vitest";
import { selectModelProvider } from "../../src/models/runtime-provider.js";

/**
 * Provider-selection logic, tested via the pure `selectModelProvider()` function rather than by
 * mutating `process.env` and re-importing `createModelProvider()`. This codebase's real `.env`
 * has Gemini, DeepSeek, and OpenAI keys all present simultaneously, and `dotenv.config()` reloads
 * a deleted env var straight back from the file on every fresh module evaluation — env mutation
 * cannot reliably simulate "provider X is unconfigured" in this environment. `selectModelProvider`
 * takes explicit input instead, so this is fully deterministic.
 *
 * Real DeepSeek API calls are exercised separately by
 * tests/model-integration/deepseek-contract-check.ts (gated by RUN_LIVE_MODEL_TESTS=true) — kept
 * apart from this deterministic suite, per the standing rule not to conflate the two.
 */
describe("Model provider selection logic", () => {
  it("uses the explicitly configured provider even when other providers' keys are also present", () => {
    expect(selectModelProvider({ modelProvider: "deepseek", geminiApiKey: "g", deepseekApiKey: "d", openaiApiKey: "o" })).toBe("deepseek");
    expect(selectModelProvider({ modelProvider: "google", geminiApiKey: "g", deepseekApiKey: "d" })).toBe("google");
  });

  it("never silently substitutes a different provider than the one explicitly configured", () => {
    // MODEL_PROVIDER=deepseek is returned as-is even with no deepseekApiKey present here — it is
    // createModelProvider()'s job (not selectModelProvider's) to then fail with a typed error
    // rather than fall back to Gemini just because that key happens to be present too.
    expect(selectModelProvider({ modelProvider: "deepseek", geminiApiKey: "g" })).toBe("deepseek");
  });

  it("falls back to auto-detection in a fixed priority order only when no provider is explicitly configured", () => {
    expect(selectModelProvider({ geminiApiKey: "g", deepseekApiKey: "d", openaiApiKey: "o" })).toBe("google");
    expect(selectModelProvider({ deepseekApiKey: "d", openaiApiKey: "o" })).toBe("deepseek");
    expect(selectModelProvider({ openaiApiKey: "o" })).toBe("openai");
  });

  it("returns undefined when nothing is configured at all", () => {
    expect(selectModelProvider({})).toBeUndefined();
  });
});
