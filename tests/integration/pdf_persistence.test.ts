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
  it("refuses to store a fixture host in the production corpus", async () => {
    const service = new PersistentIngestionService();
    const request = { runId: randomUUID(), eventId: randomUUID(), url: fetched(new Uint8Array()).url };
    const bytesA = await pdf("235");
    await expect(service.storeRaw(request, fetched(bytesA))).rejects.toThrow(/SOURCE_NOT_TRUSTED|FIXTURE_NOT_ALLOWED/);
  });
});
