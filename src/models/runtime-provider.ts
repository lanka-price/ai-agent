import { config } from "../config/index.js";
import { IModelProvider, TestModelProvider } from "./provider.js";
import { GeminiModelProvider } from "./providers/gemini.js";
import { OpenAIModelProvider } from "./providers/openai.js";
import { DeepSeekModelProvider } from "./providers/deepseek.js";

/** Kept for backward compatibility — some comments/docs reference this name from before the
 *  provider split. Use GeminiModelProvider directly for new code. */
export { GeminiModelProvider as LangChainAgriModelProvider } from "./providers/gemini.js";

export class ModelProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelProviderUnavailableError";
  }
}

export type SupportedModelProvider = "google" | "deepseek" | "openai";

/**
 * Pure selection logic, deliberately separated from `config` so it can be unit-tested with plain
 * object literals instead of mutating `process.env` — this codebase's real `.env` always has
 * multiple provider keys present at once (Gemini, DeepSeek, OpenAI), and `dotenv.config()`
 * reloads deleted env vars straight back from the file on every fresh module evaluation, which
 * makes env-mutation-based testing of provider selection unreliable in this environment. This
 * function takes an explicit input instead, so tests can assert on selection logic directly.
 *
 * Never silently falls back between explicitly-configured providers: if `modelProvider` names a
 * specific provider, that provider is either used or the caller gets a typed unavailability error
 * — it is never silently swapped for a different provider whose key happens to also be present.
 */
export function selectModelProvider(input: {
  modelProvider?: SupportedModelProvider;
  geminiApiKey?: string;
  deepseekApiKey?: string;
  openaiApiKey?: string;
}): SupportedModelProvider | undefined {
  if (input.modelProvider) return input.modelProvider;
  if (input.geminiApiKey) return "google";
  if (input.deepseekApiKey) return "deepseek";
  if (input.openaiApiKey) return "openai";
  return undefined;
}

export function createModelProvider(): IModelProvider {
  // NODE_ENV=test uses the TEST MODEL PROVIDER (deterministic rule engine, not a real LLM) — see
  // its doc comment in provider.ts. Real model behavior is only exercised by npm run eval and the
  // live-model integration suite (tests/model-integration, gated by RUN_LIVE_MODEL_TESTS=true).
  // Production never silently falls back to the deterministic provider: if no real provider can
  // be constructed (missing config/API key) or an unknown MODEL_PROVIDER is configured, this
  // throws a typed ModelProviderUnavailableError rather than serving fabricated deterministic
  // output or silently switching to a different provider than the one configured.
  if (config.nodeEnv === "test") return new TestModelProvider();

  const provider = selectModelProvider(config);
  switch (provider) {
    case "google":
      return new GeminiModelProvider();
    case "deepseek":
      return new DeepSeekModelProvider();
    case "openai":
      return new OpenAIModelProvider();
    default:
      throw new ModelProviderUnavailableError(
        "No usable MODEL_PROVIDER is configured (expected one of: google, deepseek, openai, with a matching API key)."
      );
  }
}
