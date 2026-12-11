import { randomUUID } from "node:crypto";
import { commodityRepository, marketRepository } from "../src/infrastructure/database/repositories.js";
import { PersistentIngestionService, safeError } from "../src/ingestion/service.js";

const url = process.argv[2];
if (!url) throw new Error("Usage: npm run ingest:once -- <https-url> [commodity] [market]");

const runId = randomUUID();
const commodityIds = process.argv[3] ? [(await commodityRepository.resolve(process.argv[3])).id] : undefined;
const marketIds = process.argv[4] ? [(await marketRepository.resolve(process.argv[4])).id] : undefined;
const request = { runId, eventId: `manual:${runId}`, url, commodityIds, marketIds };
const service = new PersistentIngestionService();
let stage = "PENDING";
let documentId: string | undefined;

try {
  await service.begin(request);
  stage = "FETCHING";
  const fetched = await service.fetch(request);
  stage = "STORE_RAW";
  const rawSource = await service.storeRaw(request, fetched);
  stage = "PARSING";
  const parsed = await service.parse(request, fetched, rawSource);
  const source = service.sourceIdentity(parsed);
  const input = service.documentInput(parsed, source);
  documentId = input.documentId;
  stage = "PERSISTING";
  await service.repo.updateRun(runId, { status: "PERSISTING", stage, documentId, contentHash: input.contentHash });
  await service.repo.upsertSource(source);
  const prepared = await service.repo.prepareDocument(input);
  if (prepared.unchanged) {
    await service.repo.updateRun(runId, { status: "SKIPPED_UNCHANGED", stage: "FINALIZE", documentId, contentHash: input.contentHash, completed: true });
    console.log(JSON.stringify({ runId, documentId, revisionId: prepared.revisionId, status: "SKIPPED_UNCHANGED", chunks: 0 }));
    process.exit(0);
  }
  stage = "CHUNKING";
  const chunks = service.chunks(parsed);
  stage = "EMBEDDING";
  const embeddings = await service.embed(request, chunks);
  stage = "INDEXING";
  await service.repo.updateRun(runId, { status: "INDEXING", stage, documentId, chunksCreated: chunks.length, embeddingsCreated: embeddings.length });
  const records = service.embeddedChunks(input, prepared.revisionId, source, chunks, embeddings, request);
  await service.vectorStore.upsertChunks(records);
  stage = "FINALIZE";
  await service.repo.activateRevision(documentId, prepared.revisionId);
  await service.repo.updateRun(runId, { status: "COMPLETE", stage, documentId, contentHash: input.contentHash, chunksCreated: records.length, embeddingsCreated: embeddings.length, completed: true });
  console.log(JSON.stringify({ runId, sourceId: source.sourceId, documentId, revisionId: prepared.revisionId, status: "COMPLETE", chunks: records.length, embeddings: embeddings.length }));
} catch (error) {
  const safe = safeError(error);
  await service.repo.updateRun(runId, { status: "FAILED", stage, documentId, errorCode: safe.code, errorMessage: safe.message, completed: true }).catch(() => undefined);
  await service.repo.recordError({ runId, source: new URL(url).hostname.slice(0, 32), documentUrl: url, stage, errorCode: safe.code, errorMessage: safe.message, documentId }).catch(() => undefined);
  throw error;
}
