import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const configSchema = z.object({
  port: z.coerce.number().default(3000),
  nodeEnv: z.enum(["development", "production", "test"]).default("development"),
  logLevel: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  databaseUrl: z.string().optional(),
  supabaseUrl: z.string().url().optional(),
  supabasePublishableKey: z.string().min(20).optional(),
  supabaseSecretKey: z.string().min(20).optional(),
  priceRepositoryDriver: z.enum(["supabase", "prisma"]).default("supabase"),
  geminiApiKey: z.string().optional(),
  openaiApiKey: z.string().optional(),
  deepseekApiKey: z.string().optional(),
  deepseekBaseUrl: z.string().url().default("https://api.deepseek.com"),
  modelProvider: z.enum(["google", "openai", "deepseek"]).optional(),
  fastModel: z.string().optional(),
  strongModel: z.string().optional(),
  inngestEventKey: z.string().default("test"),
  inngestSigningKey: z.string().default("test"),
  corsOrigins: z.string().default("http://localhost:3000"),
  ingestionApiKey: z.string().min(24).optional(),
  vectorStore: z.enum(["supabase", "pinecone"]).default("supabase"),
  // "gemini" is an alias for "google". "cohere" only serves the agri_documents corpus.
  embeddingProvider: z.enum(["google", "gemini", "openai", "cohere"]).default("google")
    .transform((value) => (value === "gemini" ? "google" : value)),
  embeddingModel: z.string().default("gemini-embedding-2"),
  // agri_documents (search_rag corpus). Falls back to GEMINI_API_KEY for the Gemini adapter.
  embeddingApiKey: z.string().optional(),
  // Cohere embeddings for agri_documents when EMBEDDING_PROVIDER=cohere.
  cohereApiKey: z.string().optional(),
  // Minimum blended match_documents score per embedding provider. Cohere scores run about 0.08 below Gemini.
  agriMinScoreGemini: z.coerce.number().min(0).max(1).default(0.35),
  agriMinScoreCohere: z.coerce.number().min(0).max(1).default(0.28),
  agriIngestEmbeddingApiKey: z.string().optional(),
  // Paid ingest key: raise the daily text ceiling. Unset keeps the free-tier 1,000-text guard.
  agriIngestPaidKey: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  agriDailyTextCap: z.coerce.number().int().positive().optional(),
  agriQueryEmbeddingApiKey: z.string().optional(),
  agriEmbeddingModel: z.string().optional(),
  agriImageBucket: z.string().min(3).default("agri-images"),
  youtubeApiKey: z.string().optional(),
  youtubeTranscribeModel: z.string().default("gemini-3.5-flash-lite"),
  disasterCronEnabled: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  agriWeeklyCronEnabled: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  embeddingDimensions: z.coerce.number().int().positive().default(768),
  embeddingBatchSize: z.coerce.number().int().min(1).max(100).default(20),
  pineconeApiKey: z.string().optional(),
  pineconeIndexHost: z.string().url().optional(),
  cropSessionTtlDays: z.coerce.number().int().min(1).max(365).default(30),
  cropQuestionSoftMax: z.coerce.number().int().min(3).max(7).default(6),
  sourceStorageBucket: z.string().min(3).default("agriculture-sources"),
  maxSourceBytes: z.coerce.number().int().positive().max(20 * 1024 * 1024).default(20 * 1024 * 1024),
  weatherProvider: z.enum(["weatherapi", "openweathermap", "unconfigured"]).default("unconfigured"),
  weatherApiKey: z.string().optional(),
  // Test-only escape hatch for auth middleware. Only has any effect when nodeEnv === "test" AND
  // this value is explicitly set (never in a real deployment's env), so production auth can never
  // be bypassed by an accidental NODE_ENV misconfiguration.
  testAuthBypassToken: z.string().min(8).optional(),
  // Comma-separated list of trusted source domains for ingestion, e.g. "harti.gov.lk,cbsl.gov.lk".
  // Domains not on this list are marked REVIEW_REQUIRED rather than silently trusted.
  trustedIngestionDomains: z.string().default(
    "harti.gov.lk,agrimin.gov.lk,doa.gov.lk,cbsl.gov.lk,statistics.gov.lk,meteo.gov.lk,dmc.gov.lk,agrariandept.gov.lk,dea.gov.lk,irrigation.gov.lk,cri.gov.lk,tri.lk,rrisl.gov.lk,agri.pdn.ac.lk,agri.ruh.ac.lk,fao.org,cgiar.org"
  ),
  // Server-only secret used to derive anonymous crop-session resume tokens (HMAC), never sent to
  // any client and never derivable from a leaked sessionId alone. See src/domain/crop/session-token.ts.
  cropSessionSecret: z.string().min(24),
  // Phase-1 public-AI abuse controls (see docs/public-ai-access.md). Layered on top of the
  // existing per-IP InMemoryRateLimiter; kept configurable rather than hardcoded.
  publicAiRequestsPerMinute: z.coerce.number().int().positive().default(10),
  publicResearchRequestsPerHour: z.coerce.number().int().positive().default(6),
  publicCropSessionsPerHour: z.coerce.number().int().positive().default(3),
  // Crop photo analysis (DeepSeek vision) is the most expensive per-request operation; default is strict.
  publicVisionRequestsPerHour: z.coerce.number().int().positive().default(10),
  // NOTE: z.coerce.boolean() is a real trap for env-var flags — it coerces via JS's `Boolean(x)`,
  // so the STRING "false" (any non-empty string) coerces to `true`. Both flags below instead parse
  // the literal string "true"/"false" (matching how RUN_LIVE_MODEL_TESTS etc. are checked
  // elsewhere in this codebase) so `FLAG=false` in .env actually means false.
  //
  // Off by default: the shared-Postgres-counter migration this needs has not been applied to
  // production (see prisma/migrations/manual/0001_distributed_rate_and_budget.sql and
  // src/api/distributed-store.ts's policy comment). Safe to flip on before that migration runs —
  // it falls back to the same in-process behavior as when this is false.
  distributedRateLimitEnabled: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  // Deferred crop optimization (see docs/pilot-hardening.md, "Crop Optimization Benchmark"): skip
  // a real evaluateCaseUnderstanding call when the observation set provably hasn't changed since
  // the last one. Default false until the A/B benchmark result is reviewed for this deployment.
  cropSkipUnchangedAssessment: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  // Durable farmer conversation memory (docs/sql/72_agent_session_memory.sql): read-through/
  // write-through persistence for the in-process conversation focus + research case, so a deploy
  // or crash mid-conversation does not wipe what the agent remembers about the farmer's case.
  // On by default: before the table is applied it costs one failed probe per process lifetime
  // and then behaves exactly like the previous in-memory-only code (see
  // src/graphs/farmer/session-memory.ts); set "false" to disable persistence entirely.
  persistentSessionMemoryEnabled: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  // Provider budget circuit breaker: once this fraction of the assumed daily call budget has been
  // consumed (tracked in-process, per provider), new requests fail fast with
  // AI_CAPACITY_TEMPORARILY_UNAVAILABLE instead of making a doomed call. The Gemini free-tier
  // default (20/day) must never be silently applied to a different provider with different real
  // limits — see src/models/provider-budget.ts, which now keys budgets by provider.
  assumedDailyModelCallBudget: z.coerce.number().int().positive().default(20),
  // DeepSeek has no daily request cap (measured: concurrent-request limits, not RPD) — this is a
  // separate, operational Lanka Price budget, not a provider-imposed one. A high default reflects
  // that reality rather than carrying Gemini's free-tier assumption into a different provider.
  deepseekDailyModelCallBudget: z.coerce.number().int().positive().default(5_000),
});

const parsed = configSchema.safeParse({
  port: process.env.PORT,
  nodeEnv: process.env.NODE_ENV,
  logLevel: process.env.LOG_LEVEL,
  databaseUrl: process.env.DATABASE_URL,
  supabaseUrl: process.env.SUPABASE_URL,
  supabasePublishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
  supabaseSecretKey: process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
  priceRepositoryDriver: process.env.PRICE_REPOSITORY_DRIVER,
  geminiApiKey: process.env.GEMINI_API_KEY,
  openaiApiKey: process.env.OPENAI_API_KEY,
  deepseekApiKey: process.env.DEEPSEEK_API_KEY,
  deepseekBaseUrl: process.env.DEEPSEEK_BASE_URL,
  modelProvider: process.env.MODEL_PROVIDER,
  fastModel: process.env.FAST_MODEL,
  strongModel: process.env.STRONG_MODEL,
  inngestEventKey: process.env.INNGEST_EVENT_KEY,
  inngestSigningKey: process.env.INNGEST_SIGNING_KEY,
  corsOrigins: process.env.CORS_ORIGINS,
  ingestionApiKey: process.env.INGESTION_API_KEY,
  vectorStore: process.env.VECTOR_STORE,
  embeddingProvider: process.env.EMBEDDING_PROVIDER || undefined,
  cohereApiKey: process.env.COHERE_API_KEY || undefined,
  agriMinScoreGemini: process.env.AGRI_MIN_SCORE_GEMINI || undefined,
  agriMinScoreCohere: process.env.AGRI_MIN_SCORE_COHERE || undefined,
  embeddingModel: process.env.EMBEDDING_MODEL,
  agriIngestEmbeddingApiKey: process.env.AGRI_INGEST_EMBEDDING_API_KEY || undefined,
  agriIngestPaidKey: process.env.AGRI_INGEST_PAID_KEY,
  agriDailyTextCap: process.env.AGRI_DAILY_TEXT_CAP || undefined,
  agriQueryEmbeddingApiKey: process.env.AGRI_QUERY_EMBEDDING_API_KEY || undefined,
  embeddingApiKey: process.env.EMBEDDING_API_KEY || undefined,
  agriEmbeddingModel: process.env.AGRI_EMBEDDING_MODEL || undefined,
  agriImageBucket: process.env.AGRI_IMAGE_BUCKET,
  youtubeApiKey: process.env.YOUTUBE_API_KEY || undefined,
  youtubeTranscribeModel: process.env.YOUTUBE_TRANSCRIBE_MODEL || undefined,
  disasterCronEnabled: process.env.DISASTER_CRON_ENABLED,
  agriWeeklyCronEnabled: process.env.AGRI_WEEKLY_CRON_ENABLED,
  embeddingDimensions: process.env.EMBEDDING_DIMENSIONS,
  embeddingBatchSize: process.env.EMBEDDING_BATCH_SIZE,
  pineconeApiKey: process.env.PINECONE_API_KEY,
  pineconeIndexHost: process.env.PINECONE_INDEX_HOST,
  cropSessionTtlDays: process.env.CROP_SESSION_TTL_DAYS,
  cropQuestionSoftMax: process.env.CROP_QUESTION_SOFT_MAX,
  sourceStorageBucket: process.env.SOURCE_STORAGE_BUCKET,
  maxSourceBytes: process.env.MAX_SOURCE_BYTES,
  weatherProvider: process.env.WEATHER_PROVIDER,
  weatherApiKey: process.env.WEATHER_API_KEY,
  testAuthBypassToken: process.env.TEST_AUTH_BYPASS_TOKEN,
  trustedIngestionDomains: process.env.TRUSTED_INGESTION_DOMAINS,
  cropSessionSecret: process.env.CROP_SESSION_SECRET,
  publicAiRequestsPerMinute: process.env.PUBLIC_AI_REQUESTS_PER_MINUTE,
  publicResearchRequestsPerHour: process.env.PUBLIC_RESEARCH_REQUESTS_PER_HOUR,
  publicCropSessionsPerHour: process.env.PUBLIC_CROP_SESSIONS_PER_HOUR,
  publicVisionRequestsPerHour: process.env.PUBLIC_VISION_REQUESTS_PER_HOUR,
  distributedRateLimitEnabled: process.env.DISTRIBUTED_RATE_LIMIT_ENABLED,
  persistentSessionMemoryEnabled: process.env.PERSISTENT_SESSION_MEMORY_ENABLED,
  cropSkipUnchangedAssessment: process.env.CROP_SKIP_UNCHANGED_ASSESSMENT,
  assumedDailyModelCallBudget: process.env.ASSUMED_DAILY_MODEL_CALL_BUDGET,
  deepseekDailyModelCallBudget: process.env.DEEPSEEK_DAILY_MODEL_CALL_BUDGET,
});

if (!parsed.success) {
  console.error("Configuration validation error:", parsed.error.format());
  throw new Error("Invalid configuration");
}

export const config = parsed.data;
