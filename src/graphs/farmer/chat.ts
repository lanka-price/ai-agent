import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { DynamicStructuredTool } from "@langchain/core/tools";
import type { BindableChatModel } from "../../models/providers/base.js";
import { ProviderCallBudget } from "../../models/provider-budget.js";
import { isModelTransportFailure, isProviderQuotaExhaustion, StructuredOutputFailureError } from "../../models/structured-output.js";
import type { FarmerMessage, FarmerToolSpec, ModelDecision, ToolCallingChat } from "./types.js";

function toLangChain(messages: FarmerMessage[]) {
  return messages.map((message) => {
    if (message.role === "system") return new SystemMessage(message.content);
    if (message.role === "user") return new HumanMessage(message.content);
    if (message.role === "tool") return new ToolMessage({ content: message.content, tool_call_id: message.toolCallId });
    return new AIMessage({
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({ id: call.id, name: call.name, args: call.args, type: "tool_call" as const })),
    });
  });
}

export class LangChainToolChat implements ToolCallingChat {
  constructor(private readonly model: BindableChatModel, private readonly budget: ProviderCallBudget) {}

  async decide(input: { messages: FarmerMessage[]; tools: FarmerToolSpec[] }): Promise<ModelDecision> {
    if (this.budget.isExhausted()) {
      throw new StructuredOutputFailureError("Provider call budget is exhausted.", "AI_CAPACITY_TEMPORARILY_UNAVAILABLE");
    }
    this.budget.recordCall();
    const bound = input.tools.length ? this.model.bindTools(input.tools.map((spec) => new DynamicStructuredTool({
      name: spec.name,
      description: spec.description,
      schema: spec.schema,
      func: async () => {
        throw new Error("Tools are executed by the farmer graph, not by the model client.");
      },
    }))) : this.model;
    try {
      const response = await bound.invoke(toLangChain(input.messages)) as {
        content?: unknown;
        tool_calls?: Array<{ id?: string; name: string; args?: Record<string, unknown> }>;
        usage_metadata?: { input_tokens?: number; output_tokens?: number };
      };
      this.budget.recordOutcome("succeeded");
      const text = typeof response.content === "string" ? response.content : "";
      const toolCalls = (response.tool_calls ?? []).filter((call) => call.name).map((call, index) => ({
        id: call.id || `call_${index}_${call.name}`,
        name: call.name,
        args: call.args ?? {},
      }));
      return {
        text,
        toolCalls,
        inputTokens: response.usage_metadata?.input_tokens,
        outputTokens: response.usage_metadata?.output_tokens,
      };
    } catch (error) {
      this.budget.recordOutcome("failed");
      if (isProviderQuotaExhaustion(error)) {
        this.budget.recordProviderQuotaExhausted();
        throw new StructuredOutputFailureError("The language model quota is exhausted.", "AI_CAPACITY_TEMPORARILY_UNAVAILABLE");
      }
      if (isModelTransportFailure(error)) {
        throw new StructuredOutputFailureError("The language model service is unavailable.", "MODEL_UNAVAILABLE");
      }
      throw error;
    }
  }
}
