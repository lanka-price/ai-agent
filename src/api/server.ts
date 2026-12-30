import express, { Request, Response } from "express";
import cors from "cors";
import { config } from "../config/index.js";
import { logger } from "../observability/logger.js";
import { handleFarmerQuery } from "../graphs/farmer/runtime.js";
import { CropInvestigationGraphRunner } from "../graphs/crop/index.js";
import { ResearchGraphRunner } from "../graphs/research/index.js";
import { sseManager } from "./sse.js";
import { inngest, ingestionFunctions } from "../ingestion/inngest/index.js";
import { serve } from "inngest/express";
import { LankaPriceState, LankaPriceStateSchema } from "../schemas/state.js";
import { createLankaPriceMcpServer } from "../mcp/official.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getSupabasePublicClient } from "../infrastructure/database/supabase/client.js";
import { getVectorStore } from "../infrastructure/vector/index.js";
import { embeddingProviderHealth } from "../infrastructure/embeddings/provider.js";
import { CropSessionRepository } from "../infrastructure/checkpoints/crop-session-repository.js";
import { StaleSessionVersionError } from "../domain/crop/types.js";
import { StructuredOutputFailureError } from "../models/structured-output.js";
import { SupabaseSourceStorage } from "../infrastructure/storage/source-storage.js";
import { getWeatherProvider } from "../infrastructure/weather/provider.js";
import { requireSupabaseUser, resolveOptionalUser } from "./auth.js";
import { InMemoryRateLimiter, RateLimiter } from "./rate-limiter.js";
import { SupabaseRateLimiter } from "./distributed-store.js";
import { commodityRepository, marketRepository } from "../infrastructure/database/repositories.js";
import { issueResumeToken, verifyResumeToken } from "../domain/crop/session-token.js";
import { getProviderCallBudget } from "../models/provider-budget.js";
import { ModelProviderUnavailableError } from "../models/runtime-provider.js";
import { analyzeCropPhoto, CropPhotoRequestSchema, PHOTO_QUESTION, photoObservation, RESEARCH_UNAVAILABLE_NOTE } from "../vision/crop-photo.js";
import { publishAgentTasks } from "./agent-progress.js";
import { toolGoal } from "../graphs/farmer/progress.js";
import { lessonDetail, lessonDetailV2, listLessons, listLessonsV2, loadLessonRows, type LessonLevel, type LessonTrack } from "./lessons.js";
import { mountAdmin } from "../admin/routes.js";
import { transcribeSpeech } from "./stt.js";
import { registerPushToken } from "../push/expo.js";
import type { AgriLanguage } from "../ingestion/types.js";

/** Resolves which provider/model would be used right now, without constructing a real client
 *  (no network call, no secret exposure) — for /health and operator visibility (item 13). */
function resolveConfiguredProvider(): { provider: string; model: string } {
  const provider = config.nodeEnv === "test"
    ? "test"
    : config.modelProvider ?? (config.geminiApiKey ? "google" : config.deepseekApiKey ? "deepseek" : config.openaiApiKey ? "openai" : "none");
  const defaultModel = provider === "google" ? "gemini-3.6-flash" : provider === "deepseek" ? "deepseek-flash" : provider === "openai" ? "gpt-4.1-mini" : "n/a";
  return { provider, model: config.fastModel ?? defaultModel };
}

export const app = express();

app.disable("x-powered-by");
// Nginx on the VM is the public door. Trust one proxy so rate limits see the farmer's IP.
app.set("trust proxy", 1);
app.use((req, res, next) => {
  const requestId = typeof req.header("x-request-id") === "string" ? req.header("x-request-id")! : randomUUID();
  res.locals.requestId = requestId;
  res.setHeader("X-Request-ID", requestId);
  next();
});
const allowedOrigins = new Set(config.corsOrigins.split(",").map((value) => value.trim()).filter(Boolean));

/** Expo web / Metro send Origin: http://localhost:8081 (or similar). Native RN often sends none. */
function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin || origin === "null") return true;
  if (config.nodeEnv !== "production") return true;
  if (allowedOrigins.has(origin)) return true;
  try {
    const { hostname } = new URL(origin);
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "10.0.2.2") return true;
  } catch {
    return false;
  }
  return false;
}

app.use(cors({
  origin(origin, callback) {
    // callback(null, false) denies without throwing — Error here became HTTP 500 for mobile/Expo.
    if (isAllowedCorsOrigin(origin)) return callback(null, true);
    callback(null, false);
  },
  credentials: true,
}));
// Crop photo endpoint carries a base64 image (up to ~5.4 MB encoded); every other route keeps the
// tight 256 KB default so the rest of the API stays protected from large bodies.
const smallJsonParser = express.json({ limit: "256kb", strict: true });
const imageJsonParser = express.json({ limit: "6mb", strict: true });
app.use((req, res, next) => (req.path === "/api/ai/vision/crop" || req.path === "/api/ai/stt" ? imageJsonParser(req, res, next) : smallJsonParser(req, res, next)));

// SINGLE_INSTANCE_ONLY rate limiter (see rate-limiter.ts) — swap for a shared-store
// implementation of the same RateLimiter interface before running multiple instances.
const rateLimiter = new InMemoryRateLimiter(60, 60_000);
app.use((req, res, next) => {
  if (req.path === "/health" || req.path === "/admin" || req.path.startsWith("/admin/")) return next();
  const key = req.ip || req.socket.remoteAddress || "unknown";
  const { count, limit } = rateLimiter.hit(key);
  res.setHeader("RateLimit-Limit", String(limit));
  res.setHeader("RateLimit-Remaining", String(Math.max(0, limit - count)));
  if (count > limit) return res.status(429).json({ error: "RATE_LIMITED", requestId: res.locals.requestId });
  next();
});

/**
 * Phase-1 public-AI abuse controls (see docs/public-ai-access.md). Layered on top of the general
 * per-IP limiter above: since there is no login, IP is the only available key — used here strictly
 * for rate limiting/abuse detection, never as an application identity (see item 30 in the brief).
 * Crop is deliberately given a much tighter budget than simple price questions, since one crop
 * session costs roughly 8x a simple lookup in real model calls (measured, see docs/pilot-verification.md).
 */
// DISTRIBUTED_RATE_LIMIT_ENABLED defaults to false: the shared-Postgres-counter migration these
// need (prisma/migrations/manual/0001_distributed_rate_and_budget.sql) has not been applied to
// production (see src/api/distributed-store.ts's policy comment) — flipping this on before that
// migration runs is harmless (SupabaseRateLimiter probes once and falls back to the identical
// in-process behavior below), but it stays off by default so today's behavior is unchanged.
function makeLimiter(limit: number, windowMs: number): RateLimiter | SupabaseRateLimiter {
  const local = new InMemoryRateLimiter(limit, windowMs);
  return config.distributedRateLimitEnabled ? new SupabaseRateLimiter(limit, windowMs, local) : local;
}

const publicAiLimiter = makeLimiter(config.publicAiRequestsPerMinute, 60_000);
const publicResearchLimiter = makeLimiter(config.publicResearchRequestsPerHour, 3_600_000);
const publicCropSessionLimiter = makeLimiter(config.publicCropSessionsPerHour, 3_600_000);
const publicVisionLimiter = makeLimiter(config.publicVisionRequestsPerHour, 3_600_000);
const publicSttLimiter = makeLimiter(10, 3_600_000);

function perFeatureRateLimit(limiter: RateLimiter | SupabaseRateLimiter) {
  return async (req: Request, res: Response, next: express.NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const { count, limit } = "hitAsync" in limiter ? await limiter.hitAsync(key) : limiter.hit(key);
    if (count > limit) {
      res.status(429).json({ error: "RATE_LIMITED", requestId: res.locals.requestId });
      return;
    }
    next();
  };
}

const QueryBodySchema = z.object({
  message: z.string().trim().min(1).max(8_000),
  sessionId: z.string().max(200).optional(),
  runId: z.string().regex(/^run_[A-Za-z0-9_-]{6,40}$/).optional(),
  language: z.enum(["en", "si", "ta"]).optional(),
  // Client-supplied context hints only (e.g. "which price card was this asked from"). The
  // backend re-resolves these against the real commodity/market catalog below — it never trusts
  // a client-supplied name or id directly as fact, only as a lookup key.
  context: z.object({
    commodityId: z.number().int().positive().optional(),
    marketId: z.number().int().positive().optional(),
    observedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    unit: z.string().max(32).optional(),
    screen: z.enum(["home", "prices", "detail", "ask", "season"]).optional(),
    candidateCommodityIds: z.array(z.number().int().positive()).max(8).optional(),
    candidateMarketIds: z.array(z.number().int().positive()).max(8).optional(),
  }).optional(),
});

type QueryContextBody = z.infer<typeof QueryBodySchema>["context"];

/** Resolves client-supplied numeric context hints into real catalog names, never trusting them as-is. */
async function resolveQueryContext(context?: QueryContextBody): Promise<{
  selectedProduct?: string;
  selectedMarket?: string;
  observedDate?: string;
  unit?: string;
  screen?: QueryContextBody extends undefined ? undefined : NonNullable<QueryContextBody>["screen"];
  candidateCommodityNames?: string[];
  candidateMarketNames?: string[];
}> {
  if (!context) return {};
  const needCommodities = Boolean(context.commodityId || context.candidateCommodityIds?.length);
  const needMarkets = Boolean(context.marketId || context.candidateMarketIds?.length);
  const [commodities, markets] = await Promise.all([
    needCommodities ? commodityRepository.list() : Promise.resolve([]),
    needMarkets ? marketRepository.list() : Promise.resolve([]),
  ]);
  const commodityNames = new Map(commodities.map((c) => [c.id, c.name]));
  const marketNames = new Map(markets.map((m) => [m.id, m.name]));
  return {
    selectedProduct: context.commodityId ? commodityNames.get(context.commodityId) : undefined,
    selectedMarket: context.marketId ? marketNames.get(context.marketId) : undefined,
    observedDate: context.observedDate,
    unit: context.unit,
    screen: context.screen,
    candidateCommodityNames: context.candidateCommodityIds
      ?.map((id) => commodityNames.get(id))
      .filter((name): name is string => Boolean(name)),
    candidateMarketNames: context.candidateMarketIds
      ?.map((id) => marketNames.get(id))
      .filter((name): name is string => Boolean(name)),
  };
}
const CropStartBodySchema = z.object({
  problemDescription: z.string().trim().min(3).max(8_000), crop: z.string().trim().min(2).max(100).optional(),
  language: z.enum(["en", "si", "ta"]).default("en"), imageEvidenceIds: z.array(z.string().max(200)).max(5).optional(),
});
const CropResponseBodySchema = z.object({ answer: z.string().trim().min(1).max(4_000), stateVersion: z.number().int().positive() });
const cropSessionRepository = new CropSessionRepository();

// Inngest Endpoint
app.use(
  "/api/inngest",
  serve({
    client: inngest,
    functions: ingestionFunctions,
  })
);

// Session in-memory store for active conversations
const sessionCache: Map<string, LankaPriceState> = new Map();

// 1. Root Query Endpoint — PUBLIC (Phase 1 has no login; see docs/public-ai-access.md).
// A valid JWT is honored if supplied (resolveOptionalUser), but is never required.
app.post("/api/ai/query", resolveOptionalUser, perFeatureRateLimit(publicAiLimiter), async (req: Request, res: Response) => {
  const startTime = Date.now();
  try {
    const { message, sessionId: suppliedSession, language, context, runId } = QueryBodySchema.parse(req.body);
    const sessionId = suppliedSession || `sess_${randomUUID()}`;

    const resolvedContext = await resolveQueryContext(context);
    const output = await handleFarmerQuery({
      message,
      sessionId,
      language,
      runId,
      screen: {
        commodityName: resolvedContext.selectedProduct,
        marketName: resolvedContext.selectedMarket,
        observedDate: resolvedContext.observedDate,
        unit: resolvedContext.unit,
        screen: resolvedContext.screen,
        candidateCommodityNames: resolvedContext.candidateCommodityNames,
        candidateMarketNames: resolvedContext.candidateMarketNames,
      },
    });
    logger.info(
      {
        requestId: output.requestId,
        userId: req.user?.id,
        durationMs: Date.now() - startTime,
        intent: output.intent,
        sessionId: output.sessionId,
        tools: output.toolTrace,
      },
      "Executed /api/ai/query"
    );

    const answer = output.response;
    const videos = answer.type === "answer" ? (answer.report ?? []).flatMap((block) => {
      if (block.type !== "video" || !block.url || !block.title) return [];
      return [{ url: block.url, title: block.title, thumbnail_url: block.thumbnail_url, duration: block.duration }];
    }) : [];
    const response = answer.type === "answer" && videos.length ? {
      ...answer,
      videos,
      content: [
        answer.content,
        ...videos.filter((video) => !answer.content.includes(video.url))
          .map((video) => `${video.title} (${video.url})`),
      ].join("\n\n"),
    } : answer;
    res.json({
      requestId: output.requestId,
      sessionId: output.sessionId,
      intent: output.intent,
      language: output.language,
      response,
      claims: output.claims,
      evidenceCount: output.evidenceCount,
      sourceCount: output.sourceCount,
    });
  } catch (err: any) {
    logger.error({ requestId: res.locals.requestId, userId: req.user?.id, error: err.message }, "Error in /api/ai/query");
    if (err instanceof ModelProviderUnavailableError) {
      return res.status(503).json({ error: "MODEL_PROVIDER_UNAVAILABLE", requestId: res.locals.requestId });
    }
    const status = err instanceof z.ZodError ? 400 : err instanceof StructuredOutputFailureError ? 503 : 500;
    res.status(status).json({
      error: err instanceof z.ZodError ? "INVALID_REQUEST" : err instanceof StructuredOutputFailureError ? err.code : "INTERNAL_ERROR",
      requestId: res.locals.requestId,
    });
  }
});

/** A caveat in any of the three languages that the cause is not confirmed. */
const NOT_A_DIAGNOSIS = /diagnos|confirm|certaint|තහවුරු|නිශ්චිත|உறுதி|சரிபார்/i;

// 1b. Crop Photo Analysis — PUBLIC, rate-limited. Uses DeepSeek vision (deepseek-flash). Output is an
// unverified visual assessment with official-guidance citations, never a confirmed diagnosis.
// With research=true a plant photo then continues into the farmer research agent (1), which asks for what
// is still missing and answers from the official crop guide; that answer is returned under "response".
app.post("/api/ai/vision/crop", resolveOptionalUser, perFeatureRateLimit(publicVisionLimiter), async (req: Request, res: Response) => {
  try {
    const body = CropPhotoRequestSchema.parse(req.body);
    const photoTask = (status: "running" | "complete") =>
      publishAgentTasks(body.runId, [{ id: "photo", type: "analyze_photo", goal: toolGoal("analyze_photo", {}, body.language), status }]);
    photoTask("running");
    const analysis = await analyzeCropPhoto(body);
    photoTask("complete");
    let researched: Awaited<ReturnType<typeof handleFarmerQuery>> | undefined;
    let researchNote: string | undefined;
    if (body.research && analysis.isPlantPhoto) {
      try {
        researched = await handleFarmerQuery({
          message: body.notes?.trim() || PHOTO_QUESTION[body.language],
          // A session lets the agent ask the farmer through chips and carry the case to the next message.
          sessionId: body.sessionId ?? `sess_${randomUUID()}`,
          language: body.language,
          runId: body.runId,
          photo: { ...photoObservation(analysis), crop: body.crop },
        });
      } catch (err: any) {
        if (err instanceof ModelProviderUnavailableError) throw err;
        // The photo check on its own is still worth showing; the farmer is told the fuller answer is missing.
        logger.error({ requestId: res.locals.requestId, error: err?.message ?? String(err) }, "Research after a photo failed");
        researchNote = RESEARCH_UNAVAILABLE_NOTE[body.language];
      }
    }
    let response = researched?.response;
    if (response?.type === "answer" && !response.limitations?.some((line) => NOT_A_DIAGNOSIS.test(line))) {
      // The answer is expected to say so itself; the standing disclaimer is added only when it does not.
      response = { ...response, limitations: [...(response.limitations ?? []), analysis.disclaimer] };
    }
    logger.info({
      requestId: res.locals.requestId, userId: req.user?.id, findings: analysis.findings.length, guidance: analysis.officialGuidance.length,
      researched: Boolean(researched), intent: researched?.intent, tools: researched?.toolTrace,
    }, "Executed /api/ai/vision/crop");
    res.json({
      requestId: researched?.requestId ?? res.locals.requestId,
      ...analysis,
      ...(researched ? {
        response, sessionId: researched.sessionId, intent: researched.intent, language: researched.language,
        evidenceCount: researched.evidenceCount, sourceCount: researched.sourceCount,
      } : {}),
      ...(researchNote ? { researchNote } : {}),
    });
  } catch (err: any) {
    const msg = err?.message ?? "";
    logger.error({ requestId: res.locals.requestId, error: msg }, "Error in /api/ai/vision/crop");
    if (err instanceof z.ZodError) return res.status(400).json({ error: "INVALID_REQUEST", detail: err.issues[0]?.message, requestId: res.locals.requestId });
    if (err instanceof ModelProviderUnavailableError) {
      return res.status(503).json({ error: "MODEL_PROVIDER_UNAVAILABLE", requestId: res.locals.requestId });
    }
    if (msg.startsWith("INVALID_IMAGE")) return res.status(400).json({ error: "INVALID_IMAGE", detail: msg.replace("INVALID_IMAGE: ", ""), requestId: res.locals.requestId });
    if (msg.startsWith("VISION_UNAVAILABLE") || msg.startsWith("VISION_PROVIDER_ERROR")) return res.status(503).json({ error: "VISION_UNAVAILABLE", requestId: res.locals.requestId });
    if (msg.startsWith("VISION_PARSE_FAILED") || err instanceof z.ZodError) return res.status(502).json({ error: "VISION_OUTPUT_INVALID", requestId: res.locals.requestId });
    res.status(500).json({ error: "INTERNAL_ERROR", requestId: res.locals.requestId });
  }
});

// 2. Crop Investigation Start Endpoint — PUBLIC, but rate-limited more tightly than simple
// queries (crop costs ~8x more real model calls per conversation) and issues an unforgeable
// resume token the client must present to continue this specific session (see
// src/domain/crop/session-token.ts) — no-login must not mean anyone who learns a sessionId can
// resume someone else's crop investigation.
app.post("/api/ai/crop/start", resolveOptionalUser, perFeatureRateLimit(publicCropSessionLimiter), async (req: Request, res: Response) => {
  try {
    const { problemDescription, crop, language, imageEvidenceIds } = CropStartBodySchema.parse(req.body);
    const sessionId = `crop_sess_${randomUUID()}`;
    const runner = new CropInvestigationGraphRunner();

    const initialState: LankaPriceState = LankaPriceStateSchema.parse({
      requestId: `req_${Date.now()}`,
      sessionId,
      language,
      userMessage: problemDescription,
      imageEvidenceIds,
      entities: { crops: crop ? [crop] : [], markets: [], locations: [] },
      evidence: [],
      claims: [],
      sources: [],
      toolResults: [],
      errors: [],
    });
    const started = await runner.start(initialState);
    const result = started.state;
    sseManager.broadcast(sessionId, "crop_question_ready", { sessionId, stateVersion: started.stateVersion });

    res.json({
      sessionId,
      resumeToken: issueResumeToken(sessionId),
      stateVersion: started.stateVersion,
      status: result.cropInvestigation?.status,
      response: result.response,
    });
  } catch (err: any) {
    if (err instanceof StructuredOutputFailureError) {
      return res.status(503).json({ error: err.code, requestId: res.locals.requestId });
    }
    if (err instanceof ModelProviderUnavailableError) {
      return res.status(503).json({ error: "MODEL_PROVIDER_UNAVAILABLE", requestId: res.locals.requestId });
    }
    const status = err instanceof z.ZodError ? 400 : String(err?.message).includes("CHECKPOINT") ? 503 : 500;
    res.status(status).json({ error: status === 400 ? "INVALID_REQUEST" : status === 503 ? "CHECKPOINT_STORE_UNAVAILABLE" : "INTERNAL_ERROR" });
  }
});

// 3. Crop Investigation Respond (Resume Interrupted Graph) — PUBLIC, but requires the resume
// token issued by /api/ai/crop/start for this exact sessionId. A caller who only knows/guesses
// the sessionId (e.g. from a leaked log line or shared link) cannot resume someone else's session.
app.post("/api/ai/crop/:sessionId/respond", resolveOptionalUser, async (req: Request, res: Response) => {
  try {
    const { sessionId } = req.params;
    if (!verifyResumeToken(sessionId, req.header("x-crop-session-token"))) {
      res.status(403).json({ error: "INVALID_SESSION_TOKEN", requestId: res.locals.requestId });
      return;
    }
    const { answer, stateVersion } = CropResponseBodySchema.parse(req.body);
    const runner = new CropInvestigationGraphRunner();
    sseManager.broadcast(sessionId, "crop_resumed", { sessionId, stateVersion });
    const resumed = await runner.resume(sessionId, stateVersion, answer);
    const result = resumed.state;
    sseManager.broadcast(sessionId, result.cropInvestigation?.status === "WAITING_FOR_USER" ? "crop_question_ready" : "crop_result_ready", {
      sessionId, stateVersion: resumed.stateVersion, status: result.cropInvestigation?.status,
    });

    res.json({
      sessionId,
      stateVersion: resumed.stateVersion,
      status: result.cropInvestigation?.status,
      caseUnderstanding: result.cropInvestigation?.caseUnderstanding,
      response: result.response,
    });
  } catch (err: any) {
    if (err instanceof StaleSessionVersionError) return res.status(409).json({ error: err.code, sessionId: req.params.sessionId, expectedVersion: err.expectedVersion });
    if (err instanceof StructuredOutputFailureError) return res.status(503).json({ error: err.code, requestId: res.locals.requestId });
    if (err instanceof ModelProviderUnavailableError) return res.status(503).json({ error: "MODEL_PROVIDER_UNAVAILABLE", requestId: res.locals.requestId });
    const status = err instanceof z.ZodError ? 400 : String(err?.message).includes("CHECKPOINT") ? 503 : 500;
    res.status(status).json({ error: status === 400 ? "INVALID_REQUEST" : status === 503 ? "CHECKPOINT_STORE_UNAVAILABLE" : "INTERNAL_ERROR" });
  }
});

const ResearchBodySchema = z.object({
  topic: z.string().trim().min(3).max(2_000),
  language: z.enum(["en", "si", "ta"]).default("en"),
  runId: z.string().max(200).optional(),
});

// 4. Agriculture Deep Research Endpoint — PUBLIC, rate-limited per hour (research is far more
// expensive than a simple lookup: DB + RAG + possible external fetch + synthesis).
app.post("/api/ai/research", resolveOptionalUser, perFeatureRateLimit(publicResearchLimiter), async (req: Request, res: Response) => {
  try {
    const { topic, language, runId } = ResearchBodySchema.parse(req.body);

    const activeRunId = runId || `run_${Date.now()}`;
    sseManager.broadcast(activeRunId, "progress", { stage: "planning", topic });

    const runner = new ResearchGraphRunner();
    const state = LankaPriceStateSchema.parse({
      requestId: activeRunId,
      userMessage: topic,
      language,
      entities: { crops: [], markets: [], locations: [] },
      evidence: [],
      claims: [],
      sources: [],
      toolResults: [],
      errors: [],
    });

    sseManager.broadcast(activeRunId, "progress", { stage: "discovering_sources" });
    const result = await runner.run(state);

    sseManager.broadcast(activeRunId, "progress", { stage: "completed" });
    res.json({
      runId: activeRunId,
      response: result.response,
      sources: result.sources,
      claims: result.claims,
    });
  } catch (err: any) {
    if (err instanceof StructuredOutputFailureError) {
      return res.status(503).json({ error: err.code, requestId: res.locals.requestId });
    }
    if (err instanceof ModelProviderUnavailableError) {
      return res.status(503).json({ error: "MODEL_PROVIDER_UNAVAILABLE", requestId: res.locals.requestId });
    }
    const status = err instanceof z.ZodError ? 400 : 500;
    res.status(status).json({ error: status === 400 ? "INVALID_REQUEST" : "INTERNAL_ERROR", requestId: res.locals.requestId });
  }
});

// 5. Session State Retrieval — PUBLIC read path for the crop flow, but still requires the resume
// token for a crop_sess_* id (same hijack protection as respond) so a guessed/leaked sessionId
// cannot be used to read someone else's in-progress crop case. Non-crop session ids (the
// in-memory query sessionCache) have no equivalent secret today and remain unauthenticated reads —
// acceptable for Phase 1 since that cache holds no more than what the original query already
// returned to its caller.
const LESSON_LEVELS = new Set(["basic", "advanced"]);
const LESSON_LANGUAGES = new Set(["si", "ta", "en"]);
const LESSON_TRACKS = new Set(["crop", "topic"]);

// Lessons are static corpus reads. The general per-IP limiter above is the same budget as other reads.
app.get("/api/ai/lessons/v2", resolveOptionalUser, async (req: Request, res: Response) => {
  try {
    const crop = typeof req.query.crop === "string" ? req.query.crop : undefined;
    const topic = typeof req.query.topic === "string" ? req.query.topic : undefined;
    const track = typeof req.query.track === "string" ? req.query.track : undefined;
    const level = typeof req.query.level === "string" ? req.query.level : undefined;
    const language = typeof req.query.language === "string" ? req.query.language : undefined;
    if (level && !LESSON_LEVELS.has(level)) return res.status(400).json({ error: "INVALID_LEVEL", requestId: res.locals.requestId });
    if (language && !LESSON_LANGUAGES.has(language)) return res.status(400).json({ error: "INVALID_LANGUAGE", requestId: res.locals.requestId });
    if (track && !LESSON_TRACKS.has(track)) return res.status(400).json({ error: "INVALID_TRACK", requestId: res.locals.requestId });
    const rows = await loadLessonRows();
    res.json(listLessonsV2(rows, {
      crop,
      topic,
      track: track as LessonTrack | undefined,
      level: level as LessonLevel | undefined,
      language: language as AgriLanguage | undefined,
    }));
  } catch {
    res.status(503).json({ error: "LESSONS_UNAVAILABLE", requestId: res.locals.requestId });
  }
});

app.get("/api/ai/lessons/v2/:id", resolveOptionalUser, async (req: Request, res: Response) => {
  try {
    const detail = lessonDetailV2(await loadLessonRows(), String(req.params.id));
    if (!detail) return res.status(404).json({ error: "LESSON_NOT_FOUND", requestId: res.locals.requestId });
    res.json(detail);
  } catch {
    res.status(503).json({ error: "LESSONS_UNAVAILABLE", requestId: res.locals.requestId });
  }
});

app.get("/api/ai/lessons", resolveOptionalUser, async (req: Request, res: Response) => {
  try {
    const crop = typeof req.query.crop === "string" ? req.query.crop : undefined;
    const level = typeof req.query.level === "string" ? req.query.level : undefined;
    const language = typeof req.query.language === "string" ? req.query.language : undefined;
    if (level && !LESSON_LEVELS.has(level)) return res.status(400).json({ error: "INVALID_LEVEL", requestId: res.locals.requestId });
    if (language && !LESSON_LANGUAGES.has(language)) return res.status(400).json({ error: "INVALID_LANGUAGE", requestId: res.locals.requestId });
    const rows = await loadLessonRows();
    res.json(listLessons(rows, {
      crop,
      level: level as LessonLevel | undefined,
      language: language as AgriLanguage | undefined,
    }));
  } catch {
    res.status(503).json({ error: "LESSONS_UNAVAILABLE", requestId: res.locals.requestId });
  }
});

app.get("/api/ai/lessons/:id", resolveOptionalUser, async (req: Request, res: Response) => {
  try {
    const detail = lessonDetail(await loadLessonRows(), String(req.params.id));
    if (!detail) return res.status(404).json({ error: "LESSON_NOT_FOUND", requestId: res.locals.requestId });
    res.json(detail);
  } catch {
    res.status(503).json({ error: "LESSONS_UNAVAILABLE", requestId: res.locals.requestId });
  }
});

const PushRegisterSchema = z.object({
  token: z.string().trim().min(10).max(200),
  platform: z.enum(["ios", "android", "web"]),
  district: z.string().trim().max(40).optional(),
  language: z.enum(["en", "si", "ta"]).optional(),
});

app.post("/api/ai/push/register", resolveOptionalUser, async (req: Request, res: Response) => {
  try {
    const body = PushRegisterSchema.parse(req.body);
    await registerPushToken(body);
    res.json({ registered: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    res.status(message === "INVALID_PUSH_TOKEN" || error instanceof z.ZodError ? 400 : 503).json({
      error: message === "INVALID_PUSH_TOKEN" ? "INVALID_PUSH_TOKEN" : "PUSH_REGISTER_FAILED",
      requestId: res.locals.requestId,
    });
  }
});

const SttBodySchema = z.object({
  audioBase64: z.string().min(20).max(3_500_000),
  mimeType: z.string().trim().min(5).max(40),
  language: z.enum(["en", "si", "ta"]).default("si"),
});

app.post("/api/ai/stt", resolveOptionalUser, perFeatureRateLimit(publicSttLimiter), async (req: Request, res: Response) => {
  try {
    const body = SttBodySchema.parse(req.body);
    res.json(await transcribeSpeech(body.audioBase64, body.mimeType, body.language));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (error instanceof z.ZodError || message === "INVALID_AUDIO") {
      return res.status(400).json({ error: "INVALID_AUDIO", requestId: res.locals.requestId });
    }
    res.status(503).json({ error: message === "STT_EMPTY" ? "STT_EMPTY" : "STT_UNAVAILABLE", requestId: res.locals.requestId });
  }
});

app.get("/api/ai/session/:sessionId", resolveOptionalUser, async (req: Request, res: Response) => {
  try {
    const { sessionId } = req.params;
    if (sessionId.startsWith("crop_sess_") && !verifyResumeToken(sessionId, req.header("x-crop-session-token"))) {
      res.status(403).json({ error: "INVALID_SESSION_TOKEN", requestId: res.locals.requestId });
      return;
    }
    const checkpoint = await cropSessionRepository.get(sessionId);
    if (checkpoint) return res.json({ session: checkpoint.serializedState, checkpoint: {
      sessionId: checkpoint.sessionId, threadId: checkpoint.threadId, stateVersion: checkpoint.stateVersion,
      graphNode: checkpoint.graphNode, status: checkpoint.status, expiresAt: checkpoint.expiresAt, updatedAt: checkpoint.updatedAt,
    } });
    const session = sessionCache.get(sessionId);
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json({ session });
  } catch (error) {
    res.status(503).json({ error: "CHECKPOINT_STORE_UNAVAILABLE" });
  }
});

// 6. SSE Progress Stream Endpoint — PUBLIC. Carries only coarse stage-progress events (e.g.
// "discovering_sources"), never full answer content or evidence text, so knowing/guessing a
// high-entropy runId/sessionId exposes progress-watching only, not the ability to act on the
// session — the actions themselves (respond, read full session) remain resume-token protected above.
app.get("/api/ai/run/:runId/stream", resolveOptionalUser, (req: Request, res: Response) => {
  const { runId } = req.params;
  sseManager.register(runId, res);
});

// 7. Source Ingest Trigger Endpoint (triggers Inngest event)
app.post("/api/ingest/source", async (req: Request, res: Response) => {
  try {
    // Ingestion auth is enforced in every environment, never gated on NODE_ENV. The only
    // exception is a dedicated, explicitly-opted-in test flag (isolated integration tests),
    // never an implicit "non-production" bypass.
    const isIsolatedTestBypass = config.nodeEnv === "test" && config.testAuthBypassToken
      && req.header("x-test-auth-bypass") === config.testAuthBypassToken;
    if (!isIsolatedTestBypass) {
      if (!config.ingestionApiKey) return res.status(503).json({ error: "INGESTION_DISABLED", requestId: res.locals.requestId });
      const supplied = req.header("x-ingestion-key") ?? "";
      const expected = Buffer.from(config.ingestionApiKey);
      const received = Buffer.from(supplied);
      if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
        return res.status(401).json({ error: "UNAUTHORIZED", requestId: res.locals.requestId });
      }
    }
    const input = z.object({
      url: z.string().url().max(2_000), authorityScore: z.number().min(0).max(1).optional(),
      commodityIds: z.array(z.number().int().positive()).max(50).optional(),
      marketIds: z.array(z.number().int().positive()).max(50).optional(),
    }).parse(req.body);
    const runId = randomUUID();

    // Dispatch event to Inngest without blocking the HTTP response
    inngest
      .send({
        name: "source.document.ingest",
        data: { ...input, runId },
      })
      .catch((err) => {
        logger.warn({ error: err.message }, "Inngest background dispatch warning");
      });

    res.json({ accepted: true, runId, url: input.url });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 8. Optional Read-Only MCP Endpoint (JSON-RPC 2.0)
app.post("/mcp", requireSupabaseUser, async (req: Request, res: Response) => {
  const mcpServer = createLankaPriceMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  try {
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err: any) {
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", id: req.body?.id ?? null, error: { code: -32603, message: "Internal MCP error" } });
  } finally {
    await transport.close().catch(() => undefined);
    await mcpServer.close().catch(() => undefined);
  }
});

// 9. Health Check
app.get("/health", async (req: Request, res: Response) => {
  const [{ error }, vectorStore, embeddingProvider, cropCheckpoints, sourceStorage, weather] = await Promise.all([
    getSupabasePublicClient().from("commodity").select("id").limit(1),
    getVectorStore().health(), embeddingProviderHealth(),
    cropSessionRepository.health(), new SupabaseSourceStorage().health(), getWeatherProvider().health(),
  ]);
  const priceStatus = error ? "unavailable" : "ok";
  const resolvedProvider = resolveConfiguredProvider();
  const budget = getProviderCallBudget(resolvedProvider.provider, resolvedProvider.model);
  const lastRequest = budget.lastOutcome();
  const keyConfigured = resolvedProvider.provider === "google" ? Boolean(config.geminiApiKey)
    : resolvedProvider.provider === "deepseek" ? Boolean(config.deepseekApiKey)
    : resolvedProvider.provider === "openai" ? Boolean(config.openaiApiKey) : false;
  const llm = !keyConfigured || lastRequest?.status === "failed" || budget.isExhausted() ? "degraded" : lastRequest ? "ok" : "unverified";
  const dependencies = {
    supabaseDataApi: priceStatus,
    llm,
    embeddingProvider: embeddingProvider.status,
    vectorStore: vectorStore.status,
    cropCheckpoints: cropCheckpoints.status,
    sourceStorage: sourceStorage.status,
    weather: weather.status,
  };
  const overall = priceStatus === "ok" && vectorStore.status === "ok" && embeddingProvider.status === "ok"
    && cropCheckpoints.status === "ok" && sourceStorage.status === "ok" && weather.status === "ok" ? "ok" : "degraded";
  res.status(priceStatus === "ok" ? 200 : 503).json({
    status: overall,
    service: "lanka-price",
    dependencies,
    // Provider/model name only — never a key or any secret. Budget state is per-provider (see
    // src/models/provider-budget.ts); reported for whichever provider is actually configured now.
    modelProvider: {
      provider: resolvedProvider.provider,
      model: resolvedProvider.model,
      status: dependencies.llm,
      configured: keyConfigured,
      lastRequest: lastRequest ?? null,
    },
    providerBudget: budget.status(),
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

mountAdmin(app);

app.use((err: unknown, req: Request, res: Response, _next: express.NextFunction) => {
  if ((err as { type?: string })?.type === "entity.too.large") {
    return res.status(413).json({ error: "PAYLOAD_TOO_LARGE", requestId: res.locals.requestId });
  }
  logger.error({ requestId: res.locals.requestId, userId: req.user?.id, error: err instanceof Error ? err.message : String(err) }, "Unhandled API error");
  res.status(err instanceof z.ZodError ? 400 : 500).json({ error: err instanceof z.ZodError ? "INVALID_REQUEST" : "INTERNAL_ERROR", requestId: res.locals.requestId });
});

export function startServer() {
  const port = config.port;
  const host = process.env.HOST || "127.0.0.1";
  return app.listen(port, host, () => {
    logger.info(`Lanka Price Express API listening on ${host}:${port}`);
  });
}

if (process.env.NODE_ENV !== "test") {
  startServer();
}
