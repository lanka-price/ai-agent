import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { config } from "../../config/index.js";
import { getProviderCallBudget, ProviderCallBudget } from "../provider-budget.js";
import { ModelCapabilities } from "../structured-output.js";
import { LangChainStructuredModelProvider, StructuredChatModel } from "./base.js";

export class GeminiModelProvider extends LangChainStructuredModelProvider {
  public readonly providerName = "gemini";
  public readonly fastModelName: string;
  public readonly strongModelName: string;
  public readonly capabilities: ModelCapabilities = { structuredOutput: true, vision: false, toolCalling: true, streaming: true };
  protected readonly fast: StructuredChatModel;
  protected readonly strong: StructuredChatModel;
  protected readonly budget: ProviderCallBudget;
  private readonly rawFast: ChatGoogleGenerativeAI;

  constructor() {
    super();
    if (!config.geminiApiKey) throw new Error("GEMINI_API_KEY is required for MODEL_PROVIDER=google.");
    this.fastModelName = config.fastModel ?? "gemini-3.6-flash";
    this.strongModelName = config.strongModel ?? "gemini-3.6-flash";
    // maxRetries 0: a daily-quota 429 does not recover on a short backoff. LangChain's default
    // of 6 retries spends about a minute before the farmer sees anything.
    const modelOptions = { apiKey: config.geminiApiKey, temperature: 0, maxRetries: 0 };
    this.rawFast = new ChatGoogleGenerativeAI({ ...modelOptions, model: this.fastModelName });
    this.fast = this.rawFast as StructuredChatModel;
    this.strong = new ChatGoogleGenerativeAI({ ...modelOptions, model: this.strongModelName }) as StructuredChatModel;
    this.budget = getProviderCallBudget(this.providerName, this.fastModelName);
  }

  public toolCallingModel(): ChatGoogleGenerativeAI {
    return this.rawFast;
  }
}
