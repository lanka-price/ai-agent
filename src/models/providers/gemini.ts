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

  constructor() {
    super();
    if (!config.geminiApiKey) throw new Error("GEMINI_API_KEY is required for MODEL_PROVIDER=google.");
    this.fastModelName = config.fastModel ?? "gemini-3.6-flash";
    this.strongModelName = config.strongModel ?? "gemini-3.6-flash";
    this.fast = new ChatGoogleGenerativeAI({ apiKey: config.geminiApiKey, model: this.fastModelName, temperature: 0 }) as StructuredChatModel;
    this.strong = new ChatGoogleGenerativeAI({ apiKey: config.geminiApiKey, model: this.strongModelName, temperature: 0 }) as StructuredChatModel;
    this.budget = getProviderCallBudget(this.providerName, this.fastModelName);
  }
}
