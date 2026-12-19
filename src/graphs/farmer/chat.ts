import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { DynamicStructuredTool } from "@langchain/core/tools";
import type { BindableChatModel } from "../../models/providers/base.js";
import { ProviderCallBudget } from "../../models/provider-budget.js";
import { isModelTransportFailure, isProviderQuotaExhaustion, StructuredOutputFailureError } from "../../models/structured-output.js";
import { logger } from "../../observability/logger.js";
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

/**
 * The arguments of a tool call the client could not parse. A long answer sometimes arrives as a complete
 * JSON object followed by one or two stray closing brackets; that is repaired here instead of losing the
 * answer. Anything else, such as an object cut off before its end, stays unparsed.
 */
export function repairToolCallArgs(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "string") return undefined;
  const object = (text: string): Record<string, unknown> | undefined => {
    try {
      const parsed = JSON.parse(text) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
    } catch {
      return undefined;
    }
  };
  let repaired = object(raw);
  for (let end = raw.length - 1; !repaired && end > 0 && (raw[end] === "}" || raw[end] === "]"); end -= 1) {
    repaired = object(raw.slice(0, end));
  }
  return repaired;
}

export class LangChainToolChat implements ToolCallingChat {
  constructor(private readonly model: BindableChatModel, private readonly budget: ProviderCallBudget) {}

  async decide(input: { messages: FarmerMessage[]; tools: FarmerToolSpec[]; requestId?: string }): Promise<ModelDecision> {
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
        /** Calls whose arguments did not arrive as complete JSON, usually an answer cut off at the length limit. */
        invalid_tool_calls?: Array<{ id?: string; name?: string; args?: unknown; error?: unknown }>;
        response_metadata?: { finish_reason?: string };
        usage_metadata?: { input_tokens?: number; output_tokens?: number };
      };
      this.budget.recordOutcome("succeeded");
      const text = typeof response.content === "string" ? response.content : "";
      const toolCalls = (response.tool_calls ?? []).filter((call) => call.name).map((call, index) => ({
        id: call.id || `call_${index}_${call.name}`,
        name: call.name,
        args: call.args ?? {},
      }));
      const unparsed = (response.invalid_tool_calls ?? []).filter(
        (call): call is { id?: string; name: string; args?: unknown; error?: unknown } => Boolean(call.name),
      );
      let repaired = 0;
      for (const [index, call] of unparsed.entries()) {
        const args = repairToolCallArgs(call.args);
        if (args) repaired += 1;
        // A call that could not be repaired goes on with no arguments under a marked id, so the model is told and sends it again shorter.
        toolCalls.push(args
          ? { id: call.id || `repaired_${index}_${call.name}`, name: call.name, args }
          : { id: `incomplete_${index}_${call.name}`, name: call.name, args: {} });
      }
      if (repaired) logger.info({ requestId: input.requestId, repaired }, "Repaired the arguments of a tool call");
      if (!text.trim() && !toolCalls.length) {
        logger.warn({
          finishReason: response.response_metadata?.finish_reason,
          contentType: typeof response.content,
          outputTokens: response.usage_metadata?.output_tokens,
          rejected: unparsed.map((call) => ({ tool: call.name, argumentLength: String(call.args).length })),
        }, "Model returned neither text nor a usable tool call");
      }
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
