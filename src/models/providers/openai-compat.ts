import { z } from "zod";
import { ChatOpenAI } from "@langchain/openai";
import { StructuredChatModel } from "./base.js";

/**
 * Adapter for any OpenAI-compatible chat model (OpenAI itself, DeepSeek) used as a
 * `StructuredChatModel`. Forces LangChain's `withStructuredOutput()` to use the classic
 * function/tool-calling method rather than its default `jsonSchema` (OpenAI "strict" structured
 * outputs) method.
 *
 * Verified live against DeepSeek (2026-09): a domain schema with `.optional()` fields (e.g.
 * `IntentUnderstandingResultSchema.entities.timeRange.start`) fails under the `jsonSchema` method
 * with "uses `.optional()` without `.nullable()` which is not supported by the API" — OpenAI's
 * strict json_schema mode requires every property to be listed as required (nullable-if-absent),
 * which none of this codebase's domain schemas are written to do, and Gemini's function-calling
 * structured output never required. Rather than weaken every domain schema to satisfy one
 * provider's strictest mode, this adapter keeps all OpenAI-compatible providers on the
 * function-calling method — the same mechanism confirmed live to return valid structured JSON via
 * forced tool-calling (`tool_choice: {type:"function",...}`) against the real DeepSeek API, and the
 * default method LangChain already used for Gemini and for older OpenAI models.
 */
export class OpenAICompatStructuredModel implements StructuredChatModel {
  constructor(private readonly model: ChatOpenAI) {}

  withStructuredOutput<T>(schema: z.ZodType<T>): { invoke(input: unknown): Promise<T> } {
    return this.model.withStructuredOutput(schema, { method: "functionCalling" }) as {
      invoke(input: unknown): Promise<T>;
    };
  }
}
