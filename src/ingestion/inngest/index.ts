import { createHash } from "node:crypto";
import { Inngest } from "inngest";
import { config } from "../../config/index.js";
import { logger } from "../../observability/logger.js";
import { IngestionRequest, PersistentIngestionService, safeError } from "../service.js";
import { FetchResult } from "../../search/fetch/engine.js";
import { startIngestion } from "../schedule.js";
import { SupabaseAgriRepository } from "../../repositories/supabase_agri_repository.js";
import { warnForStaleSources } from "../health.js";
import { archiveEmbeddingProvider } from "../../infrastructure/embeddings/provider.js";
import { cleanupExpiredSessionMemory } from "../../graphs/farmer/session-memory.js";

type StepFetchResult = Omit<FetchResult, "body"> & { bodyBase64?: string };

function serializeFetch(result: FetchResult): StepFetchResult {
  const { body, ...rest } = result;
  // PDF bytes can exceed durable-step payload limits. The store-raw step re-fetches
  // and writes them directly to private Storage; extraction then downloads that object.
  return { ...rest, bodyBase64: body && !result.contentType.includes("application/pdf") ? Buffer.from(body).toString("base64") : undefined };
}

function hydrateFetch(result: StepFetchResult): FetchResult {
  const { bodyBase64, ...rest } = result;
  return { ...rest, body: bodyBase64 ? new Uint8Array(Buffer.from(bodyBase64, "base64")) : undefined };
}

export const inngest = new Inngest({ id: "lanka-price-app", eventKey: config.inngestEventKey });

function uuidFrom(value: string): string {
  const hex = createHash("sha256").update(value).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8).join("")}-${hex.slice(8, 12).join("")}-${hex.slice(12, 16).join("")}-${hex.slice(16, 20).join("")}-${hex.slice(20).join("")}`;
}

export const ingestSourceDocument = inngest.createFunction(
  { id: "ingest-source-document", retries: 3 },
  [{ event: "source.document.ingest" }, { event: "source.document.reingest" }],
  async ({ event, step }) => {
    const service = new PersistentIngestionService();
    if (typeof event.data.url !== "string" || !event.data.url) throw new Error("INVALID_INGESTION_EVENT: url is required");
    const runId = typeof event.data.runId === "string" ? event.data.runId : uuidFrom(event.id ?? event.data.url);
    const request: IngestionRequest = {
      runId, eventId: event.id ?? runId, url: event.data.url,
      authorityScore: event.data.authorityScore, commodityIds: event.data.commodityIds,
      marketIds: event.data.marketIds,
    };
    let stage = "PENDING";
    let documentId: string | undefined;
    const started = Date.now();
    try {
      await step.run("begin-run", () => service.begin(request));
      const sourceValidation = await step.run("validate-source", () => service.validateSource(request));
      const sourceTrust = sourceValidation.sourceTrust;
      stage = "FETCHING";
      const serializedFetch = await step.run("fetch", async () => serializeFetch(await service.fetch(request)));
      const fetched = hydrateFetch(serializedFetch);
      stage = "STORE_RAW";
      const rawSource = await step.run("store-raw", () => service.storeRaw(request, fetched));
      stage = "PARSING";
      const parsed = await step.run("extract", () => service.parse(request, fetched, rawSource ?? undefined));
      const normalizedParsed = parsed as unknown as import("../service.js").ParsedIngestionDocument;
      stage = "PERSISTING";
      const persistence = await step.run("persist-revision", async () => {
        const source = service.sourceIdentity(normalizedParsed);
        const input = service.documentInput(normalizedParsed, source);
        documentId = input.documentId;
        await service.repo.updateRun(request.runId, { status: "PERSISTING", stage: "PERSISTING", documentId, contentHash: input.contentHash });
        await service.repo.upsertSource(source);
        const prepared = await service.repo.prepareDocument(input);
        return { source, input, prepared };
      });
      documentId = persistence.input.documentId;
      if (persistence.prepared.unchanged) {
        await step.run("finalize-unchanged", () => service.repo.updateRun(request.runId, {
          status: "SKIPPED_UNCHANGED", stage: "FINALIZE", documentId, contentHash: persistence.input.contentHash, completed: true,
        }));
        return { runId: request.runId, documentId, revisionId: persistence.prepared.revisionId, status: "SKIPPED_UNCHANGED", chunks: 0 };
      }
      stage = "CHUNKING";
      const chunks = await step.run("chunk", async () => service.chunks(normalizedParsed));
      if (!chunks.length) throw new Error("PARSE_FAILED: document produced no chunks");
      stage = "EMBEDDING";
      const embeddings = await step.run("embed", () => service.embed(request, chunks));
      stage = "INDEXING";
      const stored = await step.run("persist-vectors", async () => {
        await service.repo.updateRun(request.runId, { status: "INDEXING", stage: "INDEXING", chunksCreated: chunks.length, embeddingsCreated: embeddings.length });
        const records = service.embeddedChunks(persistence.input, persistence.prepared.revisionId, persistence.source, chunks, embeddings, request, sourceTrust);
        await service.vectorStore.upsertChunks(records);
        return records.length;
      });
      stage = "FINALIZE";
      await step.run("finalize", async () => {
        await service.repo.activateRevision(documentId!, persistence.prepared.revisionId);
        await service.repo.updateRun(request.runId, {
          status: "COMPLETE", stage: "FINALIZE", documentId, contentHash: persistence.input.contentHash,
          chunksCreated: stored, embeddingsCreated: embeddings.length, completed: true,
        });
      });
      logger.info({ ingestionRunId: request.runId, sourceId: persistence.source.sourceId, documentId,
        revisionId: persistence.prepared.revisionId, storageObject: persistence.input.storageObjectPath,
        pageCount: persistence.input.pageCount, tablesExtracted: persistence.input.tablesExtracted,
        contentHash: persistence.input.contentHash,
        chunkCount: stored, embeddingProvider: archiveEmbeddingProvider(), embeddingModel: config.embeddingModel,
        vectorStore: config.vectorStore, durationMs: Date.now() - started }, "Completed persistent source ingestion");
      return { runId: request.runId, documentId, revisionId: persistence.prepared.revisionId, status: "COMPLETE", chunks: stored };
    } catch (error) {
      const safe = safeError(error);
      await step.run("record-failure", async () => {
        await service.repo.updateRun(request.runId, { status: "FAILED", stage, documentId, errorCode: safe.code, errorMessage: safe.message, completed: true });
        await service.repo.recordError({ runId: request.runId, source: new URL(request.url).hostname.slice(0, 32), documentUrl: request.url, stage, errorCode: safe.code, errorMessage: safe.message, documentId });
      });
      logger.error({ ingestionRunId: request.runId, documentId, stage, errorCode: safe.code, durationMs: Date.now() - started }, "Persistent ingestion failed");
      throw error;
    }
  }
);

export const refreshSourceRegistry = inngest.createFunction(
  { id: "refresh-source-registry" }, { event: "source.registry.refresh" },
  async ({ event }) => ({ status: "ACCEPTED", sourceId: event.data.sourceId })
);

export const reindexSourceDocument = inngest.createFunction(
  { id: "reindex-source-document", retries: 2 },
  [{ event: "source.document.reembed" }, { event: "source.document.reindex" }],
  async ({ event, step }) => {
    await step.sendEvent("request-reingestion", { name: "source.document.reingest", data: event.data });
    return { status: "REINGEST_REQUESTED", documentId: event.data.documentId };
  }
);

export const agriDisasterRefresh = inngest.createFunction(
  { id: "agri-disaster-refresh", retries: 0 },
  { cron: "TZ=Asia/Colombo 0 */12 * * *" },
  async () => (config.disasterCronEnabled ? startIngestion("disaster") : { started: false, reason: "DISASTER_CRON_ENABLED is off" })
);

export const agriWeeklyRefresh = inngest.createFunction(
  { id: "agri-weekly-refresh", retries: 0 },
  { cron: "TZ=Asia/Colombo 0 2 * * 0" },
  async () => (config.agriWeeklyCronEnabled ? startIngestion("weekly") : { started: false, reason: "AGRI_WEEKLY_CRON_ENABLED is off" })
);

export const agriIngestionHealthcheck = inngest.createFunction(
  { id: "agri-ingestion-healthcheck", retries: 0 },
  { cron: "TZ=Asia/Colombo 0 3 * * *" },
  async () => {
    const states = await new SupabaseAgriRepository().getStates();
    warnForStaleSources(states, (details, message) => logger.warn(details, message));
    return { checked: states.length };
  }
);

export const agentSessionMemoryCleanup = inngest.createFunction(
  { id: "agent-session-memory-cleanup", retries: 0 },
  { cron: "TZ=Asia/Colombo 30 3 * * *" },
  async () => cleanupExpiredSessionMemory()
);

export const ingestionFunctions = [ingestSourceDocument, refreshSourceRegistry, reindexSourceDocument, agriDisasterRefresh, agriWeeklyRefresh, agriIngestionHealthcheck, agentSessionMemoryCleanup];
