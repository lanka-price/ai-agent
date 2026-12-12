import { randomUUID } from "node:crypto";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import type { PublicTask } from "../../api/agent-progress.js";
import type { Intent } from "../../schemas/intent.js";
import { AnswerResponseSchema, ClarificationResponseSchema, QuestionResponseSchema } from "../../schemas/response.js";
import { NO_VERIFIED_PRICE_MESSAGE } from "../../tools/price/index.js";
import { groupsForQuestion, toolByName, toolsFor } from "./catalog.js";
import { cultivationReply, dedupeSentences, shouldReplaceCultivation, weatherReply } from "./answer-quality.js";
import { spokenPriceAnalysis } from "./analysis-answer.js";
import { applyPriceFocus, recallFocus, rememberFocus, resolveFocus, type ResolvedFocus } from "./conversation.js";
import { emitProgress, toolGoal } from "./progress.js";
import { FARMER_SYSTEM_PROMPT, farmerUserMessage } from "./prompt.js";
import { explicitPriceTarget } from "./references.js";
import { resolvePlace } from "./locations.js";
import { needFromUnderstanding } from "./relevance.js";
import { analysisFromUnderstanding, blank, cardIsSubject, groupsForUnderstanding } from "./understanding.js";
import { isPriceFacts, priceClaim, priceResponse } from "./price-answer.js";
import { compactToolContent, contextBreakdown, foldOldToolMessages } from "./evidence-scope.js";
import { reportFromRecords } from "./report.js";
import { budgetLimitation, groundAnswer } from "./verify.js";
import {
  CAPABILITY_GROUPS,
  DEFAULT_BUDGETS,
  type CapabilityGroup,
  type FarmerDeps,
  type FarmerInput,
  type FarmerMessage,
  type FarmerOutput,
  type ToolExecutionRecord,
  type ContextTurn,
} from "./types.js";

interface RunBag {
  input: FarmerInput;
  language: "en" | "si" | "ta";
  requestId: string;
  messages: FarmerMessage[];
  executed: ToolExecutionRecord[];
  capabilities: CapabilityGroup[];
  tasks: PublicTask[];
  limitations: string[];
  text: string;
  route: "agent" | "tools" | "verify" | "compose";
  lane: "deterministic" | "agent";
  focus: ReturnType<typeof resolveFocus>;
  terminal?: FarmerOutput["response"];
  claims: FarmerOutput["claims"];
  evidence: Array<{ id: string; source?: string; note: string }>;
  iteration: number;
  started: number;
  webSearches: number;
  fetches: number;
  toolTrace: string[];
  decideToolCounts: number[];
  nodeTrace: string[];
  stopReason?: string;
  usage: FarmerOutput["usage"];
  turns: ContextTurn[];
  semantic?: FarmerOutput["semantic"];
}

const Channel = Annotation.Root({
  bag: Annotation<RunBag>,
});

function toolMessages(messages: FarmerMessage[]): number {
  return messages.filter((message) => message.role === "tool").length;
}

function withMarketTools(message: string, focus: ReturnType<typeof resolveFocus>): CapabilityGroup[] {
  const groups = groupsForQuestion(message);
  const followUp = focus.cardApplies || focus.analysis !== "none" || Boolean(focus.explicitMarket) || /\bwhat about\b/i.test(message);
  if (focus.commodity && followUp && !groups.includes("MARKET")) return ["MARKET", ...groups];
  return groups;
}

function bindPriceArgs(name: string, args: Record<string, unknown>, focus: ReturnType<typeof resolveFocus>): Record<string, unknown> {
  return applyPriceFocus(name, args, focus);
}

const SUBJECT_TOOLS = new Set(["get_current_price", "get_price_history", "compare_periods", "get_market_statistics"]);

function clarifySubject(language: "en" | "si" | "ta"): string {
  if (language === "si") return "මොන බෝගයද, මොන වෙළඳපොළද? මිල වාර්තාවක් බැලීමට ඒ දෙකම ඕනෑ.";
  if (language === "ta") return "எந்த பயிர், எந்த சந்தை? விலைப் பதிவைப் பார்க்க இரண்டும் வேண்டும்.";
  return "Which crop and which market should I check?";
}

function locatedName(records: ToolExecutionRecord[]): string | undefined {
  const record = [...records].reverse().find((item) => item.name === "resolve_location" && item.envelope.status === "OK");
  const data = record?.envelope.data;
  if (!data || typeof data !== "object" || !("name" in data)) return undefined;
  const name = (data as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
}

function evidenceClips(records: ToolExecutionRecord[]): Array<{ source?: string; text: string }> {
  const clips: Array<{ source?: string; text: string }> = [];
  for (const record of records) {
    const data = record.envelope.data;
    if (!data || typeof data !== "object" || !("blocks" in data)) continue;
    const blocks = (data as { blocks?: unknown }).blocks;
    if (!Array.isArray(blocks)) continue;
    for (const item of blocks) {
      if (!item || typeof item !== "object" || !("text" in item)) continue;
      const text = (item as { text?: unknown }).text;
      const source = (item as { source?: unknown }).source;
      if (typeof text === "string" && text.trim()) clips.push({ text, source: typeof source === "string" ? source : undefined });
    }
  }
  return clips.slice(0, 3);
}

function focusFor(input: FarmerInput): ResolvedFocus {
  const base = resolveFocus(input.message, input.screen, input.sessionId);
  const understanding = input.understanding;
  if (!understanding) return base;
  const priceTask = understanding.task === "price_lookup" || understanding.task === "price_comparison";
  const card = priceTask && (cardIsSubject(understanding) || base.cardApplies);
  const remembered = priceTask ? recallFocus(input.sessionId) : {};
  const explicitCommodity = base.explicitCommodity ?? blank(understanding.commodity);
  const explicitMarket = base.explicitMarket ?? blank(understanding.market);
  const commodity = card
    ? explicitCommodity || input.screen?.commodityName || base.commodity
    : explicitCommodity || blank(understanding.crop) || remembered.commodity;
  const market = card
    ? explicitMarket || input.screen?.marketName || base.market
    : explicitMarket || remembered.market;
  return {
    commodity,
    market,
    cardApplies: card,
    analysis: priceTask && base.analysis !== "none" ? base.analysis : analysisFromUnderstanding(understanding),
    explicitCommodity,
    explicitMarket,
  };
}

function intentFor(bag: RunBag): Intent {
  if (bag.lane === "deterministic") return "PRICE_LOOKUP";
  if (bag.toolTrace.includes("investigate_crop_problem")) return "CROP_INVESTIGATION";
  if (bag.toolTrace.some((name) => name.includes("price") || name.startsWith("compare_"))) return "PRICE_EXPLANATION";
  return "GENERAL_AGRICULTURE";
}

export async function runFarmerAgent(input: FarmerInput, deps: FarmerDeps): Promise<FarmerOutput> {
  const budgets = deps.budgets ?? DEFAULT_BUDGETS;
  const now = deps.now ?? Date.now;
  const language = input.language ?? "en";
  const initial: RunBag = {
    input,
    language,
    requestId: `req_${randomUUID().slice(0, 8)}`,
    messages: [],
    executed: [],
    capabilities: [...CAPABILITY_GROUPS],
    tasks: [],
    limitations: [],
    text: "",
    route: "agent",
    lane: "agent",
    focus: focusFor(input),
    claims: [],
    evidence: [],
    iteration: 0,
    started: now(),
    webSearches: 0,
    fetches: 0,
    toolTrace: [],
    decideToolCounts: [],
    nodeTrace: [],
    usage: { inputTokens: 0, outputTokens: 0, estimated: false },
    turns: [],
  };

  const graph = new StateGraph(Channel)
    .addNode("prepare_request", () => {
      const bag: RunBag = {
        ...initial,
        nodeTrace: ["prepare_request"],
        messages: [
          { role: "system", content: FARMER_SYSTEM_PROMPT },
          { role: "user", content: farmerUserMessage(input) },
        ],
        capabilities: input.understanding ? groupsForUnderstanding(input.understanding) : withMarketTools(input.message, initial.focus),
      };
      bag.tasks = emitProgress(input.runId, [], "agent.started", { requestId: bag.requestId });
      return { bag };
    })
    .addNode("deterministic_execute", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "deterministic_execute"];
      const target = explicitPriceTarget(input.message, input.screen);
      if (!target) return { bag: { ...bag, route: "compose" as const } };
      bag.focus = { ...bag.focus, commodity: target.commodity, market: target.market };
      const taskId = "price_1";
      bag.tasks = emitProgress(input.runId, [{ id: taskId, type: "get_current_price", goal: toolGoal("get_current_price", target, language), status: "running" }], "tool.started", { tool: "get_current_price" });
      const started = now();
      const envelope = await deps.tools.call("get_current_price", target, {
        prior: [], language, budgets, webSearches: 0, fetches: 0,
      });
      envelope.meta.latencyMs = envelope.meta.latencyMs || now() - started;
      bag.executed = [{ id: taskId, name: "get_current_price", args: target, envelope }];
      bag.toolTrace = ["get_current_price"];
      bag.tasks = emitProgress(input.runId, [{ id: taskId, type: "get_current_price", goal: toolGoal("get_current_price", target, language), status: envelope.status === "OK" ? "complete" : "failed" }], "tool.completed", { tool: "get_current_price", status: envelope.status });
      const options = envelope.status === "AMBIGUOUS" && envelope.data && Array.isArray((envelope.data as { options?: unknown }).options)
        ? (envelope.data as { options: Array<{ id: string; label: string }> }).options
        : undefined;
      if (options && options.length > 0) {
        bag.terminal = ClarificationResponseSchema.parse({
          type: "clarification",
          language,
          entityType: "commodity",
          query: input.message,
          message: envelope.warnings?.[0] || "Which one do you mean?",
          options,
          actions: [],
        });
      } else if (envelope.status === "OK" && isPriceFacts(envelope.data)) {
        bag.terminal = priceResponse(envelope.data, language);
        bag.claims = [priceClaim(envelope.data)];
        bag.evidence = (envelope.evidenceRefs ?? []).map((id) => ({ id, source: "get_current_price", note: "OK" }));
      } else {
        bag.terminal = AnswerResponseSchema.parse({
          type: "answer",
          language,
          content: envelope.warnings?.[0] || NO_VERIFIED_PRICE_MESSAGE,
          limitations: envelope.warnings ?? [],
          usedTools: ["get_current_price"],
          evidence: [],
        });
      }
      bag.lane = "deterministic";
      bag.stopReason = options?.length ? "clarification_required" : envelope.status === "OK" ? "exact_price_resolved" : "price_data_unavailable";
      bag.route = "compose";
      return { bag };
    })
    .addNode("select_capabilities", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "select_capabilities"];
      if (!deps.selectCapabilities) return { bag };
      try {
        const selected = await deps.selectCapabilities(input.message);
        const known = selected.filter((group) => CAPABILITY_GROUPS.includes(group));
        bag.capabilities = known.length ? known : [...CAPABILITY_GROUPS];
      } catch {
        bag.capabilities = [...CAPABILITY_GROUPS];
        bag.limitations.push(language === "en" ? "Tool groups could not be narrowed, so the full tool list was used." : "Tool groups could not be narrowed, so the full tool list was used.");
      }
      return { bag };
    })
    .addNode("agent", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "agent"];
      const elapsed = now() - bag.started;
      if (bag.iteration >= budgets.maxIterations || elapsed > budgets.maxRuntimeMs || bag.executed.length >= budgets.maxToolCalls) {
        bag.limitations.push(budgetLimitation(language));
        bag.stopReason = "budget_exhausted";
        bag.route = "verify";
        return { bag };
      }
      const visible = toolsFor(bag.capabilities);
      bag.messages = foldOldToolMessages(bag.messages);
      const breakdown = contextBreakdown(bag.messages, visible);
      bag.decideToolCounts = [...bag.decideToolCounts, toolMessages(bag.messages)];
      bag.iteration += 1;
      let decision;
      try {
        decision = await deps.chat.decide({ messages: bag.messages, tools: visible });
      } catch (error) {
        if (bag.executed.length === 0) throw error;
        bag.limitations.push(budgetLimitation(language));
        bag.stopReason = "provider_error_partial_answer";
        bag.route = "verify";
        return { bag };
      }
      const inputTokens = decision.inputTokens ?? Math.ceil(JSON.stringify(bag.messages).length / 4);
      const outputTokens = decision.outputTokens ?? Math.ceil((decision.text.length + JSON.stringify(decision.toolCalls).length) / 4);
      bag.usage = {
        inputTokens: bag.usage.inputTokens + inputTokens,
        outputTokens: bag.usage.outputTokens + outputTokens,
        estimated: bag.usage.estimated || decision.inputTokens === undefined,
      };
      bag.turns = [...bag.turns, { operation: "decide", inputTokens: decision.inputTokens, outputTokens: decision.outputTokens, ...breakdown }];
      bag.messages = [...bag.messages, { role: "assistant", content: decision.text, toolCalls: decision.toolCalls }];
      bag.text = decision.text;
      bag.route = decision.toolCalls.length ? "tools" : "verify";
      if (!decision.toolCalls.length) bag.stopReason = "model_answer_ready";
      return { bag };
    })
    .addNode("execute_tools", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "execute_tools"];
      const assistant = [...bag.messages].reverse().find((message) => message.role === "assistant");
      if (!assistant || assistant.role !== "assistant") {
        bag.route = "verify";
        return { bag };
      }
      const toolMessagesOut: FarmerMessage[] = [];
      for (const call of assistant.toolCalls) {
        if (bag.executed.length >= budgets.maxToolCalls) {
          bag.limitations.push(budgetLimitation(language));
          break;
        }
        const goal = toolGoal(call.name, call.args, language);
        const args = bindPriceArgs(call.name, { ...call.args }, bag.focus);
        const place = blank(input.understanding?.location);
        if (place && call.name === "resolve_location" && resolvePlace(place)) args.query = place;
        if (place && call.name === "get_weather_data" && typeof args.location !== "string") args.location = place;
        if (SUBJECT_TOOLS.has(call.name) && !bag.focus.commodity) {
          bag.terminal = AnswerResponseSchema.parse({
            type: "answer",
            language,
            content: clarifySubject(language),
            limitations: [],
            usedTools: [],
            evidence: [],
            sources: [],
            actions: [],
          });
          bag.stopReason = "missing_price_subject";
          bag.route = "compose";
          break;
        }
        bag.tasks = emitProgress(input.runId, [...bag.tasks, { id: call.id, type: call.name, goal, status: "running" }], "tool.started", { tool: call.name });
        const spec = toolByName(call.name);
        const visible = new Set(toolsFor(bag.capabilities).map((tool) => tool.name));
        let envelope;
        if (!spec || !visible.has(call.name)) {
          envelope = { status: "ERROR" as const, warnings: [`${call.name} is not available for this question.`], meta: { tool: call.name, latencyMs: 0 } };
        } else if ((call.name === "discover_sources" || call.name === "discover_images") && bag.webSearches >= budgets.maxWebSearches) {
          envelope = { status: "ERROR" as const, warnings: ["Web search budget is used up."], nextActions: ["answer from the evidence already retrieved"], meta: { tool: call.name, latencyMs: 0 } };
        } else if ((call.name === "inspect_source" || call.name === "inspect_document") && bag.fetches >= budgets.maxFetchedSources) {
          envelope = { status: "ERROR" as const, warnings: ["Source reading budget is used up."], meta: { tool: call.name, latencyMs: 0 } };
        } else {
          const parsed = spec.schema.safeParse(args);
          if (!parsed.success) {
            envelope = { status: "ERROR" as const, warnings: parsed.error.issues.map((issue) => issue.message).slice(0, 4), nextActions: ["call the tool again with valid arguments"], meta: { tool: call.name, latencyMs: 0 } };
          } else {
            const started = now();
            envelope = await deps.tools.call(call.name, parsed.data as Record<string, unknown>, {
              prior: bag.executed,
              language,
              budgets,
              webSearches: bag.webSearches,
              fetches: bag.fetches,
              need: input.understanding ? needFromUnderstanding(input.understanding, undefined, input.message) : undefined,
              judgeEvidence: deps.judgeEvidence,
            });
            envelope.meta = { ...envelope.meta, tool: call.name, latencyMs: envelope.meta?.latencyMs || Math.max(0, now() - started) };
          }
        }
        if (call.name === "discover_sources" || call.name === "discover_images") bag.webSearches += 1;
        if (call.name === "inspect_source" || call.name === "inspect_document") bag.fetches += 1;
        const record: ToolExecutionRecord = { id: call.id, name: call.name, args, envelope };
        bag.executed = [...bag.executed, record];
        bag.toolTrace = [...bag.toolTrace, call.name];
        bag.tasks = emitProgress(input.runId, bag.tasks.map((task) => task.id === call.id ? { ...task, status: envelope.status === "ERROR" ? "failed" as const : envelope.status === "OK" ? "complete" as const : "skipped" as const } : task), "tool.completed", { tool: call.name, status: envelope.status });
        toolMessagesOut.push({ role: "tool", toolCallId: call.id, name: call.name, content: compactToolContent(call.name, envelope) });
        if (envelope.status === "NEEDS_USER" && envelope.data && typeof envelope.data === "object") {
          const data = envelope.data as { sessionId?: string; questionId?: string; questionText?: string; turnIndex?: number; purpose?: string };
          if (data.questionText && data.sessionId && data.questionId) {
            bag.terminal = QuestionResponseSchema.parse({
              type: "question",
              language,
              sessionId: data.sessionId,
              questionId: data.questionId,
              questionText: data.questionText,
              turnIndex: data.turnIndex ?? 1,
              purpose: data.purpose || "The crop investigation needs one more fact.",
              actions: [],
            });
            bag.stopReason = "user_input_required";
            bag.route = "compose";
            bag.messages = [...bag.messages, ...toolMessagesOut];
            return { bag };
          }
        }
      }
      bag.messages = [...bag.messages, ...toolMessagesOut];
      if (bag.terminal) return { bag };
      bag.route = "agent";
      return { bag };
    })
    .addNode("verify", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "verify"];
      if (bag.terminal) return { bag: { ...bag, route: "compose" as const } };
      const relational = /up[- ]country|wet zone|caused|because of|diagnosed|leaf curl virus|\b(use|spray|apply)\b/i.test(bag.text);
      const goal = toolGoal(relational ? "verify_relation" : "verify_claims", {}, language);
      const running = [...bag.tasks, { id: "verify", type: "verify_claims", goal, status: "running" as const }];
      emitProgress(input.runId, running, "verification.started", {});
      const grounded = await groundAnswer(bag.text, bag.executed, language);
      bag.semantic = grounded.semantic;
      bag.text = grounded.text;
      bag.claims = grounded.claims;
      bag.evidence = grounded.evidence;
      bag.limitations = [...new Set([...bag.limitations, ...grounded.limitations])];
      bag.tasks = emitProgress(input.runId, running.map((task) => task.id === "verify" ? { ...task, status: "complete" as const } : task), "verification.completed", { claims: bag.claims.length });
      bag.route = "compose";
      return { bag };
    })
    .addNode("compose_response", (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "compose_response"];
      if (!bag.terminal) {
        const used = [...new Set(bag.toolTrace)];
        const asksForDocuments = /document|source|support|bulletin|ලේඛන|ஆவண/i.test(input.message);
        const spoken = !asksForDocuments && (bag.focus.analysis !== "none" || bag.focus.explicitMarket || bag.focus.cardApplies)
          ? spokenPriceAnalysis(bag.executed, language)
          : undefined;
        const weatherMissing = bag.executed.some((record) => record.name === "get_weather_data" && record.envelope.status === "UNAVAILABLE");
        const place = locatedName(bag.executed) || blank(input.understanding?.location) || "";
        const evidence = evidenceClips(bag.executed);
        let content = spoken || dedupeSentences(bag.text);
        if (input.understanding?.task === "cultivation_recommendation" && (shouldReplaceCultivation(input.understanding, content, language) || evidence.length === 0)) {
          content = cultivationReply(language, place, evidence, weatherMissing, blank(input.understanding.crop) || blank(input.understanding.commodity));
        } else if (input.understanding?.task === "weather" && weatherMissing) {
          content = weatherReply(language, place);
        }
        const replaced = content !== bag.text;
        const limitations = spoken || replaced
          ? bag.limitations.filter((item) => !/single record|එක් වාර්තාවක|ஒரு பதிவில்/.test(item))
          : bag.limitations;
        bag.terminal = AnswerResponseSchema.parse({
          type: "answer",
          language,
          content,
          verifiedClaims: bag.claims,
          limitations: [...new Set(limitations)],
          usedTools: used,
          evidence: bag.evidence,
          sources: [],
          actions: [],
          report: reportFromRecords(bag.executed, [...new Set(limitations)]),
        });
      }
      emitProgress(input.runId, bag.tasks.map((task) => task.status === "running" ? { ...task, status: "complete" as const } : task), "answer.completed", { tools: bag.toolTrace });
      return { bag };
    })
    .addEdge(START, "prepare_request")
    .addConditionalEdges("prepare_request", () => (explicitPriceTarget(input.message, input.screen) ? "deterministic" : "select"), {
      deterministic: "deterministic_execute",
      select: "select_capabilities",
    })
    .addEdge("deterministic_execute", "compose_response")
    .addEdge("select_capabilities", "agent")
    .addConditionalEdges("agent", (state) => state.bag.route, { tools: "execute_tools", verify: "verify" })
    .addConditionalEdges("execute_tools", (state) => state.bag.route, { agent: "agent", compose: "compose_response", verify: "verify" })
    .addEdge("verify", "compose_response")
    .addEdge("compose_response", END);

  const compiled = graph.compile();
  const result = await compiled.invoke({ bag: initial });
  const bag = result.bag;
  const cultivated = input.understanding?.task === "cultivation_recommendation" || input.understanding?.task === "crop_problem" || input.understanding?.task === "weather";
  rememberFocus(input.sessionId, {
    commodity: cultivated ? blank(input.understanding?.crop) || blank(input.understanding?.commodity) : bag.focus.commodity,
    market: cultivated ? undefined : bag.focus.market,
    location: locatedName(bag.executed) || blank(input.understanding?.location),
    task: input.understanding?.task,
  });
  const response = bag.terminal ?? AnswerResponseSchema.parse({
    type: "answer",
    language,
    content: bag.text || NO_VERIFIED_PRICE_MESSAGE,
    limitations: bag.limitations,
    usedTools: bag.toolTrace,
  });
  return {
    requestId: bag.requestId,
    sessionId: input.sessionId,
    intent: intentFor(bag),
    language,
    response,
    claims: bag.claims,
    evidenceCount: bag.evidence.length,
    sourceCount: bag.evidence.length,
    toolTrace: bag.toolTrace,
    decideToolCounts: bag.decideToolCounts,
    execution: {
      nodes: bag.nodeTrace,
      edges: bag.nodeTrace.slice(1).map((node, index) => `${bag.nodeTrace[index]}->${node}`),
      stopReason: bag.stopReason ?? "answer_composed",
    },
    usage: bag.usage,
    turns: bag.turns,
    semantic: bag.semantic,
  };
}
