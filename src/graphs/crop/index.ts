import { randomUUID } from "node:crypto";
import { Annotation, Command, END, interrupt, START, StateGraph } from "@langchain/langgraph";
import { config } from "../../config/index.js";
import { CropSessionStatus, StaleSessionVersionError } from "../../domain/crop/types.js";
import { CropSessionRepository } from "../../infrastructure/checkpoints/crop-session-repository.js";
import { SupabaseCheckpointSaver } from "../../infrastructure/checkpoints/supabase-checkpoint-saver.js";
import { createModelProvider } from "../../models/runtime-provider.js";
import type { IModelProvider } from "../../models/provider.js";
import { LankaPriceState, LankaPriceStateSchema } from "../../schemas/state.js";
import { CropInvestigationState } from "../../schemas/hypothesis.js";
import { CropInvestigationResultResponseSchema, QuestionResponseSchema } from "../../schemas/response.js";
import { SourceDocumentSchema } from "../../schemas/evidence.js";
import { agriRAGTool } from "../../tools/rag/index.js";
import { WeatherTool } from "../../tools/weather/index.js";
import { createGraphLogger } from "../../observability/logger.js";
import { getProviderCallBudget } from "../../models/provider-budget.js";
import { applyDifferentialQualityStage, caseRagQuery, determineCropResolution, normalizeHypotheses, observationDigest, questionIntent, semanticObservation } from "../../application/services/crop/reasoning.js";

export interface CandidateQuestionScored {
  id: string; text: string; language: "si" | "ta" | "en"; options?: string[];
  discriminatesBetween: string[]; expectedInformationGain: number; diagnosticImportance: number;
  safetyImportance: number; answerability: number; userEffort: number; repetitionPenalty: number; totalScore: number;
}

const CropGraphState = Annotation.Root({ state: Annotation<LankaPriceState>() });
type CropGraphValue = typeof CropGraphState.State;
const terminalStatuses: CropSessionStatus[] = ["RESOLVED", "PARTIALLY_RESOLVED", "UNRESOLVED", "EXPERT_ESCALATION"];

export class CropInvestigationGraphRunner {
  private readonly modelProvider: IModelProvider;
  private readonly repository: CropSessionRepository;
  private readonly checkpointer: SupabaseCheckpointSaver;
  private readonly graph: any;

  constructor(dependencies: { modelProvider?: IModelProvider; repository?: CropSessionRepository; checkpointer?: SupabaseCheckpointSaver } = {}) {
    this.modelProvider = dependencies.modelProvider ?? createModelProvider();
    this.repository = dependencies.repository ?? new CropSessionRepository();
    this.checkpointer = dependencies.checkpointer ?? new SupabaseCheckpointSaver();
    this.graph = this.buildGraph();
  }

  private buildGraph() {
    return new StateGraph(CropGraphState)
      .addNode("parse_observations", (value: CropGraphValue) => this.parseObservations(value))
      .addNode("generate_differential", (value: CropGraphValue) => this.generateDifferential(value))
      .addNode("identify_missing_discriminators", (value: CropGraphValue) => this.assess(value))
      .addNode("select_best_question", (value: CropGraphValue) => this.selectQuestion(value))
      .addNode("await_human", (value: CropGraphValue) => this.awaitHuman(value))
      .addNode("research_and_verify", (value: CropGraphValue) => this.finalize(value))
      .addEdge(START, "parse_observations")
      .addEdge("parse_observations", "generate_differential")
      .addEdge("generate_differential", "identify_missing_discriminators")
      .addConditionalEdges("identify_missing_discriminators", (value: CropGraphValue) => this.shouldFinalize(value.state) ? "finalize" : "question", {
        finalize: "research_and_verify", question: "select_best_question",
      })
      .addConditionalEdges("select_best_question", (value: CropGraphValue) => value.state.cropInvestigation?.currentQuestion ? "await" : "finalize", {
        await: "await_human", finalize: "research_and_verify",
      })
      .addEdge("await_human", "parse_observations")
      .addEdge("research_and_verify", END)
      .compile({ checkpointer: this.checkpointer });
  }

  public scoreQuestions(candidates: any[], askedIntents: string[]): CandidateQuestionScored[] {
    const normalizedAsked = askedIntents.map((value) => value.includes(" ") || value.includes("?") ? questionIntent({ text: value }) : value.toLowerCase().replace(/^q_/, ""));
    return candidates.map((candidate) => ({ ...candidate, intent: questionIntent(candidate) }))
      .filter((candidate) => !normalizedAsked.includes(candidate.intent))
      .map((candidate) => {
        const answerability = candidate.answerability ?? (candidate.options?.length ? 0.95 : 0.75);
        const totalScore = 0.35 * (candidate.expectedInformationGain ?? 0.5)
          + 0.25 * (candidate.diagnosticImportance ?? 0.5) + 0.15 * (candidate.safetyImportance ?? 0.5)
          + 0.15 * answerability - 0.10 * (candidate.userEffort ?? 0.2);
        return { ...candidate, answerability, repetitionPenalty: 0, totalScore: Math.round(totalScore * 1000) / 1000 };
      }).sort((a, b) => b.totalScore - a.totalScore);
  }

  public async start(state: LankaPriceState): Promise<{ state: LankaPriceState; stateVersion: number; interrupt?: unknown }> {
    const sessionId = state.sessionId ?? `crop_sess_${randomUUID()}`;
    const threadId = `crop_thread_${randomUUID()}`;
    state.sessionId = sessionId;
    state.cropInvestigation = this.initialCase(state, sessionId, threadId);
    const result = await this.graph.invoke({ state }, this.graphConfig(threadId));
    const output = LankaPriceStateSchema.parse(result.state);
    const status = output.cropInvestigation?.status ?? "UNRESOLVED";
    const record = await this.repository.create({ sessionId, threadId, state: output, graphNode: this.graphNode(status), status });
    if (output.cropInvestigation) output.cropInvestigation.stateVersion = record.stateVersion;
    return { state: output, stateVersion: record.stateVersion, interrupt: result.__interrupt__?.[0]?.value };
  }

  public async resume(sessionId: string, expectedVersion: number, answer: string): Promise<{ state: LankaPriceState; stateVersion: number; interrupt?: unknown }> {
    const claimed = await this.repository.claimResume(sessionId, expectedVersion);
    try {
      const result = await this.graph.invoke(new Command({ resume: { answer } }), this.graphConfig(claimed.threadId));
      const output = LankaPriceStateSchema.parse(result.state);
      const status = output.cropInvestigation?.status ?? "UNRESOLVED";
      if (output.cropInvestigation) output.cropInvestigation.stateVersion = expectedVersion + 1;
      const record = await this.repository.completeResume({ sessionId, expectedVersion, state: output, graphNode: this.graphNode(status), status });
      return { state: output, stateVersion: record.stateVersion, interrupt: result.__interrupt__?.[0]?.value };
    } catch (error) {
      if (!(error instanceof StaleSessionVersionError)) await this.repository.releaseResume(sessionId, expectedVersion).catch(() => undefined);
      throw error;
    }
  }

  public async getSession(sessionId: string) { return this.repository.get(sessionId); }

  /** Compatibility entry point used by the root graph. Durable persistence remains authoritative. */
  public async run(state: LankaPriceState): Promise<LankaPriceState> {
    if (state.cropInvestigation?.status === "WAITING_FOR_USER") {
      const record = await this.repository.get(state.cropInvestigation.sessionId);
      if (!record) throw new Error("CROP_SESSION_NOT_FOUND");
      return (await this.resume(record.sessionId, record.stateVersion, state.userMessage)).state;
    }
    return (await this.start(state)).state;
  }

  private initialCase(state: LankaPriceState, sessionId: string, threadId: string): CropInvestigationState {
    const imageObservations = (state.imageEvidenceIds ?? []).map((imageId) => ({
      id: `obs_image_${imageId}`, concept: "image_attached_unclassified", value: imageId,
      source: "image" as const, confidence: 1, timestamp: new Date(),
    }));
    for (const imageId of state.imageEvidenceIds ?? []) state.evidence.push({
      id: `image_${imageId}`, type: "image", claimText: "A user-supplied crop image is attached but has not been classified.",
      relevance: 0.5, authority: 0.5, freshness: 1, retrievedAt: new Date(), metadata: { imageEvidenceId: imageId, classified: false },
    });
    return { sessionId, threadId, stateVersion: 1, crop: state.entities.crops[0], turnCount: 0,
      caseUnderstanding: 0, differentialResolution: "partially_resolved", observations: imageObservations, hypotheses: [],
      missingDiscriminators: [], askedQuestions: [], askedQuestionIntents: [], resolvedCauses: [], status: "ACTIVE",
      semanticObservation: state.imageEvidenceIds?.length ? {
        cropId: state.entities.crops[0], symptoms: [], affectedPlantParts: [], imageEvidenceIds: state.imageEvidenceIds,
        confidenceByField: { imageEvidenceIds: 1 },
      } : undefined };
  }

  private async parseObservations({ state }: CropGraphValue): Promise<CropGraphValue> {
    const caseState = state.cropInvestigation!;
    const extraction = await this.modelProvider.extractObservations(state.userMessage, state.language);
    for (const observation of extraction.observations) {
      const index = caseState.observations.findIndex((existing) => existing.concept === observation.concept);
      if (index >= 0) caseState.observations[index] = observation; else caseState.observations.push(observation);
    }
    if (extraction.crop) caseState.crop = extraction.crop;
    const extracted = semanticObservation(caseState.crop, caseState.observations, state.entities.locations[0]);
    caseState.semanticObservation = { ...extracted,
      imageEvidenceIds: caseState.semanticObservation?.imageEvidenceIds ?? state.imageEvidenceIds,
      confidenceByField: { ...extracted.confidenceByField, ...(state.imageEvidenceIds?.length ? { imageEvidenceIds: 1 } : {}) } };
    caseState.status = "ACTIVE";
    return { state };
  }

  private async generateDifferential({ state }: CropGraphValue): Promise<CropGraphValue> {
    const caseState = state.cropInvestigation!;
    const raw = caseState.crop ? await this.modelProvider.generateHypotheses(caseState.crop, caseState.observations) : [];
    const normalized = caseState.crop ? normalizeHypotheses(caseState.crop, raw) : [];
    caseState.hypotheses = caseState.crop ? applyDifferentialQualityStage(normalized) : [];
    const workingSetCount = caseState.hypotheses.filter((h) => h.workingSet).length;
    state.toolResults.push({ toolName: "investigate_crop_problem", input: { crop: caseState.crop ?? "AMBIGUOUS_ENTITY" },
      output: { observationCount: caseState.observations.length, rawHypothesisCount: raw.length,
        dedupedCount: caseState.hypotheses.length, workingDifferentialCount: workingSetCount }, timestamp: new Date(), success: true });
    return { state };
  }

  private async assess({ state }: CropGraphValue): Promise<CropGraphValue> {
    const caseState = state.cropInvestigation!;
    if (!caseState.crop) {
      caseState.caseUnderstanding = Math.min(0.6, caseState.observations.length * 0.15);
    } else {
      const digest = observationDigest(caseState.observations);
      // Deferred optimization (see docs/pilot-hardening.md, "Crop Optimization Benchmark"),
      // benchmarked A/B against the same live DeepSeek cases before being enabled by default: if
      // this turn's observations are byte-for-byte the same as what the last real
      // evaluateCaseUnderstanding call already scored (e.g. the user's answer added no new,
      // material information), reuse that score instead of spending another real model call on an
      // input that provably hasn't changed — never an approximation, only a true no-op skip.
      if (config.cropSkipUnchangedAssessment && digest === caseState.lastAssessedObservationDigest && caseState.lastAssessedCaseUnderstanding !== undefined) {
        caseState.caseUnderstanding = caseState.lastAssessedCaseUnderstanding;
        createGraphLogger({ graph: "crop", sessionId: caseState.sessionId }).info({ turnCount: caseState.turnCount }, "evaluateCaseUnderstanding SKIPPED — observation digest unchanged since last real call");
      } else {
        caseState.caseUnderstanding = await this.modelProvider.evaluateCaseUnderstanding(caseState.observations, caseState.hypotheses);
        caseState.lastAssessedObservationDigest = digest;
        caseState.lastAssessedCaseUnderstanding = caseState.caseUnderstanding;
      }
    }
    caseState.missingDiscriminators = [...new Set(caseState.hypotheses.flatMap((item) => item.missingDiscriminators))];
    return { state };
  }

  private shouldFinalize(state: LankaPriceState): boolean {
    const caseState = state.cropInvestigation!;
    return caseState.caseUnderstanding >= 0.95 || caseState.turnCount >= config.cropQuestionSoftMax ||
      (caseState.crop !== undefined && caseState.hypotheses.length === 0 && caseState.turnCount >= 2);
  }

  private async selectQuestion({ state }: CropGraphValue): Promise<CropGraphValue> {
    const caseState = state.cropInvestigation!;
    const candidates = caseState.crop ? await this.modelProvider.generateCandidateQuestions(
      caseState.crop, caseState.hypotheses, caseState.observations, state.language,
    ) : [this.cropIdentificationQuestion(state.language)];
    const selected = this.scoreQuestions(candidates, caseState.askedQuestionIntents)[0];
    if (!selected) {
      caseState.turnCount = config.cropQuestionSoftMax;
      caseState.stopReason = "No new high-value discriminator remained.";
      return { state };
    }
    caseState.turnCount += 1;
    caseState.askedQuestions.push(selected.text);
    caseState.askedQuestionIntents.push(questionIntent(selected));
    caseState.currentQuestion = { id: selected.id, text: selected.text, language: selected.language,
      options: selected.options, discriminatesBetween: selected.discriminatesBetween, score: selected.totalScore };
    caseState.status = "WAITING_FOR_USER";
    state.response = QuestionResponseSchema.parse({ type: "question", language: state.language, sessionId: caseState.sessionId,
      questionId: selected.id, questionText: selected.text, turnIndex: caseState.turnCount, options: selected.options,
      purpose: selected.discriminatesBetween.length ? `Differentiating ${selected.discriminatesBetween.join(" vs ")}` : "Resolving the crop entity",
      actions: [{ id: "act_photo", label: "Add a clear photo", actionType: "upload_photo" }] });
    return { state };
  }

  private awaitHuman({ state }: CropGraphValue): CropGraphValue {
    const caseState = state.cropInvestigation!;
    const reply = interrupt({ event: "crop_question_ready", sessionId: caseState.sessionId,
      questionNumber: caseState.turnCount, question: caseState.currentQuestion, caseUnderstanding: caseState.caseUnderstanding }) as { answer?: string } | string;
    const answer = typeof reply === "string" ? reply : reply.answer;
    if (!answer?.trim()) throw new Error("INVALID_CROP_RESPONSE");
    state.userMessage = answer.trim();
    caseState.status = "RESUMING";
    return { state };
  }

  private async finalize({ state }: CropGraphValue): Promise<CropGraphValue> {
    const caseState = state.cropInvestigation!;
    const observation = caseState.semanticObservation ?? semanticObservation(caseState.crop, caseState.observations, state.entities.locations[0]);
    let evidenceCount = 0;
    if (caseState.crop) {
      const query = caseRagQuery(caseState.crop, observation, caseState.hypotheses);
      try {
        const results = await agriRAGTool.retrieve({ query, commodities: [caseState.crop], language: state.language, topK: 5 });
        for (const result of results) {
          const cropToken = caseState.crop.replaceAll("_", " ").split(" ")[0];
          if (!result.text.toLowerCase().includes(cropToken)) continue;
          evidenceCount += 1;
          if (!state.evidence.some((item) => item.id === result.evidenceId)) state.evidence.push({ id: result.evidenceId,
            type: "rag", claimText: result.text, sourceId: result.chunkId, sourceUrl: result.url, sourceTitle: result.title,
            relevance: result.vectorSimilarity ?? result.relevance, authority: Number(result.metadata.authorityScore ?? 0.8), freshness: 0.7,
            publishedAt: result.publishedAt ? new Date(result.publishedAt) : undefined, retrievedAt: new Date(result.retrievedAt), metadata: { ...result.metadata } });
          if (!state.sources.some((item) => item.id === result.documentId)) state.sources.push(SourceDocumentSchema.parse({
            id: result.documentId, url: result.url, title: result.title ?? "Official crop guidance", organization: result.sourceOrganization,
            retrievedAt: result.retrievedAt, language: state.language, extractedText: result.text,
            sourceType: result.sourceType ?? "unknown", authorityScore: Number(result.metadata.authorityScore ?? 0.8), freshnessStatus: "unknown",
            pageNumbers: typeof result.metadata.pageNumber === "number" ? [result.metadata.pageNumber] : undefined,
            storageObjectPath: typeof result.metadata.storageObjectPath === "string" ? result.metadata.storageObjectPath : undefined }));
        }
        state.toolResults.push({ toolName: "crop_rag", input: { query }, output: { evidenceCount }, timestamp: new Date(), success: true });
      } catch (error) {
        state.toolResults.push({ toolName: "crop_rag", input: { crop: caseState.crop }, output: {}, timestamp: new Date(), success: false,
          error: `Crop knowledge unavailable: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
    const environmental = caseState.hypotheses.some((item) => ["water stress", "weather injury", "fungal disease"].includes(item.category));
    const location = observation.location;
    if (environmental && location) {
      const weather = await WeatherTool.getWeatherData({ location, daysBack: 7 });
      state.toolResults.push({ toolName: "get_weather_data", input: { location }, output: weather,
        timestamp: new Date(), success: weather.status === "OK", error: weather.status === "OK" ? undefined : weather.message });
      if (weather.status === "OK" && weather.current) state.evidence.push({
        id: `weather_${caseState.sessionId}`, type: "weather", claimText: weather.summary,
        relevance: 0.6, authority: 0.8, freshness: 1, retrievedAt: new Date(),
        metadata: { provider: weather.current.source ?? weather.current.provider, observedAt: weather.current.observedAt, supportingContextOnly: true },
      });
    }
    // Present only the working differential (deduped, category-diverse shortlist — see
    // applyDifferentialQualityStage) to the user, never the full raw/deduped list, which can still
    // run well into double digits for a genuinely open case. The full list remains on
    // caseState.hypotheses for audit/debugging; nothing is deleted, only hidden from this response.
    const presented = caseState.hypotheses.filter((item) => item.workingSet);
    const competing = presented.filter((item) => item.status !== "rejected" && item.confidenceBand !== "low");
    const sessionStatus = determineCropResolution(caseState.crop, caseState.caseUnderstanding, caseState.hypotheses, evidenceCount);
    caseState.status = sessionStatus;
    caseState.differentialResolution = sessionStatus === "RESOLVED" ? "confirmed" : sessionStatus === "PARTIALLY_RESOLVED" ? "partially_resolved" : "unresolved";
    caseState.stopReason = sessionStatus === "RESOLVED" ? "One compatible hypothesis was supported by case and source evidence."
      : "Question budget or case-understanding threshold reached without enough discriminating evidence for a confirmed diagnosis.";
    const groundedAdvice = this.groundedNonChemicalAdvice(state.evidence.map((item) => item.claimText));
    const immediateActions = groundedAdvice.length ? groundedAdvice : this.safeFallbackAdvice(state.language);
    const preventionAdvice = state.language === "si"
      ? ["ලක්ෂණ අලුත් කොළවලට හෝ අසල්වැසි පැලවලට පැතිරෙනවාද යන්න සටහන් කර නිරීක්ෂණය කරන්න.", "හේතුව තහවුරු කළ පසු පමණක් ශ්‍රී ලංකාවේ අදාළ බෝගයට අනුමත ලේබලයට අනුකූල නිෂ්පාදන භාවිත කරන්න."]
      : state.language === "ta"
      ? ["அறிகுறிகள் புதிய வளர்ச்சி அல்லது அருகிலுள்ள செடிகளுக்கு பரவுகிறதா என்பதைப் பதிவு செய்து கண்காணிக்கவும்.", "காரணம் உறுதி செய்யப்பட்ட பிறகே இலங்கையில் அந்தப் பயிருக்கு அங்கீகரிக்கப்பட்ட லேபிள் வழிமுறைகளைப் பின்பற்றவும்."]
      : ["Continue monitoring and record whether symptoms spread to new growth or neighboring plants.", "Use only label-compliant products approved for the identified crop and pest in Sri Lanka, preferably after agronomist confirmation."];
    state.response = CropInvestigationResultResponseSchema.parse({ type: "crop_result", language: state.language,
      sessionId: caseState.sessionId, crop: caseState.crop ?? "AMBIGUOUS_ENTITY", caseUnderstandingScore: caseState.caseUnderstanding,
      differentialResolution: caseState.differentialResolution, confirmedObservations: caseState.observations,
      topHypotheses: presented, unresolvedCauses: competing.map((item) => item.label ?? item.name), immediateActions,
      preventionAdvice,
      differentiatingAdvice: sessionStatus === "UNRESOLVED"
        ? "A clear close-up photo or physical inspection by an agronomist is needed to distinguish the remaining causes."
        : "Compare the remaining hypotheses against the listed missing discriminators before treatment.",
      actions: [{ id: "act_sources", label: "View sources", actionType: "show_sources" },
        { id: "act_photo", label: "Upload verification photo", actionType: "upload_photo" },
        { id: "act_expert", label: "Contact an agronomist", actionType: "expert_help" }] });
    createGraphLogger({ graph: "crop", sessionId: caseState.sessionId }).info({ threadId: caseState.threadId,
      stateVersion: caseState.stateVersion, questionNumber: caseState.turnCount, caseUnderstanding: caseState.caseUnderstanding,
      differentialStatus: caseState.differentialResolution, hypothesisCount: caseState.hypotheses.length,
      evidenceCount, stopReason: caseState.stopReason,
      providerBudget: getProviderCallBudget(this.modelProvider.providerName ?? "gemini", this.modelProvider.fastModelName).status() },
      "Crop investigation reached a terminal state");
    return { state };
  }

  private groundedNonChemicalAdvice(evidence: string[]): string[] {
    const sentences = evidence.flatMap((text) => text.split(/(?<=[.!?])\s+/u)).map((sentence) => sentence.trim())
      .filter((sentence) => sentence.length >= 20 && sentence.length <= 220)
      .filter((sentence) => /sanitation|remove weeds|crop rotation|monitor|drain|water|healthy seeds|isolate/i.test(sentence))
      .filter((sentence) => !/\b(?:ml|mg|kg|g\/|insecticide|fungicide|pesticide)\b/i.test(sentence));
    return [...new Set(sentences)].slice(0, 3).map((sentence) => `Official source guidance: ${sentence}`);
  }

  private safeFallbackAdvice(language: "si" | "ta" | "en"): string[] {
    if (language === "si") return ["හොඳ ආලෝකයකදී බලපෑමට ලක් වූ කොළ දෙපස පරීක්ෂා කර ලක්ෂණවල පැහැදිලි ඡායාරූප ගන්න.", "හැකි නම් දැඩි ලෙස බලපෑමට ලක් වූ පැල වෙන් කර, පැල අතර මෙවලම් සහ අත් පිරිසිදුව තබන්න.", "හේතුව සහ දේශීය අනුමත ලේබලය තහවුරු වන තුරු නිශ්චිත පළිබෝධනාශකයක් හෝ මාත්‍රාවක් යොදන්න එපා."];
    if (language === "ta") return ["நல்ல வெளிச்சத்தில் பாதிக்கப்பட்ட இலைகளின் இரு பக்கங்களையும் பரிசோதித்து தெளிவான படங்களை எடுக்கவும்.", "முடிந்தால் கடுமையாக பாதிக்கப்பட்ட செடிகளைப் பிரித்து, செடிகளுக்கு இடையில் கருவிகளையும் கைகளையும் சுத்தமாக வைத்திருக்கவும்.", "காரணமும் உள்ளூர் அங்கீகரிக்கப்பட்ட லேபிளும் உறுதி செய்யப்படும் வரை குறிப்பிட்ட பூச்சிக்கொல்லி அல்லது அளவைப் பயன்படுத்த வேண்டாம்."];
    return ["Inspect both sides of affected leaves and photograph the symptom pattern in good light.", "Separate severely affected plants where practical and keep tools and hands clean between plants.", "Do not apply an exact pesticide or dose until the causal agent and locally approved label are verified."];
  }

  private cropIdentificationQuestion(language: "si" | "ta" | "en") {
    const text = language === "si" ? "මෙම ලක්ෂණ ඇති බෝගය කුමක්ද?" : language === "ta" ? "இந்த அறிகுறிகள் எந்தப் பயிரில் உள்ளன?" : "Which crop has these symptoms?";
    return { id: "q_crop_identity", text, language, options: undefined, discriminatesBetween: [], expectedInformationGain: 1,
      diagnosticImportance: 1, safetyImportance: 1, answerability: 0.95, userEffort: 0.1 };
  }

  private graphConfig(threadId: string) { return { configurable: { thread_id: threadId }, recursionLimit: 100 }; }
  private graphNode(status: CropSessionStatus): string {
    return status === "WAITING_FOR_USER" ? "await_human" : terminalStatuses.includes(status) ? "research_and_verify" : "identify_missing_discriminators";
  }
}

export { StaleSessionVersionError };
