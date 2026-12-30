import express, { type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { clearLessonCache } from "../api/lessons.js";
import { InMemoryRateLimiter } from "../api/rate-limiter.js";
import { config } from "../config/index.js";
import { ingestDailyTextCap, remainingEmbeddingTexts, usedEmbeddingTexts } from "../ingestion/quota.js";
import { getProviderCallBudget } from "../models/provider-budget.js";
import { agriRepository } from "../repositories/supabase_agri_repository.js";
import { adminActor, requireAdmin } from "./auth.js";
import { controlService, listJobs, runTimerJob, sourceKeys, spawnIngest, TIMER_JOBS, type TimerJobId } from "./jobs.js";
import { audit, corpusStats, recentActions, usageToday } from "./store.js";
import { listPushTokens, pushOverview, recordPush, sendExpoPush } from "../push/expo.js";

const limiter = new InMemoryRateLimiter(30, 60_000);
const adminDir = join(dirname(fileURLToPath(import.meta.url)), "../../admin");

function rateLimit(req: Request, res: Response, next: express.NextFunction): void {
  const key = req.ip || req.socket.remoteAddress || "unknown";
  const { count, limit } = limiter.hit(key);
  if (count > limit) {
    res.status(429).json({ error: "RATE_LIMITED", requestId: res.locals.requestId });
    return;
  }
  next();
}

function usageMap(rows: Array<{ provider: string; metric: string; count: number }>): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    out[row.provider] ??= {};
    out[row.provider][row.metric] = row.count;
  }
  return out;
}

async function overview() {
  const [jobs, states, stats, usage, actions] = await Promise.all([
    listJobs(),
    agriRepository.getStates(),
    corpusStats(),
    usageToday(),
    recentActions(),
  ]);
  const cap = ingestDailyTextCap(config.agriIngestPaidKey, config.agriDailyTextCap);
  const used = usedEmbeddingTexts(states);
  const resolved = config.modelProvider ?? "deepseek";
  const model = config.fastModel ?? "deepseek-flash";
  const budget = getProviderCallBudget(resolved, model).status();
  const counters = usageMap(usage);
  const geminiIngest = counters["gemini-ingest"] ?? {};
  const geminiLive = counters["gemini-live"] ?? {};
  const cohere = counters.cohere ?? {};
  const deepseek = counters[resolved] ?? counters.deepseek ?? {};
  return {
    jobs,
    sources: sourceKeys().map((key) => {
      const state = states.find((row) => row.source === key);
      const statsRow = state?.lastStats ?? {};
      return {
        key,
        lastRunAt: state?.lastRunAt ?? null,
        lastSuccessAt: state?.lastSuccessAt ?? null,
        skipped: statsRow.skipped ?? 0,
        failed: statsRow.failed ?? 0,
        textsToday: statsRow.embeddingTextsToday ?? 0,
        chunks: (statsRow.totals as { chunks?: number } | undefined)?.chunks ?? 0,
      };
    }),
    quota: {
      dayTextsUsed: used,
      cap,
      remaining: remainingEmbeddingTexts(states, cap),
      warn: remainingEmbeddingTexts(states, cap) < cap * 0.1,
    },
    corpus: stats,
    llm: {
      provider: budget.provider,
      model: budget.model,
      callsInWindow: budget.callsInWindow,
      budget: budget.budget,
      windowResetAt: budget.windowResetAt,
      errorsToday: deepseek.errors ?? 0,
      callsToday: deepseek.calls ?? budget.callsInWindow,
    },
    embeddings: {
      provider: config.embeddingProvider,
      ingestTexts: geminiIngest.texts ?? used,
      liveTexts: geminiLive.texts ?? 0,
      gemini429: (geminiIngest["429"] ?? 0) + (geminiLive["429"] ?? 0),
      cohereTexts: cohere.texts ?? 0,
      cohere429: cohere["429"] ?? 0,
      estimatedUsd: Number((((geminiIngest.tokens ?? 0) + (geminiLive.tokens ?? 0)) * 0.15 / 1_000_000 + (cohere.tokens ?? 0) * 0.1 / 1_000_000).toFixed(4)),
    },
    cohere: {
      provider: config.embeddingProvider,
      standby: config.embeddingProvider !== "cohere",
      vectors: (stats.vectors as Record<string, unknown> | undefined) ?? null,
    },
    actions,
    timers: TIMER_JOBS.map((job) => job.id),
    push: await pushOverview().catch(() => ({ tokens: 0, districts: {}, history: [] })),
    autoPush: process.env.AUTO_PUSH_WARNINGS === "true",
  };
}

async function withAudit(action: string, detail: Record<string, unknown>, run: () => Promise<unknown>): Promise<{ ok: boolean; result: unknown }> {
  try {
    const result = await run();
    await audit(adminActor(), action, detail, "ok");
    return { ok: true, result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await audit(adminActor(), action, detail, message).catch(() => undefined);
    throw error;
  }
}

export function mountAdmin(app: express.Express): void {
  if (existsSync(adminDir)) {
    app.use("/admin", express.static(adminDir, { index: "index.html", fallthrough: true }));
  }

  const api = express.Router();
  api.use(rateLimit, requireAdmin);

  api.get("/overview", async (_req, res) => {
    try {
      res.json(await overview());
    } catch (error) {
      res.status(503).json({ error: "ADMIN_UNAVAILABLE", message: error instanceof Error ? error.message : "unavailable" });
    }
  });

  api.get("/search", async (req, res) => {
    const query = String(req.query.q ?? "").trim();
    if (!query || query.length > 300) {
      res.status(400).json({ error: "INVALID_QUERY" });
      return;
    }
    try {
      const started = Date.now();
      const embedding = await agriRepository.embedQuery(query);
      const hits = await agriRepository.matchDocuments(embedding, query, 5);
      const latencyMs = Date.now() - started;
      await audit(adminActor(), "search", { query, latencyMs }, "ok");
      res.json({
        latencyMs,
        hits: hits.map((hit) => ({
          id: hit.id,
          score: hit.score,
          snippet: hit.content.slice(0, 280),
          metadata: hit.metadata,
        })),
      });
    } catch (error) {
      res.status(503).json({ error: "SEARCH_FAILED", message: error instanceof Error ? error.message : "unavailable" });
    }
  });

  api.post("/jobs/:id/run", async (req, res) => {
    const id = req.params.id as TimerJobId;
    if (!TIMER_JOBS.some((job) => job.id === id)) {
      res.status(400).json({ error: "UNKNOWN_JOB" });
      return;
    }
    try {
      const done = await withAudit("job.run", { id }, () => runTimerJob(id));
      res.status(202).json(done);
    } catch (error) {
      res.status(500).json({ error: "JOB_FAILED", message: error instanceof Error ? error.message : "failed" });
    }
  });

  api.post("/sources/:key/run", async (req, res) => {
    const key = req.params.key;
    if (!sourceKeys().includes(key)) {
      res.status(400).json({ error: "UNKNOWN_SOURCE" });
      return;
    }
    try {
      const done = await withAudit("source.run", { key }, async () => spawnIngest(key));
      res.status(202).json(done);
    } catch (error) {
      res.status(500).json({ error: "SOURCE_RUN_FAILED", message: error instanceof Error ? error.message : "failed" });
    }
  });

  api.post("/sources/:key/reembed", async (req, res) => {
    const key = req.params.key;
    const body = z.object({ confirm: z.literal(true), reason: z.string().trim().min(8).max(300) }).safeParse(req.body);
    if (!sourceKeys().includes(key) || !body.success) {
      res.status(400).json({ error: "CONFIRM_AND_REASON_REQUIRED" });
      return;
    }
    try {
      const done = await withAudit("source.reembed", { key, reason: body.data.reason }, async () => spawnIngest(key, ["--refresh"]));
      res.status(202).json(done);
    } catch (error) {
      res.status(500).json({ error: "REEMBED_FAILED", message: error instanceof Error ? error.message : "failed" });
    }
  });

  api.post("/lessons/cache/clear", async (_req, res) => {
    try {
      await withAudit("lessons.cache.clear", {}, async () => {
        clearLessonCache();
        return { cleared: true };
      });
      res.json({ cleared: true });
    } catch (error) {
      res.status(500).json({ error: "CACHE_CLEAR_FAILED", message: error instanceof Error ? error.message : "failed" });
    }
  });

  api.post("/service/restart", async (req, res) => {
    if (req.body?.confirm !== true) {
      res.status(400).json({ error: "CONFIRM_REQUIRED" });
      return;
    }
    try {
      const done = await withAudit("service.restart", {}, () => controlService("restart"));
      res.json(done);
    } catch (error) {
      res.status(500).json({ error: "SERVICE_FAILED", message: error instanceof Error ? error.message : "failed" });
    }
  });

  api.post("/service/stop", async (req, res) => {
    if (req.body?.confirm !== true || req.body?.confirmAgain !== true) {
      res.status(400).json({ error: "DOUBLE_CONFIRM_REQUIRED" });
      return;
    }
    try {
      const done = await withAudit("service.stop", {}, () => controlService("stop"));
      res.json(done);
    } catch (error) {
      res.status(500).json({ error: "SERVICE_FAILED", message: error instanceof Error ? error.message : "failed" });
    }
  });

  api.post("/push/test", async (req, res) => {
    const body = z.object({ token: z.string().trim().min(10), title: z.string().trim().min(1).max(80).default("Lanka Price"), body: z.string().trim().min(1).max(180).default("Test notification") }).safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "INVALID_PUSH" });
      return;
    }
    try {
      const done = await withAudit("push.test", { token: body.data.token.slice(0, 24) }, async () => {
        const result = await sendExpoPush([body.data.token], body.data.title, body.data.body);
        await recordPush("test", null, body.data.title, body.data.body, undefined, result);
        return result;
      });
      res.json(done);
    } catch (error) {
      res.status(500).json({ error: "PUSH_FAILED", message: error instanceof Error ? error.message : "failed" });
    }
  });

  api.post("/push/send", async (req, res) => {
    const body = z.object({
      topic: z.string().trim().max(40).optional(),
      title: z.string().trim().min(1).max(80),
      body_si: z.string().trim().min(1).max(180),
      url: z.string().url().optional(),
      confirm: z.literal(true),
    }).safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "CONFIRM_REQUIRED" });
      return;
    }
    try {
      const done = await withAudit("push.send", { topic: body.data.topic ?? "broadcast" }, async () => {
        const tokens = await listPushTokens(body.data.topic);
        const result = await sendExpoPush(tokens.map((row) => row.token), body.data.title, body.data.body_si, body.data.url);
        await recordPush("broadcast", body.data.topic ?? "broadcast", body.data.title, body.data.body_si, body.data.url, result);
        return result;
      });
      res.json(done);
    } catch (error) {
      res.status(500).json({ error: "PUSH_FAILED", message: error instanceof Error ? error.message : "failed" });
    }
  });

  app.use("/admin/api", api);
}
