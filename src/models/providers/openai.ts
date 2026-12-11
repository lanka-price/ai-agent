import { ChatOpenAI } from "@langchain/openai";
import { config } from "../../config/index.js";
import { getProviderCallBudget, ProviderCallBudget } from "../provider-budget.js";
import { ModelCapabilities } from "../structured-output.js";
import { LangChainStructuredModelProvider, StructuredChatModel } from "./base.js";
import { OpenAICompatStructuredModel } from "./openai-compat.js";

export class OpenAIModelProvider extends LangChainStructuredModelProvider {
  public readonly providerName = "openai";
  public readonly fastModelName: string;
  public readonly strongModelName: string;
  public readonly capabilities: ModelCapabilities = { structuredOutput: true, vision: false, toolCalling: true, streaming: true };
  protected readonly fast: StructuredChatModel;
  protected readonly strong: StructuredChatModel;
  protected readonly budget: ProviderCallBudget;

  constructor() {
    super();
    if (!config.openaiApiKey) throw new Error("OPENAI_API_KEY is required for MODEL_PROVIDER=openai.");
    this.fastModelName = config.fastModel ?? "gpt-4.1-mini";
    this.strongModelName = config.strongModel ?? "gpt-4.1";
    this.fast = new OpenAICompatStructuredModel(new ChatOpenAI({ apiKey: config.openaiApiKey, model: this.fastModelName, temperature: 0 }));
    this.strong = new OpenAICompatStructuredModel(new ChatOpenAI({ apiKey: config.openaiApiKey, model: this.strongModelName, temperature: 0 }));
    this.budget = getProviderCallBudget(this.providerName, this.fastModelName);
  }
}
