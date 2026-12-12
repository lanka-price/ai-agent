import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PdfExtractor } from "../../src/ingestion/pdf/extractor.js";
import { ocrPagesRead, resetOcrPagesRead } from "../../src/ingestion/pdf/ocr.js";

const exec = promisify(execFile);

async function samplePdf(): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const first = document.addPage([600, 800]);
  first.drawText("Weekly Food Commodities Bulletin", { x: 40, y: 750, size: 16, font });
  first.drawText("Verified narrative about wholesale market observations in Sri Lanka.", { x: 40, y: 710, size: 11, font });
  const second = document.addPage([600, 800]);
  for (const [text, x, y] of [
    ["Commodity", 40, 730], ["Market", 190, 730], ["Rs/kg", 340, 730],
    ["Tomato", 40, 700], ["Dambulla", 190, 700], ["235", 340, 700],
    ["Potato", 40, 670], ["Colombo", 190, 670], ["310", 340, 670],
  ] as Array<[string, number, number]>) second.drawText(text, { x, y, size: 11, font });
  document.setTitle("HARTI Weekly Food Commodities Bulletin");
  document.setAuthor("HARTI");
  return document.save();
}

describe("PDF source extraction", () => {
  it("preserves page and structured table-row provenance", async () => {
    resetOcrPagesRead();
    const result = await new PdfExtractor().extract(await samplePdf(), "fallback.pdf");
    expect(result.pageCount).toBe(2);
    expect(result.title).toContain("HARTI");
    expect(result.pages.map((page) => page.pageNumber)).toEqual([1, 2]);
    expect(result.pages.every((page) => page.extractionMethod === "text")).toBe(true);
    expect(ocrPagesRead()).toBe(0);
    const tomato = result.tables.find((table) => Object.values(table.row).includes("Tomato"));
    expect(tomato).toMatchObject({ pageNumber: 2, headers: ["Commodity", "Market", "Rs/kg"] });
    expect(tomato?.row).toEqual({ Commodity: "Tomato", Market: "Dambulla", "Rs/kg": "235" });
    const chunk = result.chunks.find((item) => item.metadata.contentKind === "pdf_table_row" && item.content.includes("Tomato"));
    expect(chunk?.metadata).toMatchObject({ pageNumber: 2, tableHeaders: ["Commodity", "Market", "Rs/kg"] });
  });

  it("fails explicitly when a blank page still has no text after OCR", async () => {
    const document = await PDFDocument.create();
    document.addPage([100, 100]);
    await expect(new PdfExtractor().extract(await document.save(), "scan.pdf")).rejects.toThrow("PDF_PARSE_FAILED");
  }, 120_000);
});

async function imagePdf(sentence: string, withTextPage: boolean): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "lp-scan-"));
  const png = join(dir, "page.png");
  await exec("convert", ["-background", "white", "-fill", "black", "-gravity", "center", "-size", "1100x320", "-pointsize", "36", `caption:${sentence}`, png]);
  const document = await PDFDocument.create();
  if (withTextPage) {
    const font = await document.embedFont(StandardFonts.Helvetica);
    const textPage = document.addPage([600, 400]);
    textPage.drawText("Weekly Food Commodities Bulletin verified narrative for wholesale markets.", { x: 40, y: 300, size: 12, font });
  }
  const image = await document.embedPng(await readFile(png));
  const page = document.addPage([1100, 320]);
  page.drawImage(image, { x: 0, y: 0, width: 1100, height: 320 });
  return document.save();
}

describe("scanned PDF OCR", () => {
  it("reads an image-only page and keeps the page number", async () => {
    resetOcrPagesRead();
    const result = await new PdfExtractor().extract(await imagePdf("Tomato leaf curl is a virus of chilli.", false), "scan.pdf");
    expect(ocrPagesRead()).toBe(1);
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]).toMatchObject({ pageNumber: 1, extractionMethod: "ocr" });
    expect(result.pages[0].text.toLowerCase()).toMatch(/chilli|chili|virus|tomato/);
    expect(result.pages[0].ocrConfidence).toBeGreaterThan(45);
  }, 120_000);

  it("leaves a text page on the text layer and OCRs only the image page", async () => {
    resetOcrPagesRead();
    const result = await new PdfExtractor().extract(await imagePdf("Tomato leaf curl is a virus of chilli.", true), "mixed.pdf");
    expect(ocrPagesRead()).toBe(1);
    const textPage = result.pages.find((page) => page.extractionMethod === "text");
    const scanned = result.pages.find((page) => page.extractionMethod === "ocr");
    expect(textPage?.text).toContain("Weekly Food Commodities Bulletin");
    expect(textPage?.pageNumber).toBe(1);
    expect(scanned?.pageNumber).toBe(2);
    expect(scanned?.text.toLowerCase()).toMatch(/chilli|chili|virus|tomato/);
  }, 120_000);
});
