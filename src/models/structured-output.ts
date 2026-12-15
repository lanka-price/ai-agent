import { z } from "zod";
import { providerCallBudget, ProviderCallBudget } from "./provider-budget.js";

/** Declares what a model provider actually supports, so callers can fail explicitly rather than guess. */
export interface ModelCapabilities {
  structuredOutput: boolean;
  vision: boolean;
  toolCalling: boolean;
  streaming: boolean;
}

export class StructuredOutputFailureError extends Error {
  public readonly code: "STRUCTURED_OUTPUT_FAILURE" | "MODEL_UNAVAILABLE" | "AI_CAPACITY_TEMPORARILY_UNAVAILABLE";
  constructor(
    message: string,
    code: "STRUCTURED_OUTPUT_FAILURE" | "MODEL_UNAVAILABLE" | "AI_CAPACITY_TEMPORARILY_UNAVAILABLE" = "STRUCTURED_OUTPUT_FAILURE"
  ) {
    super(message);
    this.name = "StructuredOutputFailureError";
    this.code = code;
  }
}

export function isModelTransportFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const kind = error.constructor.name;
  return kind === "APIConnectionError" || kind === "APIConnectionTimeoutError" || kind === "InternalServerError";
}

/**
 * Distinguishes a PERMANENT schema/model incompatibility (retrying with the identical schema will
 * fail identically — e.g. Gemini's proto-based response_schema converter rejecting a construct it
 * cannot represent, see docs/crop-gemini-schema-diagnostic.md) from a TRANSIENT failure (the model
 * returned malformed/truncated JSON for an otherwise-valid schema, which a retry can reasonably
 * recover from).
 */
function isPermanentSchemaIncompatibility(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes("response_schema") ||
    message.includes("Proto field is not repeating") ||
    message.includes("Invalid JSON payload received")
  );
}

/** A real, provider-reported daily/rate quota exhaustion — retrying will not help within this window. */
export function isProviderQuotaExhaustion(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const status = typeof err === "object" && err !== null && "status" in err ? err.status : undefined;
  return (
    status === 402 || status === 429 || message.includes("429") ||
    /insufficient (?:balance|quota)/i.test(message) ||
    message.includes("Quota exceeded") ||
    message.includes("RESOURCE_EXHAUSTED") ||
    message.includes("Too Many Requests")
  );
}

interface StructuredModel<Output> {
  invoke(input: unknown): Promise<Output>;
}

/**
 * Invokes a structured-output model call with bounded retry, gated by the provider budget circuit
 * breaker (see provider-budget.ts). Never retries a permanent schema/model incompatibility or a
 * real provider quota exhaustion (429) — both fail the same way every time within the window and
 * retrying only wastes calls/latency. Only a transient malformed-output failure is retried, up to
 * `maxRetries` times. On exhaustion, throws a typed StructuredOutputFailureError rather than
 * letting a raw provider exception (or, worse, a silent fallback to a fake result) reach the caller.
 */
export async function invokeStructuredWithRetry<T>(
  model: StructuredModel<T>,
  input: unknown,
  options: { maxRetries?: number; taskName: string; budget?: ProviderCallBudget }
): Promise<T> {
  const budget = options.budget ?? providerCallBudget;
  if (budget.isExhausted()) {
    throw new StructuredOutputFailureError(
      `${options.taskName}: provider call budget exhausted for this window — refusing to attempt a doomed call.`,
      "AI_CAPACITY_TEMPORARILY_UNAVAILABLE"
    );
  }

  const maxRetries = options.maxRetries ?? 1;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      budget.recordCall();
      const result = await model.invoke(input);
      budget.recordOutcome("succeeded");
      return result;
    } catch (err) {
      budget.recordOutcome("failed");
      lastError = err;
      if (isProviderQuotaExhaustion(err)) {
        budget.recordProviderQuotaExhausted();
        throw new StructuredOutputFailureError(
          `${options.taskName}: provider quota exhausted (not retried): ${err instanceof Error ? err.message : String(err)}`,
          "AI_CAPACITY_TEMPORARILY_UNAVAILABLE"
        );
      }
      if (isModelTransportFailure(err)) {
        throw new StructuredOutputFailureError(`${options.taskName}: model service unavailable.`, "MODEL_UNAVAILABLE");
      }
      if (isPermanentSchemaIncompatibility(err)) {
        throw new StructuredOutputFailureError(
          `${options.taskName}: model rejected the structured-output schema (permanent, not retried): ${err instanceof Error ? err.message : String(err)}`,
          "STRUCTURED_OUTPUT_FAILURE"
        );
      }
      if (attempt < maxRetries) continue;
    }
  }
  throw new StructuredOutputFailureError(
    `${options.taskName}: model output failed structured-output parsing after ${maxRetries + 1} attempt(s): ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    "STRUCTURED_OUTPUT_FAILURE"
  );
}

/** Re-exported for call sites that only need the zod-parse step separated from the retry wrapper. */
export function parseOrFail<T>(schema: z.ZodType<T>, value: unknown, taskName: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new StructuredOutputFailureError(`${taskName}: model output failed domain validation: ${result.error.message}`);
  }
  return result.data;
}
