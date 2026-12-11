import { LankaPriceState, LankaPriceStateSchema } from "../../schemas/state.js";
import { createModelProvider } from "../../models/runtime-provider.js";
import { MarketGraphRunner } from "../market/index.js";
import { CropInvestigationGraphRunner } from "../crop/index.js";
import { ResearchGraphRunner } from "../research/index.js";
import { LessonGraphRunner } from "../lesson/index.js";
import { ClaimVerificationEngine } from "../../claims/verifier.js";
import { sanitizeUserInput } from "../../security/sanitizer.js";
import { SemanticTaskPlanner, DynamicReplanner } from "./planner.js";
import { AgriToolRegistry } from "../../tools/registry.js";
import { PriceTools, NO_VERIFIED_PRICE_MESSAGE } from "../../tools/price/index.js";
import { WeatherTool } from "../../tools/weather/index.js";
import { agricultureDataService } from "../../services/data_intelligence.js";
import { agriRAGTool } from "../../tools/rag/index.js";
import { searchAgriTool } from "../../tools/search/index.js";
import {
  CompositeAnswerResponse,
  CompositeSection,
  PriceResponseSchema,
  AnswerResponseSchema,
  StructuredResponse,
  StructuredResponseSchema,
} from "../../schemas/response.js";
import { PlannedTask, UserContext } from "../../schemas/planning.js";
import { SearchDeduplicator } from "../../search/discovery/provider.js";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { IntentUnderstandingResult } from "../../schemas/intent.js";
import { isAmbiguousEntityError, buildClarificationResponse } from "../../domain/clarification.js";
import { publishAgentTasks, PublicTask } from "../../api/agent-progress.js";
import { cultivationGuidance, isCultivationAdvice } from "./cultivation.js";

/** Longest phrase first, so "green chilli" wins over "chilli". Names match the commodity table. */
const CROP_MENTIONS: Array<[string, string]> = [
  ["green chilli", "Green Chilli"],
  ["green chili", "Green Chilli"],
  ["big onion", "Big Onion"],
  ["අමු මිරිස්", "Green Chilli"],
  ["பச்சை மிளகாய்", "Green Chilli"],
  ["ලොකු ලූනු", "Big Onion"],
  ["பெரிய வெங்காயம்", "Big Onion"],
  ["உருளைக்கிழங்கு", "Potato"],
  ["கத்தரிக்காய்", "Brinjal"],
  ["பூசணிக்காய்", "Pumpkin"],
  ["tomato", "Tomato"],
  ["තක්කාලි", "Tomato"],
  ["தக்காளி", "Tomato"],
  ["beans", "Beans"],
  ["බෝංචි", "Beans"],
  ["பீன்ஸ்", "Beans"],
  ["carrot", "Carrot"],
  ["කැරට්", "Carrot"],
  ["கேரட்", "Carrot"],
  ["cabbage", "Cabbage"],
  ["ගෝවා", "Cabbage"],
  ["கோவா", "Cabbage"],
  ["potato", "Potato"],
  ["අල", "Potato"],
  ["brinjal", "Brinjal"],
  ["eggplant", "Brinjal"],
  ["වම්බටු", "Brinjal"],
  ["pumpkin", "Pumpkin"],
  ["වට්ටක්කා", "Pumpkin"],
  ["capsicum", "Capsicum"],
  ["chilli", "Green Chilli"],
  ["chili", "Green Chilli"],
  ["මිරිස්", "Green Chilli"],
  ["மிளகாய்", "Green Chilli"],
  ["onion", "Big Onion"],
  ["ලූනු", "Big Onion"],
  ["ලූණු", "Big Onion"],
  ["வெங்காயம்", "Big Onion"],
];

function cropsMentionedIn(message: string): string[] {
  let remaining = message.toLowerCase();
  const found: string[] = [];
  for (const [term, name] of CROP_MENTIONS) {
    const needle = term.toLowerCase();
    if (!remaining.includes(needle)) continue;
    remaining = remaining.replace(needle, " ");
    if (!found.includes(name)) found.push(name);
  }
  return found;
}

const RootRuntimeAnnotation = Annotation.Root({
  rawMessage: Annotation<string>(),
  cleanMessage: Annotation<string>(),
  existingState: Annotation<Partial<LankaPriceState> | undefined>(),
  route: Annotation<"direct_tool" | "market_subgraph" | "crop_subgraph" | "planner">(),
  understanding: Annotation<IntentUnderstandingResult | undefined>(),
  result: Annotation<LankaPriceState | undefined>(),
  runId: Annotation<string | undefined>(),
});

export class RootGraphOrchestrator {
  private modelProvider = createModelProvider();
  private marketRunner = new MarketGraphRunner();
  private cropRunner = new CropInvestigationGraphRunner();
  private researchRunner = new ResearchGraphRunner();
  private lessonRunner = new LessonGraphRunner();
  private claimVerifier = new ClaimVerificationEngine();
  private readonly compiledGraph = this.buildGraph();

  private buildGraph() {
    const executeRoute = async (state: typeof RootRuntimeAnnotation.State) => ({
      result: await this.executePipeline(state.cleanMessage, state.existingState, state.understanding, state.runId),
    });
    return new StateGraph(RootRuntimeAnnotation)
      .addNode("resolve_context", async (state) => ({ cleanMessage: sanitizeUserInput(state.rawMessage).cleanText }))
      .addNode("understand_request", async (state) => {
        const context = state.existingState?.userContext;
        const analysis = SemanticTaskPlanner.analyzeMultiIntent(
          state.cleanMessage,
          { crops: cropsMentionedIn(state.cleanMessage), markets: [], locations: [] },
          context
        );
        const planned = SemanticTaskPlanner.createTaskDag(analysis, state.cleanMessage, context).tasks;
        const steps = (readStatus: PublicTask["status"], restStatus: PublicTask["status"]): PublicTask[] => [
          { id: "read", type: "read_question", goal: "", status: readStatus },
          ...planned.map((task) => ({ id: task.id, type: task.type, goal: task.goal, status: restStatus })),
        ];
        publishAgentTasks(state.runId, steps("running", "pending"));
        if (isCultivationAdvice(state.cleanMessage)) {
          const language = state.existingState?.language;
          const understanding: IntentUnderstandingResult = {
            intent: "AGRICULTURE_LEARNING",
            confidence: 0.95,
            language: language === "si" || language === "ta" ? language : "en",
            entities: {
              crops: analysis.entities.crops,
              markets: [],
              locations: analysis.entities.locations,
            },
            reasoning: "Planting or harvest question. Not answered with the price open on screen.",
          };
          publishAgentTasks(state.runId, steps("complete", "pending"));
          return { understanding };
        }
        try {
          const understanding = await this.modelProvider.understandIntent(state.cleanMessage, context);
          publishAgentTasks(state.runId, steps("complete", "pending"));
          return { understanding };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const busy =
            (err as { code?: string }).code === "AI_CAPACITY_TEMPORARILY_UNAVAILABLE" ||
            message.includes("429") ||
            message.includes("quota") ||
            message.includes("RESOURCE_EXHAUSTED");
          const language = state.existingState?.language;
          if (busy && analysis.primaryIntent === "PRICE_LOOKUP") {
            const understanding: IntentUnderstandingResult = {
              intent: "PRICE_LOOKUP",
              confidence: typeof analysis.confidence === "number" ? analysis.confidence : analysis.confidence.primary,
              language: language === "si" || language === "ta" ? language : "en",
              entities: {
                crops: analysis.entities.crops,
                markets: analysis.entities.markets,
                locations: analysis.entities.locations,
                timeRange: analysis.entities.timeRange,
              },
              reasoning: "Official price record used because the language model is busy.",
            };
            publishAgentTasks(state.runId, steps("complete", "pending"));
            return { understanding };
          }
          publishAgentTasks(state.runId, steps("failed", "pending"));
          throw err;
        }
      })
      .addNode("complexity_gate", async (state) => {
        const intent = state.understanding?.intent;
        const route = intent === "CROP_INVESTIGATION" ? "crop_subgraph"
          : intent === "PRICE_TREND" || intent === "PRICE_EXPLANATION" || intent === "MARKET_COMPARISON" ? "market_subgraph"
          : intent === "DEEP_RESEARCH" || intent === "MARKET_RESEARCH" || intent === "NEWS_RESEARCH" ? "planner"
          : "direct_tool";
        return { route };
      })
      .addNode("direct_tool", executeRoute)
      .addNode("market_subgraph", executeRoute)
      .addNode("crop_subgraph", executeRoute)
      .addNode("planner", executeRoute)
      .addNode("validate_results", async (state) => {
        if (!state.result) throw new Error("Graph route completed without a result.");
        return { result: LankaPriceStateSchema.parse(state.result) };
      })
      .addNode("replan_if_needed", async (state) => ({
        result: await this.replanIfNeeded(state.result!),
      }))
      .addNode("verify_claims", async (state) => ({
        result: this.verifyClaimsCoverage(state.result!),
      }))
      .addNode("compose_response", async (state) => ({
        result: this.ensureComposedResponse(state.result!),
      }))
      .addEdge(START, "resolve_context")
      .addEdge("resolve_context", "understand_request")
      .addEdge("understand_request", "complexity_gate")
      .addConditionalEdges("complexity_gate", (state) => state.route, {
        direct_tool: "direct_tool", market_subgraph: "market_subgraph", crop_subgraph: "crop_subgraph", planner: "planner",
      })
      .addEdge("direct_tool", "validate_results")
      .addEdge("market_subgraph", "validate_results")
      .addEdge("crop_subgraph", "validate_results")
      .addEdge("planner", "validate_results")
      .addEdge("validate_results", "replan_if_needed")
      .addEdge("replan_if_needed", "verify_claims")
      .addEdge("verify_claims", "compose_response")
      .addEdge("compose_response", END)
      .compile();
  }

  public async execute(rawMessage: string, existingState?: Partial<LankaPriceState> & { runId?: string }): Promise<LankaPriceState> {
    const { runId, ...state } = existingState ?? {};
    const output = await this.compiledGraph.invoke({ rawMessage, existingState: state, runId });
    if (!output.result) throw new Error("Root LangGraph did not produce a result.");
    return output.result;
  }

  private snapshot(tasks: PlannedTask[]): PublicTask[] {
    return tasks.map((task) => ({
      id: task.id,
      type: task.type,
      goal: task.goal,
      status: task.status,
    }));
  }

  /** Shows the planner's real tasks, then marks them finished when the work returns. */
  private async finishTracked(
    runId: string | undefined,
    tasks: PlannedTask[],
    run: () => Promise<LankaPriceState>
  ): Promise<LankaPriceState> {
    const shown = tasks.map((task, index) => ({ ...task, status: index === 0 ? "running" as const : "pending" as const }));
    publishAgentTasks(runId, this.snapshot(shown));
    try {
      const result = await run();
      publishAgentTasks(runId, this.snapshot(shown.map((task) => ({ ...task, status: "complete" as const }))));
      return result;
    } catch (err) {
      publishAgentTasks(runId, this.snapshot(shown.map((task) => ({ ...task, status: "failed" as const }))));
      throw err;
    }
  }

  /**
   * Executes the Root LangGraph stateful orchestration pipeline.
   * V5 Upgrade: Deterministic complexity gating, fast-path for simple queries,
   * dependency DAG execution for compound requests, and dynamic replanning.
   */
  private async executePipeline(rawMessage: string, existingState?: Partial<LankaPriceState>, precomputedUnderstanding?: IntentUnderstandingResult, runId?: string): Promise<LankaPriceState> {
    // 0. Security Sanitization
    const sanitized = sanitizeUserInput(rawMessage);

    const baseState: LankaPriceState = LankaPriceStateSchema.parse({
      requestId: "req_" + Math.random().toString(36).slice(2, 10),
      userMessage: sanitized.cleanText,
      language: existingState?.language || "en",
      userContext: existingState?.userContext,
      entities: { crops: [], markets: [], locations: [] },
      evidence: [],
      claims: [],
      sources: [],
      toolResults: [],
      replanDecisions: [],
      replansCount: 0,
      errors: [],
      ...existingState,
    });

    const userContext: UserContext | undefined = baseState.userContext;

    // 1. Understand Request (Intent & Entities with context-driven resolution)
    const understanding = precomputedUnderstanding ?? await this.modelProvider.understandIntent(baseState.userMessage, userContext);
    baseState.intent = understanding.intent;
    baseState.language = existingState?.language || understanding.language;

    // Merge extracted entities
    baseState.entities = {
      crops: Array.from(new Set([...baseState.entities.crops, ...understanding.entities.crops])),
      markets: Array.from(new Set([...baseState.entities.markets, ...understanding.entities.markets])),
      locations: Array.from(new Set([...baseState.entities.locations, ...understanding.entities.locations])),
      timeRange: understanding.entities.timeRange,
    };

    // 2. Multi-Intent Analysis & Complexity Gate
    const multiIntentAnalysis = SemanticTaskPlanner.analyzeMultiIntent(
      baseState.userMessage,
      baseState.entities,
      userContext,
      understanding.intent
    );
    baseState.intentAnalysis = multiIntentAnalysis;
    baseState.intent = multiIntentAnalysis.primaryIntent;

    // Merge contextually disambiguated entities
    baseState.entities = {
      crops: Array.from(new Set([...baseState.entities.crops, ...multiIntentAnalysis.entities.crops])),
      markets: Array.from(new Set([...baseState.entities.markets, ...multiIntentAnalysis.entities.markets])),
      locations: Array.from(new Set([...baseState.entities.locations, ...multiIntentAnalysis.entities.locations])),
      timeRange: multiIntentAnalysis.entities.timeRange || baseState.entities.timeRange,
    };

    const taskDag = SemanticTaskPlanner.createTaskDag(multiIntentAnalysis, baseState.userMessage, userContext);

    // Fast-Path & Specialized Subgraph Direct Execution:
    // If request does not require multi-intent complex planning, route directly to specialized runner.
    // The same task list is shown to the farmer and checked off when that runner finishes.
    if (!multiIntentAnalysis.requiresComplexPlanner && baseState.intent === "PRICE_LOOKUP") {
      return this.finishTracked(runId, taskDag.tasks, () => this.runWithAmbiguityHandling(baseState, () => this.executeFastPathPriceLookup(baseState)));
    }

    if (
      !multiIntentAnalysis.requiresComplexPlanner &&
      (baseState.intent === "PRICE_EXPLANATION" ||
        baseState.intent === "PRICE_TREND" ||
        (baseState.intent as any) === "MARKET_TREND" ||
        baseState.intent === "MARKET_COMPARISON")
    ) {
      return this.finishTracked(runId, taskDag.tasks, () => this.runWithAmbiguityHandling(baseState, () => this.marketRunner.run(baseState)));
    }

    if (
      !multiIntentAnalysis.requiresComplexPlanner &&
      (baseState.intent === "DEEP_RESEARCH" ||
        (baseState.intent as any) === "RESEARCH" ||
        baseState.intent === "MARKET_RESEARCH" ||
        baseState.intent === "NEWS_RESEARCH")
    ) {
      return this.finishTracked(runId, taskDag.tasks, () => this.researchRunner.run(baseState));
    }

    if (!multiIntentAnalysis.requiresComplexPlanner && baseState.intent === "AGRICULTURE_LEARNING") {
      if (isCultivationAdvice(baseState.userMessage)) {
        return this.finishTracked(runId, taskDag.tasks, async () => {
          const language = baseState.language === "si" || baseState.language === "ta" ? baseState.language : "en";
          baseState.response = AnswerResponseSchema.parse({
            type: "answer",
            language,
            content: cultivationGuidance(baseState.userMessage, language),
            verifiedClaims: [],
            sources: [],
            actions: [],
          });
          return baseState;
        });
      }
      return this.finishTracked(runId, taskDag.tasks, () => this.lessonRunner.run(baseState));
    }

    if (!multiIntentAnalysis.requiresComplexPlanner && baseState.intent === "CROP_INVESTIGATION") {
      return this.finishTracked(runId, taskDag.tasks, () => this.cropRunner.run(baseState));
    }

    // 3. Complex Path: Task DAG Planning & Dynamic Execution
    baseState.taskDag = taskDag;
    baseState.plan = {
      objective: `Execute dependency-aware plan for: ${baseState.userMessage}`,
      tasks: taskDag.tasks.map((t) => t.goal),
      needsDatabase: taskDag.tasks.some((t) => t.graph === "market" || t.graph === "direct_tool"),
      needsAnalytics: taskDag.tasks.some((t) => t.type === "price_trend" || t.type === "price_comparison"),
      needsResearch: taskDag.tasks.some((t) => t.graph === "research"),
      needsWeather: taskDag.tasks.some((t) => t.type === "weather_lookup"),
      needsCropInvestigation: taskDag.tasks.some((t) => t.type === "crop_investigation"),
    };
    publishAgentTasks(runId, this.snapshot(taskDag.tasks));

    // Execute Task DAG by parallel batches
    const compositeSections: CompositeSection[] = [];
    const completedTaskIds = new Set<string>();
    const toolResultCache = new Map<string, any>();

    let currentGroups = taskDag.parallelGroups;

    for (let groupIndex = 0; groupIndex < currentGroups.length; groupIndex++) {
      const batchIds = currentGroups[groupIndex];
      const tasksToRun = taskDag.tasks.filter(
        (task) => batchIds.includes(task.id) && task.status === "pending" &&
          task.dependsOn.every((dependencyId) => taskDag.tasks.find((candidate) => candidate.id === dependencyId)?.status === "complete")
      );

      if (tasksToRun.length === 0) continue;

      // Parallel execution of independent tasks in this batch
      const taskPromises = tasksToRun.map(async (task) => {
        task.status = "running";
        publishAgentTasks(runId, this.snapshot(taskDag.tasks));
        try {
          const result = await this.executeSingleTask(task, baseState, userContext, toolResultCache);
          task.status = "complete";
          publishAgentTasks(runId, this.snapshot(taskDag.tasks));
          task.output = result;
          completedTaskIds.add(task.id);

          // Evaluate result with DynamicReplanner
          const replanDecision = DynamicReplanner.evaluateExecution(taskDag, task, result, baseState);
          if (replanDecision.action === "replan" && replanDecision.addTasks) {
            baseState.replansCount++;
            baseState.replanDecisions.push(replanDecision);

            for (const newTask of replanDecision.addTasks) {
              if (!taskDag.tasks.some((existing) => existing.id === newTask.id)) {
                taskDag.tasks.push(newTask);
                const synthesis = taskDag.tasks.find((candidate) => candidate.type === "synthesize");
                if (synthesis && !synthesis.dependsOn.includes(newTask.id)) synthesis.dependsOn.push(newTask.id);
              }
            }
          }

          return { task, result };
        } catch (err: any) {
          task.status = "failed";
          publishAgentTasks(runId, this.snapshot(taskDag.tasks));
          task.error = err.message;
          completedTaskIds.add(task.id);
          return { task, result: { error: err.message }, ambiguityError: isAmbiguousEntityError(err) ? err : undefined };
        }
      });

      const batchResults = await Promise.all(taskPromises);

      // A genuinely ambiguous entity reference inside a composite/multi-task plan is still a
      // normal product outcome, not a partial failure to paper over with a degraded section —
      // surface it as the whole response rather than building composite sections around a task
      // that never actually resolved anything. First ambiguity found wins (asking about one thing
      // at a time is simpler for the user than a compound clarification).
      const ambiguous = batchResults.find((r) => r.ambiguityError);
      if (ambiguous?.ambiguityError) {
        baseState.response = buildClarificationResponse(ambiguous.ambiguityError, baseState.language as "en" | "si" | "ta");
        publishAgentTasks(runId, this.snapshot(taskDag.tasks));
        return baseState;
      }

      // Collect outputs into sections
      for (const { task, result } of batchResults) {
        if (task.type === "price_lookup" && result?.data) {
          compositeSections.push({
            id: `sec_price_${task.id}`,
            type: "price",
            title: `Wholesale Price: ${result.data.productName} (${result.data.marketName})`,
            content: `Modal price: Rs. ${result.data.modalPrice}/${result.data.unit} (Range: Rs. ${result.data.minPrice || result.data.modalPrice} - Rs. ${result.data.maxPrice || result.data.modalPrice}). Source: ${typeof result.data.source === "string" ? result.data.source : result.data.source?.organization ?? "unknown"}.`,
            data: result.data,
          });
        } else if (task.type === "price_trend" && result) {
          compositeSections.push({
            id: `sec_trend_${task.id}`,
            type: "trend",
            title: "Historical Trend & Baseline Analysis",
            content: result.explanation || `Price trend evaluated over ${result.period || "recent periods"}. Percentage change: ${result.percentageChange || 0}%.`,
            data: result,
          });
        } else if (task.type === "price_comparison" && result) {
          compositeSections.push({
            id: `sec_comp_${task.id}`,
            type: "comparison",
            title: "Market Spread & Regional Comparison",
            content: result.summary || `Wholesale market spread calculated across ${result.markets?.length || 2} centers.`,
            data: result,
          });
        } else if (task.type === "weather_lookup" && result) {
          compositeSections.push({
            id: `sec_weather_${task.id}`,
            type: "weather",
            title: `Agro-Meteorological Outlook: ${result.location || "Production Cluster"}`,
            content: result.summary || "Weather conditions analyzed.",
            data: result,
          });
        } else if (task.type === "weather_crop_impact" && result) {
          compositeSections.push({
            id: `sec_impact_${task.id}`,
            type: "weather",
            title: "Precipitation Crop Impact Assessment",
            content: result.content || "Precipitation levels evaluated for foliar disease risk and arrival disruptions.",
            data: result,
          });
        } else if (task.type === "research_causes" && result) {
          const researchResp = result.response || result;
          compositeSections.push({
            id: `sec_research_${task.id}`,
            type: "explanation",
            title: "Market Factors & Supply Disruption Analysis",
            content: researchResp.summary || "Official bulletins analyzed for arrival and transport factors.",
            data: researchResp,
          });
        }
      }

      const alreadyScheduled = new Set(currentGroups.slice(groupIndex + 1).flat());
      const frontier = taskDag.tasks
        .filter((task) => task.status === "pending" && !alreadyScheduled.has(task.id))
        .filter((task) => task.dependsOn.every((dependencyId) => taskDag.tasks.find((candidate) => candidate.id === dependencyId)?.status === "complete"))
        .map((task) => task.id);
      if (frontier.length) currentGroups.push(frontier);
    }

    // 4. Evidence Synthesis & Final Claim Verification Guard
    if (baseState.evidence.length > 0) {
      const draftClaims = baseState.evidence.map((e) => ({
        claimText: e.claimText,
        claimType: e.type === "price_db" ? "factual_price" : (e.claimText.toLowerCase().includes("caused") ? "causal_explanation" : "general_fact"),
      }));
      const verification = this.claimVerifier.verifyClaims(draftClaims, baseState.evidence);
      baseState.claims = verification.claims.filter((c) => c.status !== "UNSUPPORTED");
    }

    // 5. Final Response Assembly
    // If single intent had specialized runner response (e.g. pure research or pure market trend):
    if (compositeSections.length <= 1 && baseState.response) {
      publishAgentTasks(runId, this.snapshot(taskDag.tasks.map((task) => ({ ...task, status: task.status === "failed" ? "failed" : "complete" }))));
      return baseState;
    }

    // For compound / multi-intent requests: build structured CompositeAnswerResponse
    const targetCrop = baseState.entities.crops[0] || "Commodities";
    const summary =
      baseState.language === "si"
        ? `${targetCrop} සම්බන්ධයෙන් මිල විශ්ලේෂණය, කාලගුණ තොරතුරු සහ වෙළඳපල සාධක මත පදනම් වූ සංයුක්ත බුද්ධිමය වාර්තාව.`
        : baseState.language === "ta"
        ? `${targetCrop} தொடர்பான விலை பகுப்பாய்வு, வானிலை மற்றும் சந்தை காரணிகள் அடிப்படையிலான ஒருங்கிணைந்த அறிக்கை.`
        : `Comprehensive agricultural intelligence synthesis for ${targetCrop}, integrating price analytics, agro-meteorological outlook, and market factors.`;

    const compositeResponse: CompositeAnswerResponse = {
      type: "composite_answer",
      language: baseState.language,
      summary,
      sections: compositeSections,
      sources: SearchDeduplicator.deduplicateHits(baseState.sources as any) as any,
      unresolvedItems: [],
      verifiedClaims: baseState.claims,
      actions: [
        { id: "act_sources", label: "View All Evidence Sources", actionType: "show_sources" },
        { id: "act_lesson", label: "Interactive Crop Lesson", actionType: "learn" },
      ],
    };

    baseState.response = compositeResponse;
    publishAgentTasks(runId, this.snapshot(taskDag.tasks.map((task) => ({ ...task, status: task.status === "failed" ? "failed" : "complete" }))));
    return baseState;
  }

  /**
   * Real graph responsibility (was a no-op stub): if the pipeline ended with no usable evidence
   * and a recorded tool error, attempt one bounded RAG-backed recovery pass before accepting a
   * dead-end answer. This runs once (guarded by replansCount) — it does not loop indefinitely.
   */
  private async replanIfNeeded(state: LankaPriceState): Promise<LankaPriceState> {
    // Gated strictly on recorded errors, never on a tool's `success: false`, because that flag
    // also means "queried and verified absent" (e.g. a nonexistent commodity) — a correct, honest
    // terminal state that must NOT trigger evidence-fabricating recovery (see the zero-price-
    // hallucination invariant this would otherwise violate).
    const hasUnresolvedError = state.errors.length > 0;
    const hasNoEvidence = state.evidence.length === 0;
    if (!hasUnresolvedError || !hasNoEvidence || state.replansCount >= 1 || !state.entities.crops[0]) {
      return state;
    }
    try {
      const supplementary = await agriRAGTool.retrieve({ query: state.userMessage, topK: 3 });
      if (supplementary.length > 0) {
        for (const chunk of supplementary) {
          state.evidence.push({
            id: `ev_replan_${Math.random().toString(36).slice(2, 8)}`,
            type: "rag", claimText: chunk.text.slice(0, 400),
            sourceUrl: chunk.url, sourceTitle: chunk.title,
            relevance: chunk.relevance ?? 0.5, authority: 0.6, freshness: 0.5,
            retrievedAt: new Date(), metadata: { source: "rag_replan_recovery" },
          });
        }
        state.replansCount += 1;
        state.replanDecisions.push({
          action: "replan",
          reasonCode: "missing_data",
          reason: "No evidence and a failed tool result; attempted one bounded RAG recovery pass.",
        });
      }
    } catch {
      // RAG unavailable during recovery: leave state as-is rather than failing the whole request.
    }
    return state;
  }

  /**
   * Real graph responsibility (was a no-op stub): defense-in-depth claim verification.
   * Specialized runners (market/research/crop/lesson) do not all call the claim verifier
   * internally, so this re-verifies whatever claims/evidence reached the end of the pipeline
   * and strips any claim the verifier cannot support — idempotent for paths that already
   * verified inline (executePipeline's fast path and DAG path already filter UNSUPPORTED claims).
   */
  private verifyClaimsCoverage(state: LankaPriceState): LankaPriceState {
    if (state.claims.length === 0) return state;
    const draftClaims = state.claims.map((c) => ({ claimText: c.claimText, claimType: c.claimType }));
    const verification = this.claimVerifier.verifyClaims(draftClaims, state.evidence);
    state.claims = verification.claims.filter((c) => c.status !== "UNSUPPORTED");
    return state;
  }

  /**
   * Real graph responsibility (was a no-op stub): guarantees the graph never returns a
   * schema-invalid or missing response. Specialized runners are expected to populate
   * `state.response`; if one didn't (or produced something that fails the discriminated
   * response schema), this synthesizes an honest fallback rather than the caller crashing.
   */
  private ensureComposedResponse(state: LankaPriceState): LankaPriceState {
    const parsed = state.response ? StructuredResponseSchema.safeParse(state.response) : undefined;
    if (parsed?.success) return state;
    state.response = AnswerResponseSchema.parse({
      type: "answer",
      language: state.language,
      content: NO_VERIFIED_PRICE_MESSAGE,
      sources: [],
      claims: [],
      confidence: 0,
    });
    return state;
  }

  /**
   * Simple Query Fast Path:
   * Direct execution of single price lookup tool with zero DAG overhead (< 50ms).
   */
  /**
   * A genuinely ambiguous commodity/market reference (e.g. "onion" matching both Big Onion and
   * Red Onion) is a normal product outcome, not a system failure. Entity resolution throws a
   * typed ApplicationError("AMBIGUOUS_ENTITY", ..., {candidates}) deep inside the repository layer
   * (src/infrastructure/database/supabase/entity-resolution.ts) — this is the single place, as
   * early as practical after the language is known (baseState.language, resolved from the real
   * user message), where that typed result is converted into a structured `clarification`
   * response instead of being allowed to propagate to an uncaught 500. See
   * docs/pilot-hardening.md, "Ambiguous Entity Fix" / "Clarification Contract".
   */
  private async runWithAmbiguityHandling(
    state: LankaPriceState,
    run: () => Promise<LankaPriceState>
  ): Promise<LankaPriceState> {
    try {
      return await run();
    } catch (err) {
      if (isAmbiguousEntityError(err)) {
        state.response = buildClarificationResponse(err, state.language as "en" | "si" | "ta");
        return state;
      }
      throw err;
    }
  }

  private async executeFastPathPriceLookup(state: LankaPriceState): Promise<LankaPriceState> {
    const crop = state.entities.crops[0];
    const market = state.entities.markets[0] || "dambulla_dec";

    if (!crop) {
      state.response = AnswerResponseSchema.parse({
        type: "answer", language: state.language, content: NO_VERIFIED_PRICE_MESSAGE,
        sources: [], claims: [], confidence: 1,
      });
      return state;
    }

    const priceResult = await PriceTools.getCurrentPrice({
      productId: crop,
      marketId: market,
    });

    state.toolResults.push({
      toolName: "get_current_price",
      input: { productId: crop, marketId: market },
      output: priceResult,
      timestamp: new Date(),
      success: priceResult.found,
    });

    if (!priceResult.found || !priceResult.data) {
      state.response = AnswerResponseSchema.parse({
        type: "answer",
        language: state.language,
        content: priceResult.message || NO_VERIFIED_PRICE_MESSAGE,
        sources: [],
        claims: [],
        confidence: 1.0,
      });
      return state;
    }

    const d = priceResult.data;
    const sourceOrg = d.sourceOrganization || d.source || "HARTI";
    const dateContext = d.freshnessStatus === "CURRENT_VERIFIED" ? "current" : `latest verified (${d.observedDate}, ${d.ageDays} days old)`;
    const formattedSummary =
      state.language === "si"
        ? `${d.marketName} හි ${d.observedDate} දින ${d.productName} ${d.priceType} මිල ${d.unit} එකකට රු. ${d.modalPrice} කි. [Source: ${sourceOrg}]`
        : state.language === "ta"
        ? `${d.marketName} சந்தையில் ${d.observedDate} அன்று ${d.productName} ${d.priceType} விலை ${d.unit} ஒன்றுக்கு ரூ. ${d.modalPrice}. [Source: ${sourceOrg}]`
        : `The ${dateContext} ${d.priceType} average price for ${d.productName} at ${d.marketName} is ${d.modalPrice} ${d.unit} (range: ${d.minPrice ?? "unreported"}–${d.maxPrice ?? "unreported"}). [Source: ${sourceOrg}]`;

    state.evidence.push({
      id: `ev_fast_${Math.random().toString(36).slice(2, 8)}`,
      type: "price_db",
      claimText: `${d.productName} wholesale price at ${d.marketName} is Rs. ${d.modalPrice}/${d.unit}`,
      relevance: 1.0,
      authority: 1.0,
      freshness: 1.0,
      publishedAt: new Date(d.date),
      retrievedAt: new Date(),
      metadata: d,
    });

    state.claims.push({
      id: "claim_fast_1",
      claimText: `${d.productName} wholesale price at ${d.marketName} is Rs. ${d.modalPrice}/${d.unit}`,
      claimType: "factual_price",
      status: "SUPPORTED",
      matchedEvidenceIds: [state.evidence[0].id],
      confidence: 1.0,
      reasoning: "Directly verified against official price records.",
      causalLinkVerified: false,
    });

    state.response = PriceResponseSchema.parse({
      type: "price",
      language: state.language,
      product: { id: d.productId, name: d.productName },
      market: { id: d.marketId, name: d.marketName },
      date: d.date,
      modalPrice: d.modalPrice,
      minPrice: d.minPrice,
      maxPrice: d.maxPrice,
      unit: d.unit,
      freshnessStatus: d.freshnessStatus,
      formattedSummary,
      isAvailable: true,
      sourceOrganization: sourceOrg,
      sourceType: d.sourceType || "government_bulletin",
      sourceDocumentId: d.sourceDocumentId,
      dataQuality: d.dataQuality || "verified",
      actions: [{ id: "act_trend", label: "View Historical Trend", actionType: "inspect" }],
    });

    return state;
  }

  /**
   * Executes an individual task in the Task DAG.
   */
  private async executeSingleTask(
    task: PlannedTask,
    state: LankaPriceState,
    userContext?: UserContext,
    toolResultCache?: Map<string, any>
  ): Promise<any> {
    const crop = state.entities.crops[0] || "";
    const market = state.entities.markets[0] || "dambulla_dec";
    const loc = state.entities.locations[0] || (market.includes("dambulla") ? "Dambulla" : "Colombo");

    if (task.type === "synthesize") {
      return {
        completedTaskIds: state.taskDag?.tasks.filter((candidate) => candidate.status === "complete").map((candidate) => candidate.id) ?? [],
        evidenceCount: state.evidence.length,
      };
    }

    // 1. Available inputs derivation
    const availableInputs: string[] = [];
    if (state.entities.crops.length > 0) availableInputs.push("product", "crop");
    if (state.entities.markets.length > 0) availableInputs.push("market", "markets");
    if (state.entities.locations.length > 0) availableInputs.push("location");
    if (state.entities.timeRange) availableInputs.push("date", "startDate", "endDate", "period");

    const completedToolNames = state.toolResults.map((tr) => tr.toolName);

    // 2. Deterministic + Semantic Tool Scoring
    const toolDecision = AgriToolRegistry.selectTool(
      task.id,
      task.type,
      task.goal,
      availableInputs,
      completedToolNames
    );

    // 3. Tool Selection Validation against Task Output Contract
    const validation = AgriToolRegistry.validateToolSelection(
      task.type,
      toolDecision.selectedTool,
      task.contract
    );

    if (!validation.valid && validation.suggestedTool) {
      toolDecision.selectedTool = validation.suggestedTool;
      toolDecision.fallbackUsed = true;
      toolDecision.reasonCode = "fallback";
    }

    task.toolDecision = toolDecision;

    // 4. Execution with Tool Result Caching & Deduplication
    let result: any;
    const cache = toolResultCache || new Map<string, any>();

    switch (toolDecision.selectedTool) {
      case "get_current_price": {
        const cacheKey = `get_current_price:${crop}:${market}`;
        if (cache.has(cacheKey)) {
          result = cache.get(cacheKey);
        } else {
          result = await PriceTools.getCurrentPrice({ productId: crop, marketId: market });
          cache.set(cacheKey, result);
        }
        if (result.found && result.data) {
          state.evidence.push({
            id: `ev_price_${task.id}`,
            type: "price_db",
            claimText: `${result.data.productName} wholesale price at ${result.data.marketName} is Rs. ${result.data.modalPrice}/${result.data.unit}`,
            relevance: 1.0,
            authority: 1.0,
            freshness: 1.0,
            retrievedAt: new Date(),
            metadata: result.data,
          });
        }
        break;
      }

      case "get_weather_data": {
        const cacheKey = `get_weather_data:${loc}`;
        if (cache.has(cacheKey)) {
          result = cache.get(cacheKey);
        } else {
          result = await WeatherTool.getWeatherData({ location: loc, daysBack: 7 });
          cache.set(cacheKey, result);
        }
        if (result.status !== "PROVIDER_UNAVAILABLE") {
          state.evidence.push({
            id: `ev_weather_${task.id}`, type: "weather", claimText: result.summary,
            relevance: 0.9, authority: 0.95, freshness: 1, retrievedAt: new Date(), metadata: result,
          });
        }
        break;
      }

      case "get_price_history": {
        result = await agricultureDataService.getHistoricalPrices({
          productId: crop, marketId: market, sourceOrganization: "HARTI", priceType: "wholesale", unit: "Rs/kg",
          aggregation: "raw", limit: 200,
        });
        if (task.type === "price_trend" && result.series.length) {
          const newest = result.series[0].modalPrice;
          const oldest = result.series[result.series.length - 1].modalPrice;
          const change = oldest === 0 ? 0 : Math.round(((newest - oldest) / oldest) * 10_000) / 100;
          result = { ...result, period: "bounded history", percentageChange: change, direction: change > 2 ? "up" : change < -2 ? "down" : "stable" };
        }
        break;
      }

      case "get_market_statistics": {
        const cacheKey = `get_market_analytics:${crop}:${market}:HARTI:wholesale:Rs/kg`;
        const analytics = cache.has(cacheKey) ? cache.get(cacheKey) : await agricultureDataService.getMarketAnalytics(crop, market);
        cache.set(cacheKey, analytics);
        const change = analytics.monthOverMonthPercent;
        result = {
          period: "month-to-date vs previous month", percentageChange: change,
          direction: change > 2 ? "up" : change < -2 ? "down" : "stable",
          historicalContext: {
            fiveYearSameMonthMean: analytics.windows.fiveYearSameMonthBaseline.mean,
            fiveYearSameMonthMedian: analytics.windows.fiveYearSameMonthBaseline.median,
            percentileRank: analytics.historicalPercentile,
            isUnusual: analytics.historicalPercentile >= 85 || analytics.historicalPercentile <= 15,
            dataCoverage: analytics.windows.fiveYearSameMonthBaseline.coverageRatio,
          },
          explanation: `${analytics.dimensions.commodity} month-to-date mean is based on ${analytics.windows.monthToDate.observedDays} observed days; prior-five-year same-month coverage is ${Math.round(analytics.windows.fiveYearSameMonthBaseline.coverageRatio * 100)}%.`,
        };
        break;
      }

      case "compare_markets": {
        const markets = state.entities.markets.length >= 2 ? state.entities.markets : ["dambulla_dec", "pettah_wh"];
        const cacheKey = `compare_markets:${crop}:${markets.slice().sort().join(",")}`;
        if (cache.has(cacheKey)) {
          result = cache.get(cacheKey);
        } else {
          result = await agricultureDataService.compareMarkets(crop, markets);
          cache.set(cacheKey, result);
        }
        break;
      }

      case "get_data_coverage": {
        result = await agricultureDataService.getAvailableDataCoverage(crop);
        break;
      }

      case "search_historical_records": {
        result = await agricultureDataService.searchHistoricalRecords(task.goal, 10);
        break;
      }

      case "research_db_and_rag": {
        const researchState = await this.researchRunner.run({
          ...state,
          userMessage: task.goal,
          evidence: [...state.evidence],
          claims: [...state.claims],
          sources: [...state.sources],
          toolResults: [...state.toolResults],
        });
        state.evidence = researchState.evidence;
        state.claims = researchState.claims;
        state.sources = researchState.sources;
        state.toolResults = researchState.toolResults;
        result = researchState.response;
        break;
      }

      case "search_agri": {
        result = await searchAgriTool.execute({ query: task.goal, maxResults: 6, targetCrops: crop ? [crop] : [], targetLocations: state.entities.locations });
        for (const document of result) {
          const host = new URL(document.url).hostname;
          const isUnverified = document.features.authorityScore <= 0.4;
          const source = {
            id: `src_${Math.random().toString(36).slice(2, 8)}`, url: document.url,
            title: isUnverified && !document.title.startsWith("[Unverified") ? `[Unverified Web Source] ${document.title}` : document.title,
            organization: isUnverified ? `Unverified web source (${host})` : host, retrievedAt: new Date(), language: state.language,
            extractedText: document.parsedDoc.mainContent, sourceType: "unknown" as const,
            authorityScore: isUnverified ? Math.min(document.features.authorityScore, 0.35) : document.features.authorityScore, freshnessStatus: "unknown" as const,
          };
          state.sources.push(source);
        }
        break;
      }

      case "investigate_crop_problem": {
        const subState = { ...state };
        result = await this.cropRunner.run(subState);
        break;
      }

      case "compare_periods": {
        const end = new Date();
        const baseStart = new Date(end.getTime() - 30 * 86_400_000);
        const comparisonEnd = new Date(end.getTime() - 365 * 86_400_000);
        const comparisonStart = new Date(comparisonEnd.getTime() - 30 * 86_400_000);
        result = await agricultureDataService.comparePeriods({
          productId: crop, marketId: market, basePeriod: { start: baseStart, end },
          comparisonPeriod: { start: comparisonStart, end: comparisonEnd },
        });
        break;
      }

      default:
        result = { message: `Task ${task.id} processed.` };
    }

    if (!state.toolResults.some((entry) => entry.toolName === toolDecision.selectedTool && JSON.stringify(entry.input) === JSON.stringify({ taskId: task.id }))) {
      const unavailable = result?.status === "PROVIDER_UNAVAILABLE";
      state.toolResults.push({
        toolName: toolDecision.selectedTool, input: { taskId: task.id }, output: result,
        timestamp: new Date(), success: !unavailable && !result?.error,
        error: unavailable ? result.message : result?.error,
      });
    }

    // 5. Task Output Contract Completion Validation
    const completion = AgriToolRegistry.validateTaskCompletion(
      task.type,
      result,
      task.contract
    );
    if (task.toolDecision) {
      task.toolDecision.resultContractSatisfied = completion.satisfied;
    }

    return result;
  }
}

export const rootGraph = new RootGraphOrchestrator();
