import { ChatOpenAI } from "@langchain/openai";
import { config } from "../../config/index.js";
import { getProviderCallBudget, ProviderCallBudget } from "../provider-budget.js";
import { ModelCapabilities } from "../structured-output.js";
import { LangChainStructuredModelProvider, StructuredChatModel } from "./base.js";
import { OpenAICompatStructuredModel } from "./openai-compat.js";

/**
 * DeepSeek's chat API is OpenAI-compatible (https://api-docs.deepseek.com) — confirmed by direct
 * live probing against the real API in this session, not assumed:
 *   - POST https://api.deepseek.com/chat/completions accepts standard OpenAI chat-completions
 *     request bodies and returns standard OpenAI-shaped responses.
 *   - Forced tool-calling (`tools` + `tool_choice: {type:"function", function:{name:...}}`), the
 *     same mechanism LangChain's ChatOpenAI.withStructuredOutput() uses by default, returns valid
 *     structured JSON in `tool_calls[0].function.arguments`. No custom JSON-parsing adapter is
 *     needed — the existing LangChain abstraction (LangChainStructuredModelProvider) works as-is.
 *   - There is no dedicated `@langchain/deepseek` LangChain package; the documented, supported
 *     integration path is exactly this — ChatOpenAI with a custom baseURL.
 *
 * As of 2026-09 (verified against current DeepSeek API documentation, not guessed): the only
 * current model is `deepseek-flash` (DeepSeek-V4.1-Flash). Its predecessor `deepseek-v4-pro` is
 * being sunset 2026-09-14 — two days after this integration was written — so it is deliberately
 * not used here, even though it was listed as "still available" at the time.
 *
 * Thinking mode: deepseek-flash has "thinking mode" (extended chain-of-thought reasoning) ENABLED
 * BY DEFAULT at "high" effort — confirmed live: an un-flagged call returned an empty `content` and
 * a populated `reasoning_content`, consuming the entire token budget on reasoning before ever
 * producing an answer.
 *
 * Thinking mode is disabled on BOTH the fast and strong clients, not just the fast one. The
 * original design left it enabled on the strong client for harder reasoning tasks, but a live
 * contract smoke test (all 7 model-facing operations, see tests/model-integration/
 * deepseek-contract-check.ts) proved that assumption wrong: every operation that uses `strong`
 * (planTasks, generateHypotheses, generateCandidateQuestions, synthesizeResearch) failed with
 * `400 Thinking mode does not support this tool_choice` — DeepSeek's thinking mode is incompatible
 * with the forced tool-calling (`tool_choice: {type:"function",...}`) that every one of this
 * codebase's structured-output calls requires (see openai-compat.ts). Since structured, schema-
 * valid output is a hard requirement for every model-facing operation here, thinking mode cannot
 * be used at all under the current structured-output mechanism — it is disabled on both clients.
 * Per DeepSeek's own documentation, thinking mode does not support `temperature` either way, so it
 * remains omitted on both clients regardless.
 */
export class DeepSeekModelProvider extends LangChainStructuredModelProvider {
  public readonly providerName = "deepseek";
  public readonly fastModelName: string;
  public readonly strongModelName: string;
  public readonly capabilities: ModelCapabilities = { structuredOutput: true, vision: false, toolCalling: true, streaming: true };
  protected readonly fast: StructuredChatModel;
  protected readonly strong: StructuredChatModel;
  protected readonly budget: ProviderCallBudget;
  private readonly rawFast: ChatOpenAI;

  constructor() {
    super();
    if (!config.deepseekApiKey) throw new Error("DEEPSEEK_API_KEY is required for MODEL_PROVIDER=deepseek.");
    this.fastModelName = config.fastModel ?? "deepseek-flash";
    this.strongModelName = config.strongModel ?? "deepseek-flash";
    this.rawFast = new ChatOpenAI({
      apiKey: config.deepseekApiKey,
      model: this.fastModelName,
      temperature: 0,
      maxRetries: 0,
      timeout: 20_000,
      configuration: { baseURL: config.deepseekBaseUrl },
      modelKwargs: { thinking: { type: "disabled" } },
    });
    this.fast = new OpenAICompatStructuredModel(this.rawFast);
    this.strong = new OpenAICompatStructuredModel(
      new ChatOpenAI({
        apiKey: config.deepseekApiKey,
        model: this.strongModelName,
        maxRetries: 0,
        timeout: 20_000,
        configuration: { baseURL: config.deepseekBaseUrl },
        // Thinking mode disabled — incompatible with forced tool_choice, confirmed live (see the
        // class doc comment above). Temperature intentionally omitted (unsupported either way).
        modelKwargs: { thinking: { type: "disabled" } },
      })
    );
    this.budget = getProviderCallBudget(this.providerName, this.fastModelName);
  }

  public toolCallingModel(): ChatOpenAI {
    return this.rawFast;
  }
}
