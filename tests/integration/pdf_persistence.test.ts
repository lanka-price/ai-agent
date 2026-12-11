import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { randomUUID } from "node:crypto";
import { PersistentIngestionService } from "../../src/ingestion/service.js";
import { FetchResult } from "../../src/search/fetch/engine.js";

const enabled = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);

async function pdf(label: string): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const page = document.addPage([500, 700]);
  page.drawText("Commodity", { x: 40, y: 620, font }); page.drawText("Market", { x: 180, y: 620, font }); page.drawText("Rs/kg", { x: 320, y: 620, font });
  page.drawText("Tomato", { x: 40, y: 590, font }); page.drawText("Dambulla", { x: 180, y: 590, font }); page.drawText(label, { x: 320, y: 590, font });
  document.setTitle("Lanka Price PDF persistence fixture");
  return document.save();
}

function fetched(body: Uint8Array): FetchResult {
  const url = "https://fixtures.lankaprice.invalid/official-weekly-bulletin.pdf";
  return { url, finalUrl: url, statusCode: 200, contentType: "application/pdf", body,
    isExtractable: true, statusTag: "ok", durationMs: 1 };
}

describe.runIf(enabled)("real private PDF persistence", () => {
  it("keeps same binary idempotent and changed binary as a new immutable revision", async () => {
    const service = new PersistentIngestionService();
    const request = { runId: randomUUID(), eventId: randomUUID(), url: fetched(new Uint8Array()).url };
    await service.begin(request);
    const bytesA = await pdf("235");
    const storedA = await service.storeRaw(request, fetched(bytesA));
    const parsedA = await service.parse(request, fetched(bytesA), storedA);
    const source = service.sourceIdentity(parsedA);
    await service.repo.upsertSource(source);
    const inputA = service.documentInput(parsedA, source);
    const first = await service.repo.prepareDocument(inputA);
    const second = await service.repo.prepareDocument(inputA);
    expect(second).toMatchObject({ unchanged: false, revisionId: first.revisionId });
    const chunks = service.chunks(parsedA);
    const embeddings = await service.embed(request, chunks);
    await service.vectorStore.upsertChunks(service.embeddedChunks(inputA, first.revisionId, source, chunks, embeddings, request));
    await service.repo.activateRevision(inputA.documentId, first.revisionId);
    const indexed = await service.repo.prepareDocument(inputA);
    expect(indexed).toMatchObject({ unchanged: true, revisionId: first.revisionId });
    expect(storedA?.path).toContain(first.revisionId);
    expect(parsedA.pdf?.tables.some((table) => table.pageNumber === 1 && Object.values(table.row).includes("Tomato"))).toBe(true);

    const bytesB = await pdf("245");
    const storedB = await service.storeRaw(request, fetched(bytesB));
    const parsedB = await service.parse(request, fetched(bytesB), storedB);
    const changed = await service.repo.prepareDocument(service.documentInput(parsedB, source));
    expect(changed.revisionId).not.toBe(first.revisionId);
    expect(storedB?.path).not.toBe(storedA?.path);
  }, 30_000);
});
