import { randomUUID } from "node:crypto";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import type { PublicTask } from "../../api/agent-progress.js";
import type { Intent } from "../../schemas/intent.js";
import { AnswerResponseSchema, ClarificationResponseSchema, QuestionResponseSchema } from "../../schemas/response.js";
import { NO_VERIFIED_PRICE_MESSAGE } from "../../tools/price/index.js";
import { groupsForQuestion, toolByName, toolsFor } from "./catalog.js";
import { askedWarnings, districtInText, situationFallbackIn, withSituationFallback } from "./warning-fallback.js";
import { cultivationReply, dedupeSentences, observedWeatherReply, shouldReplaceCultivation, weatherReply } from "./answer-quality.js";
import { isPriceReasonQuestion, priceMovementSummary, priceMovementTarget, type PriceMovement } from "./price-movement.js";
import { spokenPriceAnalysis } from "./analysis-answer.js";
import { applyPriceFocus, priceFollowup, recallFocus, rememberFocus, resolveFocus, type ResolvedFocus } from "./conversation.js";
import { askForecastCrop, forecastAnswer, forecastTarget, isForecastQuestion, noForecastAnswer, type PriceForecast } from "./price-forecast.js";
import { emitProgress, toolGoal } from "./progress.js";
import { FARMER_SYSTEM_PROMPT, farmerUserMessage } from "./prompt.js";
import { explicitPriceTarget } from "./references.js";
import { resolvePlace } from "./locations.js";
import { needFromUnderstanding } from "./relevance.js";
import { analysisFromUnderstanding, blank, cardIsSubject, groupsForUnderstanding } from "./understanding.js";
import { isPriceFacts, priceClaim, priceResponse } from "./price-answer.js";
import { compactToolContent, contextBreakdown, foldOldToolMessages } from "./evidence-scope.js";
import { answerText, checkedAnswer, clipLine, pesticideNote, presentedReport, removedStatementsNote, type AskFarmer, type CheckedAnswer } from "./presentation.js";
import { reportFromRecords } from "./report.js";
import {
  answersPendingQuestion, isShortMessage, keepCase, noteAnswer, noteFarmer, noteFindings, noteQuestion, openCase, recallCase,
  MAX_CASE_QUESTIONS, type CaseFinding, type ResearchCase,
} from "./research-case.js";
import { budgetLimitation, cropsIn, groundAnswer, groundPresentation, groundResearchText, isRemovalNote, pestsIn, unwrittenAnswer } from "./verify.js";
import { logger } from "../../observability/logger.js";
import {
  CAPABILITY_GROUPS,
  DEFAULT_BUDGETS,
  photoRecord,
  type CapabilityGroup,
  type FarmerDeps,
  type FarmerInput,
  type FarmerMessage,
  type FarmerOutput,
  type ToolExecutionRecord,
  type ToolEnvelope,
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
  /** The question the model asked this turn, when it needs a fact before researching. */
  asked?: AskFarmer;
  /** The answer the model presented, then the same answer after checking. */
  presented?: CheckedAnswer;
  /** Set once a reply that arrived empty has been asked for again. */
  nudged?: boolean;
  /** Set once a weather follow-up that reused an earlier reading has been asked to fetch again. */
  weatherNudged?: boolean;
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

function toolArguments(args: Record<string, unknown>): string {
  return JSON.stringify(Object.entries(args).sort(([a], [b]) => a.localeCompare(b)));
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
const CARRIED_ID = "earlier:";

/** Tool calls made in this turn. Results carried over from earlier turns of the case do not use the budget. */
function ranThisTurn(bag: RunBag): number {
  return bag.executed.filter((record) => !record.id.startsWith(CARRIED_ID)).length;
}

function asksCurrentWeather(message: string): boolean {
  return /\bweather\b|\brain\b|කාලගුණ|වැස්ස|வானிலை|மழை/i.test(message);
}

function earlierWeather(research: ResearchCase | undefined): CaseFinding | undefined {
  return research?.findings.find((finding) => finding.tool === "get_weather_data");
}

/** Results from earlier turns of the case, restored as records so the model can use them without calling again. */
function carriedRecords(research: ResearchCase | undefined, message: string): ToolExecutionRecord[] {
  const dropWeather = asksCurrentWeather(message);
  return (research?.findings ?? []).flatMap((finding, index) => {
    // A question that asks to check the weather must not be answered from an earlier reading.
    if (dropWeather && finding.tool === "get_weather_data") return [];
    try {
      const parsed = JSON.parse(finding.content) as Pick<ToolEnvelope, "status" | "data" | "warnings" | "nextActions" | "evidenceRefs" | "meta">;
      // A warning status belongs to the question that asked for it.
      if (parsed.data && typeof parsed.data === "object") delete (parsed.data as { warningStatus?: unknown }).warningStatus;
      // A later question about current weather must not treat an earlier reading as fresh.
      if (finding.tool === "get_weather_data" && parsed.data && typeof parsed.data === "object") {
        const weather = parsed.data as { observedAt?: unknown; freshness?: unknown };
        weather.freshness = {
          restoredFromEarlierTurn: true,
          observedAt: typeof weather.observedAt === "string" ? weather.observedAt : null,
          note: "This weather reading was fetched earlier in this case. It is not a current observation. Call get_weather_data again before answering a question about current weather.",
        };
      }
      return [{
        id: `${CARRIED_ID}${index}`, name: finding.tool, args: finding.args,
        envelope: {
          status: parsed.status, data: parsed.data, warnings: parsed.warnings, nextActions: parsed.nextActions,
          evidenceRefs: parsed.evidenceRefs, meta: { tool: finding.tool, latencyMs: 0, cacheHit: true },
        },
      } satisfies ToolExecutionRecord];
    } catch {
      return [];
    }
  });
}

/** The earlier results as model messages: one assistant call and its tool replies. */
function carriedMessages(records: ToolExecutionRecord[]): FarmerMessage[] {
  if (!records.length) return [];
  return [
    { role: "assistant", content: "", toolCalls: records.map((record) => ({ id: record.id, name: record.name, args: record.args })) },
    ...records.map((record) => ({ role: "tool" as const, toolCallId: record.id, name: record.name, content: compactToolContent(record.name, record.envelope) })),
  ];
}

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

/** How often one tool may run in a turn. Repeating a search rarely adds evidence and costs the farmer time. */
const USES_PER_TURN: Record<string, number> = {
  read_crop_guide: 5, search_rag: 2, investigate_crop_problem: 2, discover_images: 2, get_weather_data: 2, inspect_source: 4,
};
const DEFAULT_USES_PER_TURN = 4;

function usesLeft(bag: RunBag, name: string): boolean {
  return bag.executed.filter((record) => record.name === name && !record.id.startsWith(CARRIED_ID)).length < (USES_PER_TURN[name] ?? DEFAULT_USES_PER_TURN);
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
    ? explicitCommodity || base.commodity || input.screen?.commodityName
    : explicitCommodity || blank(understanding.crop) || remembered.commodity;
  const market = card
    ? explicitMarket || base.market || input.screen?.marketName
    : explicitMarket || remembered.market;
  return {
    commodity,
    market,
    cardApplies: card,
    analysis: priceTask && base.analysis !== "none" ? base.analysis : analysisFromUnderstanding(understanding),
    explicitCommodity,
    explicitMarket,
    observation: commodity === remembered.commodity && market === remembered.market ? remembered.observation : undefined,
  };
}

function intentFor(bag: RunBag): Intent {
  if (bag.lane === "deterministic") return "PRICE_LOOKUP";
  if (bag.toolTrace.includes("investigate_crop_problem") || bag.toolTrace.includes("read_crop_guide") || bag.executed.some((record) => record.name === "analyze_photo")) return "CROP_INVESTIGATION";
  if (bag.nodeTrace.includes("forecast_price") || bag.toolTrace.includes("get_market_statistics")) return "PRICE_EXPLANATION";
  if (bag.toolTrace.some((name) => name.includes("price") || name.startsWith("compare_"))) return "PRICE_EXPLANATION";
  return "GENERAL_AGRICULTURE";
}

/**
 * One more decision with present_answer alone: either the research budget is spent, or the model has just
 * written the answer as a message and is asked to put the same answer into the tool. A model that cannot
 * do it leaves the records (and, for a written answer, its text) as they are.
 */
async function presentWhatWasFound(bag: RunBag, deps: FarmerDeps, instruction: string): Promise<void> {
  const present = toolByName("present_answer");
  if (!present || !deps.chat) return;
  try {
    const decision = await deps.chat.decide({
      messages: [...foldOldToolMessages(bag.messages), { role: "user", content: instruction }],
      tools: [present],
      requestId: bag.requestId,
    });
    const inputTokens = decision.inputTokens ?? Math.ceil(JSON.stringify(bag.messages).length / 4);
    const outputTokens = decision.outputTokens ?? Math.ceil((decision.text.length + JSON.stringify(decision.toolCalls)).length / 4);
    bag.usage = { inputTokens: bag.usage.inputTokens + inputTokens, outputTokens: bag.usage.outputTokens + outputTokens, estimated: bag.usage.estimated || decision.inputTokens === undefined };
    const call = decision.toolCalls.find((candidate) => candidate.name === "present_answer");
    const parsed = call ? present.schema.safeParse(call.args) : undefined;
    if (parsed?.success) {
      bag.presented = checkedAnswer(parsed.data as Parameters<typeof checkedAnswer>[0], bag.executed);
      logger.debug({ requestId: bag.requestId, answer: parsed.data }, "Model presented an answer");
    }
    bag.text = decision.text || bag.text;
  } catch {
    // The records already retrieved are shown with the step-limit note.
  }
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
  const exact = explicitPriceTarget(input.message, input.screen);
  const followup = priceFollowup(input.message, initial.focus);
  const forecast = isForecastQuestion(input);
  const priceReason = !forecast && isPriceReasonQuestion(input.message, Boolean(input.screen?.commodityName || recallFocus(input.sessionId).commodity));
  const priceTask = input.understanding?.task === "price_lookup" || input.understanding?.task === "price_comparison";
  // The case the farmer is working on: carried over when this message answers a question or adds to it.
  const priorCase = recallCase(input.sessionId);
  const research: ResearchCase | undefined =
    priorCase && (answersPendingQuestion(priorCase, input.message) || isShortMessage(input.message)) ? priorCase : undefined;
  const farmerWords = [input.message, ...(research?.turns.filter((turn) => turn.who === "farmer") ?? []).map((turn) => turn.text)].join(" ");
  const mentionedCrops = cropsIn(farmerWords);
  const mentionedPests = pestsIn(farmerWords);
  const researchGroups = (understanding: FarmerInput["understanding"]): CapabilityGroup[] =>
    [...new Set<CapabilityGroup>([...(understanding ? groupsForUnderstanding(understanding) : []), "RESEARCH", "CROP", "DOCUMENT", "IMAGE", "WEATHER"])];

  const weatherFollowUp = Boolean(research && asksCurrentWeather(input.message) && earlierWeather(research));
  const carried = carriedRecords(research, input.message);
  const weatherPlace = String(earlierWeather(research)?.args.location ?? "").trim();
  // What the photo check saw counts as something the farmer reported seeing, for the model and for the checks.
  const observed = input.photo ? [photoRecord(input.photo)] : [];
  const graph = new StateGraph(Channel)
    .addNode("prepare_request", () => {
      const bag: RunBag = {
        ...initial,
        nodeTrace: ["prepare_request"],
        messages: [
          { role: "system", content: FARMER_SYSTEM_PROMPT },
          { role: "user", content: farmerUserMessage(input, research) },
          ...(weatherFollowUp
            ? [{ role: "user" as const, content: `An earlier weather reading in this case is not current. Call get_weather_data${weatherPlace ? ` for ${weatherPlace}` : ""} before answering.` }]
            : []),
          ...(carried.length
            ? [
              { role: "user" as const, content: weatherFollowUp
                ? "Results of research already done earlier in this case follow. Use them and do not repeat a call unless you need something they did not give. Weather was left out because the earlier reading is not current."
                : "Results of research already done earlier in this case follow. Use them and do not repeat a call unless you need something they did not give." },
              ...carriedMessages(carried),
            ]
            : []),
        ],
        executed: [...carried, ...observed],
        capabilities: (() => {
          const groups = research?.pending
            ? researchGroups(research.understanding)
            : input.understanding ? groupsForUnderstanding(input.understanding) : withMarketTools(input.message, initial.focus);
          return weatherFollowUp && !groups.includes("WEATHER") ? [...groups, "WEATHER"] : groups;
        })(),
      };
      // The photo check already ran before the agent; it stays in the activity list as a completed step.
      bag.tasks = emitProgress(input.runId, observed.length
        ? [{ id: "photo", type: "analyze_photo", goal: toolGoal("analyze_photo", {}, language), status: "complete" }]
        : [], "agent.started", { requestId: bag.requestId });
      return { bag };
    })
    .addNode("deterministic_execute", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "deterministic_execute"];
      const action = exact ? { name: "get_current_price", args: exact } : followup;
      if (!action) return { bag: { ...bag, route: "compose" as const } };
      const { name: tool, args } = action;
      const matchesCard = args.commodity === input.screen?.commodityName && args.market === input.screen?.marketName;
      const target = tool === "compare_periods" && "span" in args && args.span === "year"
        ? { ...args, date: matchesCard ? input.screen?.observedDate : bag.focus.observation?.observedDate,
            unit: matchesCard ? input.screen?.unit : bag.focus.observation?.unit }
        : args;
      bag.focus = { ...bag.focus, commodity: target.commodity, market: target.market };
      const taskId = "price_1";
      bag.tasks = emitProgress(input.runId, [{ id: taskId, type: tool, goal: toolGoal(tool, target, language), status: "running" }], "tool.started", { tool });
      const started = now();
      const envelope = await deps.tools.call(tool, target, {
        prior: [], language, budgets, webSearches: 0, fetches: 0, priceObservation: bag.focus.observation,
      });
      envelope.meta.latencyMs = envelope.meta.latencyMs || now() - started;
      bag.executed = [{ id: taskId, name: tool, args: target, envelope }];
      bag.toolTrace = [tool];
      bag.tasks = emitProgress(input.runId, bag.tasks.map((task) => ({ ...task, status: envelope.status === "OK" ? "complete" : envelope.status === "ERROR" || envelope.status === "UNAVAILABLE" ? "failed" : "skipped" })), "tool.completed", { tool, status: envelope.status });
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
      } else if (!exact) {
        bag.terminal = AnswerResponseSchema.parse({
          type: "answer", language,
          content: spokenPriceAnalysis(bag.executed, language) ?? NO_VERIFIED_PRICE_MESSAGE,
          usedTools: [tool],
          report: reportFromRecords(bag.executed, []),
        });
        bag.evidence = (envelope.evidenceRefs ?? []).map((id) => ({ id, source: tool, note: "OK" }));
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
      if (exact) bag.lane = "deterministic";
      bag.stopReason = options?.length ? "clarification_required" : envelope.status !== "OK" ? "price_data_unavailable" : exact ? "exact_price_resolved" : "price_comparison_resolved";
      bag.route = "compose";
      return { bag };
    })
    .addNode("explain_price_movement", async (state) => {
      const bag = state.bag;
      bag.nodeTrace.push("explain_price_movement");
      const target = priceMovementTarget(input);
      const t = language === "si" ? {
        missing: "මේ වෙළඳපොළට සහ දිනයට තහවුරු කළ තොග මිල වාර්තාවක් ලැබුණේ නැහැ.",
        uncertain: "මේ බෝගයට සහ මේ වෙළඳපොළට අදාළ මිල වෙනසට හේතුව තහවුරු කරන වාර්තාවක් සොයාගත නොහැකි විය.",
        next: "වෙළඳපොළට පැමිණි තොග ප්‍රමාණය සහ බෝගයේ ශ්‍රේණිය ගැන වෙළඳපොළෙන් විමසන්න. වැඩි මිල දින කිහිපයක් පවතිනවාදැයි ඉදිරි වාර්තාවලින් බලන්න.",
        attributed: "මූලාශ්‍රයේ සඳහන් හේතුව",
      } : language === "ta" ? {
        missing: "இந்தச் சந்தைக்கும் தேதிக்கும் உறுதிப்படுத்தப்பட்ட மொத்த விலைப் பதிவு கிடைக்கவில்லை.",
        uncertain: "இந்தப் பயிரின் விலை மாற்றத்திற்கான காரணத்தை இந்தச் சந்தையில் உறுதிப்படுத்தும் அறிக்கை கிடைக்கவில்லை.",
        next: "சந்தைக்கு வந்த சரக்கின் அளவையும் பயிர்த் தரத்தையும் சந்தையில் விசாரிக்கவும். அடுத்த அறிக்கைகளிலும் அதிக விலை தொடர்கிறதா என்று பாருங்கள்.",
        attributed: "ஆதாரத்தில் குறிப்பிடப்பட்ட காரணம்",
      } : {
        missing: "I could not verify a wholesale price for this market and date.",
        uncertain: "I could not verify a cause for this crop and market in the sources available for that date.",
        next: "Ask the market about arrivals and grade for the quote, and use the next bulletins to see whether the higher price holds.",
        attributed: "The source reports this reason",
      };
      async function execute(name: string, args: Record<string, unknown>, goal: string) {
        const id = name;
        bag.tasks = emitProgress(input.runId, [...bag.tasks, { id, type: name, goal, status: "running" }], "tool.started", { tool: name });
        const envelope = await deps.tools.call(name, args, {
          prior: bag.executed, language, budgets: deps.budgets ?? { ...DEFAULT_BUDGETS, maxFetchedSources: 4 },
          webSearches: 0, fetches: 0,
        });
        bag.executed.push({ id, name, args, envelope });
        bag.toolTrace.push(name);
        bag.tasks = emitProgress(input.runId, bag.tasks.map((task) => task.id === id ? {
          ...task, status: envelope.status === "OK" ? "complete" : envelope.status === "NO_DATA" ? "skipped" : "failed",
        } : task), "tool.completed", { tool: name, status: envelope.status });
        return envelope;
      }
      if (!target.commodity || !target.market) {
        bag.text = clarifySubject(language);
        bag.stopReason = "price_subject_required";
        return { bag };
      }

      const price = await execute("get_price_movement", target, language === "si" ? "මෑත තොග මිල පරීක්ෂා කරමින්" :
        language === "ta" ? "சமீப மொத்த விலைகளைப் பார்க்கிறது" : "Checking recent wholesale observations");
      if (price.status !== "OK" || !isPriceFacts(price.data)) {
        bag.text = t.missing;
        bag.stopReason = "price_movement_unavailable";
        return { bag };
      }

      const movement = price.data as PriceMovement;
      bag.focus = { ...bag.focus, commodity: movement.productName, market: movement.marketName, observation: movement };
      const research = await execute("research_price_drivers", { commodity: movement.productName, market: movement.marketName },
        language === "si" ? "මිල වෙනස ගැන වාර්තා සොයමින්" : language === "ta" ? "விலை மாற்றம் பற்றிய அறிக்கைகளைத் தேடுகிறது" : "Reading bulletins and checking market reports for a cause");
      const evidence = research.data as { blocks?: Array<{ text: string; source?: string }> } | undefined;
      const cause = research.status === "OK" ? evidence?.blocks?.[0] : undefined;
      bag.text = [
        priceMovementSummary(movement, language),
        cause ? `${t.attributed} (${cause.source ?? "HARTI"}). “${cause.text}”` : t.uncertain,
        ...(!cause ? [t.next] : []),
      ].join("\n\n");
      bag.claims = [{ ...priceClaim(movement), matchedEvidenceIds: [`price:${movement.priceRowId}`] }];
      bag.evidence = bag.executed.flatMap((record) => (record.envelope.evidenceRefs ?? []).map((id) => ({ id, source: record.name, note: record.envelope.status })));
      bag.stopReason = cause ? "documented_price_driver" : "price_driver_unconfirmed";
      return { bag };
    })
    .addNode("forecast_price", async (state) => {
      const bag = state.bag;
      bag.nodeTrace.push("forecast_price");
      const target = forecastTarget(input);
      bag.focus = { ...bag.focus, commodity: target.commodity, market: target.market };
      if (!target.commodity) {
        const { message, options } = askForecastCrop(language);
        bag.terminal = ClarificationResponseSchema.parse({
          type: "clarification", language, entityType: "commodity", query: input.message, message,
          options: options.map((label, index) => ({ id: `option_${index + 1}`, label })), actions: [],
        });
        bag.stopReason = "forecast_subject_required";
        return { bag };
      }
      const tool = "get_price_forecast";
      const args = { commodity: target.commodity, ...(target.market ? { market: target.market } : {}) };
      const task = { id: tool, type: tool, goal: toolGoal(tool, args, language) };
      bag.tasks = emitProgress(input.runId, [{ ...task, status: "running" }], "tool.started", { tool });
      const envelope = await deps.tools.call(tool, args, { prior: [], language, budgets, webSearches: 0, fetches: 0 });
      const ok = envelope.status === "OK";
      bag.executed = [{ id: tool, name: tool, args, envelope }];
      bag.toolTrace = [tool];
      bag.tasks = emitProgress(input.runId, [{ ...task, status: ok ? "complete" : envelope.status === "ERROR" ? "failed" : "skipped" }], "tool.completed", { tool, status: envelope.status });
      bag.evidence = (envelope.evidenceRefs ?? []).map((id) => ({ id, source: tool, note: envelope.status }));
      bag.terminal = AnswerResponseSchema.parse({
        type: "answer", language, usedTools: [tool], evidence: bag.evidence,
        content: ok ? forecastAnswer(envelope.data as PriceForecast, language) : noForecastAnswer({ commodity: target.commodity, market: target.market }, language, envelope.status === "ERROR"),
      });
      bag.stopReason = ok ? "forecast_answered" : "forecast_unavailable";
      return { bag };
    })
    .addNode("select_capabilities", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "select_capabilities"];
      if (!deps.selectCapabilities) return { bag };
      try {
        const selected = await deps.selectCapabilities(input.message);
        const known = selected.filter((group) => CAPABILITY_GROUPS.includes(group));
        const selectedForRequest = input.understanding ? known.filter((group) => bag.capabilities.includes(group)) : known;
        if (selectedForRequest.length) bag.capabilities = selectedForRequest;
      } catch {
        // Keep the request's existing capability groups if the optional selection call fails.
      }
      return { bag };
    })
    .addNode("agent", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "agent"];
      const elapsed = now() - bag.started;
      if (bag.iteration >= budgets.maxIterations || elapsed > budgets.maxRuntimeMs || ranThisTurn(bag) >= budgets.maxToolCalls) {
        bag.limitations.push(budgetLimitation(language));
        bag.stopReason = "budget_exhausted";
        // The research is over; the farmer still gets an answer from what was found.
        if (bag.executed.length) await presentWhatWasFound(bag, deps, "That is all the research for this answer. Call present_answer now with what you have, and say in the limitations what you could not confirm.");
        bag.route = "verify";
        return { bag };
      }
      // The model may ask only while a session can carry the answer back, and only up to the case limit.
      const canAsk = Boolean(input.sessionId) && (research?.questions ?? 0) < MAX_CASE_QUESTIONS;
      const visible = toolsFor(bag.capabilities).filter((tool) => canAsk || tool.name !== "ask_farmer");
      bag.messages = foldOldToolMessages(bag.messages);
      const breakdown = contextBreakdown(bag.messages, visible);
      bag.decideToolCounts = [...bag.decideToolCounts, toolMessages(bag.messages)];
      bag.iteration += 1;
      let decision;
      try {
        decision = await deps.chat.decide({ messages: bag.messages, tools: visible, requestId: bag.requestId });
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
      if (!decision.toolCalls.length && !priceTask) logger.debug({ requestId: bag.requestId, tools: bag.toolTrace, text: decision.text.slice(0, 2000) }, "Model answered in text after research");
      // A reply that arrived empty, without text or a call, would end as an empty answer. It is asked for once more.
      const fetchedWeather = bag.executed.some((record) => record.name === "get_weather_data" && !record.id.startsWith(CARRIED_ID));
      if (weatherFollowUp && !fetchedWeather && !decision.toolCalls.some((call) => call.name === "get_weather_data") && visible.some((tool) => tool.name === "get_weather_data")) {
        if (!bag.weatherNudged) {
          bag.weatherNudged = true;
          bag.messages = [...bag.messages, { role: "user", content: `The earlier weather reading is not current. Call get_weather_data${weatherPlace ? ` for ${weatherPlace}` : ""} now, then answer.` }];
          bag.route = "agent";
          return { bag };
        }
        // The follow-up asked for the weather and the model still answered from the earlier reading.
        bag.messages = [...bag.messages, { role: "assistant", content: "", toolCalls: [{ id: "weather-refresh", name: "get_weather_data", args: weatherPlace ? { location: weatherPlace } : {} }] }];
        bag.route = "tools";
        return { bag };
      }
      if (!decision.toolCalls.length && !decision.text.trim() && !bag.nudged && visible.some((tool) => tool.name === "present_answer") && ranThisTurn(bag) > (input.photo ? 1 : 0)) {
        bag.nudged = true;
        bag.messages = [...bag.messages, { role: "user", content: "Your last reply arrived empty. Call present_answer now with the answer: the direct answer in summary, each list under a heading in sections, up to four facts as metrics, the pictures that came from tool results, and what is not confirmed in limitations." }];
        bag.route = "agent";
        return { bag };
      }
      bag.route = decision.toolCalls.length ? "tools" : "verify";
      if (!decision.toolCalls.length) {
        bag.stopReason = "model_answer_ready";
        // An answer written as a message is asked for once more in the tool, which gives it headings,
        // numbered steps, tiles and pictures. A short message may be a question to the farmer and is left alone.
        if (decision.text.trim().length >= 240 && ranThisTurn(bag) > (input.photo ? 1 : 0) && now() - bag.started < budgets.maxRuntimeMs) {
          await presentWhatWasFound(bag, deps, "Put the answer you just wrote into present_answer without changing what it says: the direct answer in summary, each list under a heading in sections (kind steps when the order matters), up to four facts as metrics, the pictures that came from tool results, and what is not confirmed in limitations. Call present_answer and write nothing else.");
          if (bag.presented) bag.stopReason = "answer_presented";
        }
      }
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
        if (ranThisTurn(bag) >= budgets.maxToolCalls || now() - bag.started > budgets.maxRuntimeMs) {
          bag.limitations.push(budgetLimitation(language));
          break;
        }
        const args = bindPriceArgs(call.name, { ...call.args }, bag.focus);
        const place = locatedName(bag.executed) || blank(input.understanding?.location);
        if (place && call.name === "resolve_location" && resolvePlace(place)) args.query = place;
        if (place && call.name === "get_weather_data" && (input.understanding?.task === "weather" || typeof args.location !== "string")) args.location = place;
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
        const spec = toolByName(call.name);
        const visible = new Set(toolsFor(bag.capabilities).map((tool) => tool.name));
        const parsed = spec?.schema.safeParse(args);
        const parsedArgs = parsed?.success ? parsed.data as Record<string, unknown> : undefined;
        const prior = parsedArgs && bag.executed.find((record) => record.name === call.name && record.envelope.status !== "ERROR" && toolArguments(record.args) === toolArguments(parsedArgs));
        if (visible.has(call.name) && prior) {
          toolMessagesOut.push({ role: "tool", toolCallId: call.id, name: call.name, content: compactToolContent(call.name, prior.envelope) });
          continue;
        }
        const goal = toolGoal(call.name, args, language);
        bag.tasks = emitProgress(input.runId, [...bag.tasks, { id: call.id, type: call.name, goal, status: "running" }], "tool.started", { tool: call.name });
        let envelope;
        if (!spec || !visible.has(call.name)) {
          envelope = { status: "ERROR" as const, warnings: [`${call.name} is not available for this question.`], meta: { tool: call.name, latencyMs: 0 } };
        } else if (!usesLeft(bag, call.name)) {
          envelope = {
            status: "ERROR" as const,
            warnings: [`${call.name} has already been used ${USES_PER_TURN[call.name] ?? DEFAULT_USES_PER_TURN} times for this answer. More calls will not add evidence.`],
            nextActions: ["use the results you already have", "call present_answer"],
            meta: { tool: call.name, latencyMs: 0 },
          };
        } else if ((call.name === "discover_sources" || call.name === "discover_images") && bag.webSearches >= budgets.maxWebSearches) {
          envelope = { status: "ERROR" as const, warnings: ["Web search budget is used up."], nextActions: ["answer from the evidence already retrieved"], meta: { tool: call.name, latencyMs: 0 } };
        } else if ((call.name === "inspect_source" || call.name === "inspect_document") && bag.fetches >= budgets.maxFetchedSources) {
          envelope = { status: "ERROR" as const, warnings: ["Source reading budget is used up."], meta: { tool: call.name, latencyMs: 0 } };
        } else {
          if (!parsedArgs) {
            // A call marked incomplete arrived cut off at the model's length limit; its arguments were unusable.
            const incomplete = call.id.startsWith("incomplete_");
            envelope = {
              status: "ERROR" as const,
              warnings: incomplete
                ? ["The answer was too long to send in one piece and arrived incomplete. Call the tool again with a shorter answer: at most four sections of at most six short lines."]
                : parsed && !parsed.success ? parsed.error.issues.map((issue) => issue.message).slice(0, 4) : [],
              nextActions: [incomplete ? "call the tool again with a shorter answer" : "call the tool again with valid arguments"],
              meta: { tool: call.name, latencyMs: 0 },
            };
          } else if (call.name === "ask_farmer") {
            // Not a data tool: the turn ends with the model's own question and the case waits for the reply.
            const asked = parsedArgs as AskFarmer;
            const options = [...new Set(asked.options.map((option) => option.trim()).filter(Boolean))].slice(0, 5);
            if (options.length < 2) {
              toolMessagesOut.push({ role: "tool", toolCallId: call.id, name: call.name, content: JSON.stringify({ status: "ERROR", warnings: ["Give two to five different options."], nextActions: ["call ask_farmer again"] }) });
              continue;
            }
            // A chip with a long label wraps badly on a phone; the question stays one or two lines.
            bag.asked = { question: clipLine(asked.question, 240), options: options.map((option) => clipLine(option, 48)), missing: asked.missing };
            bag.stopReason = "asked_farmer";
            bag.route = "compose";
            bag.terminal = ClarificationResponseSchema.parse({
              type: "clarification",
              language,
              entityType: "situation",
              query: input.message,
              message: bag.asked.question,
              options: options.map((label, index) => ({ id: `option_${index + 1}`, label })),
              actions: [],
            });
            break;
          } else if (call.name === "present_answer") {
            bag.presented = checkedAnswer(parsedArgs as Parameters<typeof checkedAnswer>[0], bag.executed);
            bag.text = answerText(bag.presented);
            logger.debug({ requestId: bag.requestId, answer: parsedArgs }, "Model presented an answer");
            bag.stopReason = "answer_presented";
            bag.route = "verify";
            break;
          } else {
            const started = now();
            envelope = await deps.tools.call(call.name, parsedArgs, {
              prior: bag.executed,
              language,
              budgets,
              webSearches: bag.webSearches,
              fetches: bag.fetches,
              priceObservation: bag.focus.observation,
              need: input.understanding ? needFromUnderstanding(input.understanding, undefined, input.message) : undefined,
              judgeEvidence: deps.judgeEvidence,
            });
            envelope.meta = { ...envelope.meta, tool: call.name, latencyMs: envelope.meta?.latencyMs || Math.max(0, now() - started) };
          }
        }
        if (call.name === "discover_sources" || call.name === "discover_images") bag.webSearches += 1;
        if (call.name === "inspect_source" || call.name === "inspect_document") bag.fetches += 1;
        const record: ToolExecutionRecord = { id: call.id, name: call.name, args: parsedArgs ?? args, envelope };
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
      if (bag.terminal || bag.presented) return { bag };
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
      if (bag.presented) {
        const grounded = await groundPresentation(bag.presented, bag.executed, language, { mentionedCrops, mentionedPests });
        bag.presented = grounded.answer;
        bag.text = answerText(grounded.answer);
        bag.semantic = grounded.semantic;
        bag.claims = grounded.claims;
        bag.evidence = grounded.evidence;
        bag.limitations = [...new Set([...bag.limitations, ...grounded.limitations])];
      } else if (bag.executed.length && !priceReason && !priceTask) {
        // Advice the model wrote as text after researching. It is checked like a presented answer.
        const grounded = await groundResearchText(bag.text, bag.executed, language, { mentionedCrops, mentionedPests });
        bag.semantic = grounded.semantic;
        bag.text = grounded.text;
        bag.claims = grounded.claims;
        bag.evidence = grounded.evidence;
        bag.limitations = [...new Set([...bag.limitations, ...grounded.limitations])];
      }
      bag.tasks = emitProgress(input.runId, running.map((task) => task.id === "verify" ? { ...task, status: "complete" as const } : task), "verification.completed", { claims: bag.claims.length });
      bag.route = "compose";
      return { bag };
    })
    .addNode("compose_response", async (state) => {
      const bag = state.bag;
      bag.nodeTrace = [...bag.nodeTrace, "compose_response"];
      if (!bag.terminal && bag.presented) {
        const text = answerText(bag.presented) || unwrittenAnswer(language, bag.executed);
        const sprayNote = pesticideNote(text, language);
        // What the model could not confirm comes first; everything the checks removed is one line at the end.
        const removed = bag.limitations.filter(isRemovalNote).length;
        const limitations = [...new Set([
          ...bag.presented.limitations,
          ...(sprayNote ? [sprayNote] : []),
          ...bag.limitations.filter((line) => !isRemovalNote(line)),
          ...(removed ? [removedStatementsNote(removed, language)] : []),
        ])];
        bag.terminal = AnswerResponseSchema.parse({
          type: "answer",
          language,
          content: text,
          verifiedClaims: bag.claims,
          limitations,
          usedTools: [...new Set(bag.toolTrace)],
          evidence: bag.evidence,
          sources: [],
          actions: [],
          report: presentedReport(bag.presented, bag.executed, limitations, input.understanding && {
            task: input.understanding.task,
            cardRelevant: input.understanding.cardRelevant,
          }),
        });
      }
      if (!bag.terminal) {
        const used = [...new Set(bag.toolTrace)];
        const sprayNote = pesticideNote(bag.text, language);
        const asksForDocuments = /document|source|support|bulletin|ලේඛන|ஆவண/i.test(input.message);
        const spoken = !priceReason && !asksForDocuments && (bag.focus.analysis !== "none" || bag.focus.explicitMarket || bag.focus.cardApplies)
          ? spokenPriceAnalysis(bag.executed, language)
          : undefined;
        const weatherMissing = bag.executed.some((record) => record.name === "get_weather_data" && record.envelope.status === "UNAVAILABLE");
        const place = locatedName(bag.executed) || blank(input.understanding?.location) || "";
        const evidence = evidenceClips(bag.executed);
        const grounded = priceReason ? bag.text.trim() : dedupeSentences(bag.text);
        let replacement = spoken;
        if (input.understanding?.task === "cultivation_recommendation" && (shouldReplaceCultivation(input.understanding, grounded, language) || evidence.length === 0)) {
          replacement = cultivationReply(language, place, evidence, weatherMissing, blank(input.understanding.crop) || blank(input.understanding.commodity));
        } else if (input.understanding?.task === "weather") {
          replacement = observedWeatherReply(bag.executed, language) ?? (weatherMissing ? weatherReply(language, place) : undefined);
        }
        const limitations = [...new Set([
          ...(replacement ? bag.limitations.filter((item) => !/single record|එක් වාර්තාවක|ஒரு பதிவில்/.test(item)) : bag.limitations),
          ...(sprayNote ? [sprayNote] : []),
        ])];
        if (replacement) bag.claims = [];
        bag.terminal = AnswerResponseSchema.parse({
          type: "answer",
          language,
          content: replacement ?? grounded,
          verifiedClaims: bag.claims,
          limitations: [...new Set(limitations)],
          usedTools: used,
          evidence: bag.evidence,
          sources: [],
          actions: [],
          report: reportFromRecords(bag.executed, [...new Set(limitations)]),
        });
      }
      if (bag.terminal?.type === "answer" && askedWarnings(input.message).length) {
        const current = bag.executed.filter((record) => !record.id.startsWith(CARRIED_ID));
        let fallback = situationFallbackIn(current);
        if (!fallback && deps.situationFallback && !current.some((record) => record.name === "get_weather_data")) {
          const earlier = bag.executed.filter((record) => record.name === "get_weather_data").at(-1);
          const district = districtInText(input.message)
            ?? districtInText(String(earlier?.args.location ?? ""))
            ?? districtInText(locatedName(bag.executed) ?? "")
            ?? districtInText(blank(input.understanding?.location) ?? "");
          fallback = await deps.situationFallback(input.message, district);
        }
        if (fallback) bag.terminal = withSituationFallback(bag.terminal, fallback, language);
      }
      emitProgress(input.runId, bag.tasks, "answer.completed", { tools: bag.toolTrace });
      return { bag };
    })
    .addEdge(START, "prepare_request")
    .addConditionalEdges("prepare_request", () => (forecast ? "forecast" : priceReason ? "movement" : exact || followup ? "deterministic" : "select"), {
      deterministic: "deterministic_execute",
      select: "select_capabilities",
      movement: "explain_price_movement",
      forecast: "forecast_price",
    })
    .addEdge("deterministic_execute", "compose_response")
    .addEdge("explain_price_movement", "compose_response")
    .addEdge("forecast_price", "compose_response")
    .addEdge("select_capabilities", "agent")
    // "agent" sends the model back to itself once when a reply arrived empty and it is asked again.
    .addConditionalEdges("agent", (state) => state.bag.route, { tools: "execute_tools", verify: "verify", agent: "agent" })
    .addConditionalEdges("execute_tools", (state) => state.bag.route, { agent: "agent", compose: "compose_response", verify: "verify" })
    .addEdge("verify", "compose_response")
    .addEdge("compose_response", END);

  const compiled = graph.compile();
  const result = await compiled.invoke({ bag: initial });
  const bag = result.bag;
  // The conversation on a research case is kept so the next turn starts from what is already known.
  if (input.sessionId && bag.lane === "agent" && !forecast && !priceReason && !priceTask) {
    const worked = openCase(input.sessionId, language, input.understanding, !research) ?? undefined;
    if (worked) {
      noteFarmer(worked, input.message);
      if (bag.asked) noteQuestion(worked, bag.asked.question, bag.asked.options);
      else if (bag.presented || bag.text.trim()) noteAnswer(worked, bag.presented ? answerText(bag.presented) : bag.text);
      noteFindings(worked, bag.executed
        .filter((record) => record.envelope.status === "OK" || record.envelope.status === "NO_DATA")
        .map((record) => ({ tool: record.name, args: record.args, content: compactToolContent(record.name, record.envelope) })));
      keepCase(worked);
    }
  }
  const cultivated = input.understanding?.task === "cultivation_recommendation" || input.understanding?.task === "crop_problem" || input.understanding?.task === "weather";
  const price = bag.executed.find((record) => (record.name === "get_current_price" || record.name === "get_price_movement") && record.envelope.status === "OK")?.envelope.data;
  rememberFocus(input.sessionId, {
    commodity: cultivated ? undefined : bag.focus.commodity,
    crop: cultivated ? blank(input.understanding?.crop) || blank(input.understanding?.commodity) : undefined,
    market: cultivated ? undefined : bag.focus.market,
    location: locatedName(bag.executed) || blank(input.understanding?.location),
    task: forecast ? "price_forecast" : input.understanding?.task ?? (exact ? "price_lookup" : followup || priceReason ? "price_comparison" : undefined),
    observation: isPriceFacts(price) ? price : undefined,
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
