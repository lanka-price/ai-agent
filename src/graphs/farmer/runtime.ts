import { z } from "zod";
import { logger } from "../../observability/logger.js";
import { createModelProvider } from "../../models/runtime-provider.js";
import { LangChainStructuredModelProvider } from "../../models/providers/base.js";
import { StructuredOutputFailureError } from "../../models/structured-output.js";
import { LangChainToolChat } from "./chat.js";
import { priceFollowup, recallFocus, resolveFocus } from "./conversation.js";
import { runFarmerAgent } from "./graph.js";
import { productionTools } from "./production-tools.js";
import { findSituationFallback } from "./warning-fallback.js";
import { isForecastQuestion } from "./price-forecast.js";
import { isPriceReasonQuestion } from "./price-movement.js";
import { explicitPriceTarget, spotCommodity } from "./references.js";
import { answersPendingQuestion, recallCase, type AnswerLanguage } from "./research-case.js";
import type { EvidenceExcerpt, JudgedRelevance, RetrievalNeed } from "./relevance.js";
import { answerLanguage, FarmerUnderstandingSchema, withSessionLocation, type FarmerUnderstanding } from "./understanding.js";
import { hydrateSessionMemory, persistSessionMemory } from "./session-memory.js";
import { CAPABILITY_GROUPS, DEFAULT_BUDGETS, type CapabilityGroup, type FarmerBudgets, type FarmerInput, type FarmerOutput, type ToolCallingChat } from "./types.js";

/** A research turn reads more than a price lookup: a guide, an entry of it, a source, a picture. */
const RESEARCH_BUDGETS: FarmerBudgets = {
  ...DEFAULT_BUDGETS, maxIterations: 8, maxToolCalls: 10, maxWebSearches: 3, maxFetchedSources: 4, maxRuntimeMs: 50_000,
};

function isPriceTask(task: string | undefined): boolean {
  return task === "price_lookup" || task === "price_comparison";
}

const EvidenceJudgementSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    relevant: z.boolean(),
    relevanceType: z.enum(["direct", "supporting", "background", "irrelevant"]),
    matchedEntities: z.array(z.string()).default([]),
    matchedNeeds: z.array(z.string()).default([]),
  })),
});

const UNDERSTAND_TASK = "Read the farmer's message exactly as written. It may be English, Sinhala, Tamil, Singlish, or mixed. Do not translate it into a different question. Put a standard English place or crop name in location or crop when you recognize one. Leave those strings empty when absent. informationNeeds must be one to three short English phrases that include the place and the task, not the single word agriculture. cardRelevant is true only when the question is about the open price card. A question about what to grow, a crop problem, or the weather is never about the price card. clearEnough is false only when the task or the subject cannot be told. Use previousLocation only when this message continues that place. photoFindings are what an automatic photo check saw in a photo the farmer sent: when they show damage, a pest, a disease or poor growth the task is crop_problem, unless the farmer's words ask for a price or the weather.";

let cachedChat: ToolCallingChat | undefined;

function chatForRequest(): ToolCallingChat {
  if (cachedChat) return cachedChat;
  const provider = createModelProvider();
  if (provider instanceof LangChainStructuredModelProvider) {
    cachedChat = new LangChainToolChat(provider.toolCallingModel(), provider.toolBudget());
    return cachedChat;
  }
  cachedChat = {
    async decide() {
      throw new StructuredOutputFailureError("No tool-calling model is configured in this process.", "MODEL_UNAVAILABLE");
    },
  };
  return cachedChat;
}

const farmerChat: ToolCallingChat = {
  decide(input) {
    return chatForRequest().decide(input);
  },
};

const selectSpec = {
  name: "select_groups",
  group: "RESEARCH" as const,
  description: "Choose the tool groups needed to answer. Do not answer the farmer and do not choose a final sequence.",
  schema: z.object({ groups: z.array(z.enum(["MARKET", "WEATHER", "CROP", "RESEARCH", "LEARNING"])).min(1).max(5) }),
};

async function interpret(provider: LangChainStructuredModelProvider, input: FarmerInput): Promise<FarmerUnderstanding | undefined> {
  const remembered = recallFocus(input.sessionId);
  const raw = await provider.completeStructured(FarmerUnderstandingSchema, UNDERSTAND_TASK, {
    message: input.message,
    appLanguage: input.language ?? "en",
    photoFindings: input.photo?.findings.map((finding) => finding.name) ?? [],
    openCard: input.screen ?? null,
    previousLocation: remembered.location ?? "",
    previousTask: remembered.task ?? "",
    previousCommodity: remembered.commodity ?? "",
    previousMarket: remembered.market ?? "",
    previousCrop: remembered.crop ?? "",
    previousObservation: remembered.observation ? {
      date: remembered.observation.observedDate ?? remembered.observation.date,
      source: remembered.observation.sourceOrganization,
      priceType: remembered.observation.priceType,
      unit: remembered.observation.unit,
    } : null,
  });
  const interpretation = withSessionLocation(FarmerUnderstandingSchema.parse(raw), remembered, input.message);
  if (interpretation.task === "crop_problem" && !interpretation.crop.trim() && remembered.task === "crop_problem" && remembered.crop) {
    interpretation.crop = remembered.crop;
  }
  const focus = resolveFocus(input.message, input.screen, input.sessionId);
  if (interpretation.task === "general_followup" && focus.commodity && (focus.cardApplies || focus.analysis !== "none" || focus.explicitMarket)) {
    return {
      ...interpretation,
      task: focus.analysis === "none" ? "price_lookup" : "price_comparison",
      commodity: focus.commodity,
      market: focus.market ?? "",
      cardRelevant: focus.cardApplies,
      clearEnough: Boolean(focus.market),
    };
  }
  return interpretation;
}

function judgeWith(provider: LangChainStructuredModelProvider): (items: EvidenceExcerpt[], need: RetrievalNeed) => Promise<JudgedRelevance[] | undefined> {
  return async (items, need) => {
    const raw = await provider.completeStructured(
      EvidenceJudgementSchema,
      "Decide whether each excerpt helps answer the farmer's message. An official page about a different district, a data framework, a university homepage, or generic land preparation is irrelevant or background. Background is not relevant. Do not treat authority as relevance.",
      {
        message: need.originalMessage,
        task: need.task,
        location: need.location ?? "",
        district: need.district ?? "",
        needs: need.informationNeeds,
        excerpts: items.map((item) => ({ id: item.id, title: item.title ?? "", text: item.text.slice(0, 400) })),
      },
    );
    return EvidenceJudgementSchema.parse(raw).items;
  };
}

function obviousCropProblem(input: FarmerInput): FarmerUnderstanding | undefined {
  const problem = /\b(?:curl(?:s|ing|ed)?|wilt(?:s|ing|ed)?|yellowing|spots?|whitefl(?:y|ies)|rotting)\b|කොඩව|මැලව|කහ වෙන|காய்கிறது|வாட|சுருள்/i.test(input.message);
  if (!problem) return undefined;
  const previous = recallFocus(input.sessionId);
  const crop = spotCommodity(input.message) ?? (previous.task === "crop_problem" ? previous.crop : undefined);
  if (!crop) return undefined;
  const language = /[\u0B80-\u0BFF]/u.test(input.message) ? "ta" : /[\u0D80-\u0DFF]|\b(?:mage|innawa|wenawa|mokada)\b/iu.test(input.message) ? "si" : input.language ?? "en";
  return {
    task: "crop_problem", crop, commodity: "", market: "", location: "",
    userLanguage: language, outputLanguage: language, temporalKind: "current",
    informationNeeds: [`${crop} ${input.message.slice(0, 150)}`], cardRelevant: false, clearEnough: true,
  };
}

/** The reading of a photo the farmer sent without words that tell the task: a crop problem in that photo. */
function photoProblem(input: FarmerInput): FarmerUnderstanding | undefined {
  if (!input.photo) return undefined;
  const language = input.language ?? "en";
  return {
    task: "crop_problem", crop: input.photo.crop ?? "", commodity: "", market: "", location: "",
    userLanguage: language, outputLanguage: language, temporalKind: "current",
    informationNeeds: input.photo.findings.slice(0, 2).map((finding) => finding.name), cardRelevant: false, clearEnough: Boolean(input.photo.crop),
  };
}

export async function handleFarmerQuery(input: FarmerInput): Promise<FarmerOutput> {
  const started = Date.now();
  // Best-effort and never throws: seeds this process's memory with the session's stored focus and
  // case before anything below reads them, so a conversation survives restarts and deploys.
  await hydrateSessionMemory(input.sessionId);
  const filter = process.env.FARMER_CAPABILITY_FILTER === "on";
  const scriptLanguage = /[\u0B80-\u0BFF]/u.test(input.message) ? "ta" : /[\u0D80-\u0DFF]|\bkalin mase ekka compare karanna\b/iu.test(input.message) ? "si" : undefined;
  let request = scriptLanguage ? { ...input, language: scriptLanguage as "si" | "ta" } : input;
  let judgeEvidence: ReturnType<typeof judgeWith> | undefined;
  const focus = resolveFocus(input.message, input.screen, input.sessionId);
  const forecast = isForecastQuestion(input);
  const priceReason = !forecast && isPriceReasonQuestion(input.message, Boolean(input.screen?.commodityName || recallFocus(input.sessionId).commodity));
  if ((priceReason || forecast) && !scriptLanguage && /\b(?:mila|wadi|wedi|ganan|heta|wikun\w*)\b/i.test(input.message)) {
    request = { ...request, language: "si" };
  }
  const pendingCase = recallCase(input.sessionId);
  if (!forecast && answersPendingQuestion(pendingCase, input.message) && !explicitPriceTarget(input.message, input.screen) && pendingCase) {
    // A tapped option or a short reply answers the question the assistant asked. It is not a new question to interpret.
    const language: AnswerLanguage = scriptLanguage ?? pendingCase.language;
    request = { ...input, language, understanding: pendingCase.understanding };
  } else if (!forecast && !priceReason && !explicitPriceTarget(input.message, input.screen) && !priceFollowup(input.message, focus)) {
    const fallback = obviousCropProblem(input) ?? photoProblem(input);
    if (fallback && spotCommodity(input.message) && !/\b(?:price|mila|cost|wholesale|retail)\b|මිල|விலை/i.test(input.message)) {
      request = { ...input, understanding: fallback, language: answerLanguage(fallback, input.language ?? "en") };
    } else try {
      const provider = createModelProvider();
      // The model's reading of the message decides the task. The word match is only the fallback when it fails.
      const interpreted = provider instanceof LangChainStructuredModelProvider ? await interpret(provider, input) : undefined;
      const understanding = interpreted ?? fallback;
      request = { ...input, understanding, language: answerLanguage(understanding, input.language ?? "en") };
      if (provider instanceof LangChainStructuredModelProvider) judgeEvidence = judgeWith(provider);
    } catch (error) {
      if (fallback) {
        request = { ...input, understanding: fallback, language: answerLanguage(fallback, input.language ?? "en") };
      } else if (!(error instanceof StructuredOutputFailureError) || error.code !== "STRUCTURED_OUTPUT_FAILURE") {
        throw error;
      }
      logger.warn({ error: error instanceof Error ? error.message : String(error) }, "Farmer request understanding failed");
    }
  }
  // The crop named with a photo is the crop of the question when the farmer's words do not name one.
  const understood = request.understanding;
  if (input.photo?.crop && understood && !isPriceTask(understood.task) && understood.task !== "weather" && !understood.crop.trim()) {
    request = { ...request, understanding: { ...understood, crop: input.photo.crop } };
  }
  const output = await runFarmerAgent(request, {
    chat: farmerChat,
    tools: productionTools,
    judgeEvidence,
    situationFallback: (message, district) => findSituationFallback(message, district),
    budgets: isPriceTask(request.understanding?.task) || priceReason ? DEFAULT_BUDGETS : RESEARCH_BUDGETS,
    selectCapabilities: filter
      ? async (message) => {
          const decision = await farmerChat.decide({
            messages: [
              { role: "system", content: "Call select_groups. Do not answer the farmer." },
              { role: "user", content: message },
            ],
            tools: [selectSpec],
          });
          const chosen = decision.toolCalls.find((call) => call.name === "select_groups")?.args.groups;
          if (!Array.isArray(chosen)) return [...CAPABILITY_GROUPS];
          return chosen.filter((group): group is CapabilityGroup => CAPABILITY_GROUPS.includes(group as CapabilityGroup));
        }
      : undefined,
  });
  logger.info({
    requestId: output.requestId,
    intent: output.intent,
    tools: output.toolTrace,
    tokens: output.usage,
    semantic: output.semantic,
    elapsedMs: Date.now() - started,
    decisions: output.decideToolCounts.length,
    stopReason: output.execution.stopReason,
    understanding: request.understanding && {
      userLanguage: request.understanding.userLanguage,
      task: request.understanding.task,
      location: request.understanding.location,
      crop: request.understanding.crop,
      temporalKind: request.understanding.temporalKind,
      outputLanguage: output.language,
      cardRelevant: request.understanding.cardRelevant,
    },
  }, "Farmer agent finished");
  // Best-effort and never throws: stores what this turn left in memory (or drops the row when a
  // session has nothing left) so the next turn — possibly served by a restarted process — recalls it.
  await persistSessionMemory(output.sessionId ?? input.sessionId);
  return output;
}
