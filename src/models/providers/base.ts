import { z } from "zod";
import { Hypothesis, HypothesisSchema } from "../../schemas/hypothesis.js";
import { IntentUnderstandingResult, IntentUnderstandingResultSchema } from "../../schemas/intent.js";
import { ObservationExtractionResult } from "../../schemas/observation.js";
import { TaskPlan, TaskPlanSchema } from "../../schemas/state.js";
import { IModelProvider } from "../provider.js";
import { GeminiObservationExtractionDtoSchema, mapObservationExtractionDto } from "../dto/observation-dto.js";
import { invokeStructuredWithRetry, ModelCapabilities } from "../structured-output.js";
import { ProviderCallBudget } from "../provider-budget.js";

export const QuestionsSchema = z.object({ questions: z.array(z.object({
  id: z.string(), text: z.string(), language: z.enum(["si", "ta", "en"]), options: z.array(z.string()).optional(),
  discriminatesBetween: z.array(z.string()), expectedInformationGain: z.number().min(0).max(1),
  diagnosticImportance: z.number().min(0).max(1), safetyImportance: z.number().min(0).max(1), userEffort: z.number().min(0).max(1),
})) });
export const ResearchSynthesisSchema = z.object({ summary: z.string(), keyFindings: z.array(z.string()), draftClaims: z.array(z.object({ claimText: z.string(), claimType: z.string() })) });

export interface StructuredChatModel {
  withStructuredOutput<T>(schema: z.ZodType<T>): { invoke(input: unknown): Promise<T> };
}

/** The raw chat model, with provider tool-calling. The farmer loop binds tools itself. */
export interface BindableChatModel {
  invoke(input: unknown): Promise<unknown>;
  bindTools(tools: unknown[]): { invoke(input: unknown): Promise<unknown> };
}

/**
 * Shared LangChain-based structured-output logic, independent of which provider backs `fast`/
 * `strong`. Every real provider (Gemini, OpenAI, DeepSeek) implements the same seven model-facing
 * operations identically at this layer — provider differences (auth, base URL, model names,
 * provider-specific request options like DeepSeek's thinking-mode toggle) belong entirely in the
 * subclass constructor, never here and never in the graphs/domain code that calls IModelProvider.
 *
 * The Gemini-safe observation DTO (see docs/crop-gemini-schema-diagnostic.md) is used for every
 * provider, not just Gemini: a boolean|string|number union is exactly the kind of construct that
 * function-calling/tool-calling-based structured output (which OpenAI-compatible APIs, including
 * DeepSeek, also use under LangChain's withStructuredOutput()) tends to handle poorly — using the
 * same safe DTO everywhere is simpler and more robust than assuming a Gemini-specific fix doesn't
 * generalize.
 */
export abstract class LangChainStructuredModelProvider implements IModelProvider {
  public abstract readonly fastModelName: string;
  public abstract readonly strongModelName: string;
  public abstract readonly capabilities: ModelCapabilities;
  public abstract readonly providerName: string;
  protected abstract readonly fast: StructuredChatModel;
  protected abstract readonly strong: StructuredChatModel;
  protected abstract readonly budget: ProviderCallBudget;

  /** Chat model used for the farmer tool loop. Not the structured-output wrapper. */
  public abstract toolCallingModel(): BindableChatModel;

  public toolBudget(): ProviderCallBudget {
    return this.budget;
  }

  protected prompt(task: string, payload: unknown): string {
    return `You are the semantic reasoning layer for a Sri Lankan agriculture system. ${task}\nReturn only schema-valid facts. Never invent database values, sources, weather, diagnoses, or causal evidence. Unknowns must remain explicit.\nINPUT:\n${JSON.stringify(payload)}`;
  }

  /** Schema-validated model call. The caller writes the task. This does not pick tools. */
  public async completeStructured<T>(schema: z.ZodType<T>, task: string, payload: unknown): Promise<T> {
    const raw = await invokeStructuredWithRetry(
      this.fast.withStructuredOutput(schema),
      this.prompt(task, payload),
      { taskName: `completeStructured[${this.providerName}]`, budget: this.budget, maxRetries: 0 },
    );
    return schema.parse(raw);
  }

  async understandIntent(userMessage: string, userContext?: unknown): Promise<IntentUnderstandingResult> {
    const raw = await invokeStructuredWithRetry(
      this.fast.withStructuredOutput(IntentUnderstandingResultSchema),
      this.prompt("Classify intent, language, entities, time context, and ambiguity.", { userMessage, userContext }),
      { taskName: `understandIntent[${this.providerName}]`, budget: this.budget }
    );
    return IntentUnderstandingResultSchema.parse(raw);
  }

  async planTasks(userMessage: string, intent: string): Promise<TaskPlan> {
    const raw = await invokeStructuredWithRetry(
      this.strong.withStructuredOutput(TaskPlanSchema),
      this.prompt("Create a bounded tool-oriented plan.", { userMessage, intent }),
      { taskName: `planTasks[${this.providerName}]`, budget: this.budget }
    );
    return TaskPlanSchema.parse(raw);
  }

  async extractObservations(userMessage: string, language: "si" | "ta" | "en"): Promise<ObservationExtractionResult> {
    const raw = await invokeStructuredWithRetry(
      this.fast.withStructuredOutput(GeminiObservationExtractionDtoSchema),
      this.prompt(
        "Extract only user-stated crop observations and uncertainties. For each observation, set valueType to whichever of boolean/string/number best matches the fact, and always express value as its string form (e.g. \"true\", \"false\", \"3\", or free text).",
        { userMessage, language }
      ),
      { taskName: `extractObservations[${this.providerName}]`, budget: this.budget }
    );
    const dto = GeminiObservationExtractionDtoSchema.parse(raw);
    return mapObservationExtractionDto(dto);
  }

  async generateHypotheses(crop: string, observations: unknown[]): Promise<Hypothesis[]> {
    const result = await invokeStructuredWithRetry(
      this.strong.withStructuredOutput(z.object({ hypotheses: z.array(HypothesisSchema) })),
      this.prompt("Generate a differential, not a diagnosis; list evidence for, against, and missing.", { crop, observations }),
      { taskName: `generateHypotheses[${this.providerName}]`, budget: this.budget }
    );
    return result.hypotheses.map((value) => HypothesisSchema.parse(value));
  }

  async generateCandidateQuestions(crop: string, hypotheses: Hypothesis[], observations: unknown[], language: "si" | "ta" | "en") {
    const result = await invokeStructuredWithRetry(
      this.strong.withStructuredOutput(QuestionsSchema),
      this.prompt("Generate concise discriminator questions and calibrated value scores.", { crop, hypotheses, observations, language }),
      { taskName: `generateCandidateQuestions[${this.providerName}]`, budget: this.budget }
    );
    return result.questions;
  }

  async evaluateCaseUnderstanding(observations: unknown[], hypotheses: Hypothesis[]): Promise<number> {
    const result = await invokeStructuredWithRetry(
      this.fast.withStructuredOutput(z.object({ score: z.number().min(0).max(1) })),
      this.prompt("Score whether evidence distinguishes the differential; do not reward verbosity.", { observations, hypotheses }),
      { taskName: `evaluateCaseUnderstanding[${this.providerName}]`, budget: this.budget }
    );
    return result.score;
  }

  async synthesizeResearch(query: string, evidenceList: unknown[], language: "si" | "ta" | "en") {
    return invokeStructuredWithRetry(
      this.strong.withStructuredOutput(ResearchSynthesisSchema),
      this.prompt("Synthesize only supported claims from supplied evidence.", { query, evidenceList, language }),
      { taskName: `synthesizeResearch[${this.providerName}]`, budget: this.budget }
    );
  }
}
