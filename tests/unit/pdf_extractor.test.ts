import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PdfExtractor } from "../../src/ingestion/pdf/extractor.js";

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
    const result = await new PdfExtractor().extract(await samplePdf(), "fallback.pdf");
    expect(result.pageCount).toBe(2);
    expect(result.title).toContain("HARTI");
    expect(result.pages.map((page) => page.pageNumber)).toEqual([1, 2]);
    const tomato = result.tables.find((table) => Object.values(table.row).includes("Tomato"));
    expect(tomato).toMatchObject({ pageNumber: 2, headers: ["Commodity", "Market", "Rs/kg"] });
    expect(tomato?.row).toEqual({ Commodity: "Tomato", Market: "Dambulla", "Rs/kg": "235" });
    const chunk = result.chunks.find((item) => item.metadata.contentKind === "pdf_table_row" && item.content.includes("Tomato"));
    expect(chunk?.metadata).toMatchObject({ pageNumber: 2, tableHeaders: ["Commodity", "Market", "Rs/kg"] });
  });

  it("fails explicitly when OCR would be required", async () => {
    const document = await PDFDocument.create();
    document.addPage([100, 100]);
    await expect(new PdfExtractor().extract(await document.save(), "scan.pdf")).rejects.toThrow("PDF_PARSE_FAILED");
  });
});
