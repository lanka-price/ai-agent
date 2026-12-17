import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { TextChunk } from "../../search/indexing/chunker.js";
import { DocumentChunker } from "../../search/indexing/chunker.js";
import { ocrPdfPages } from "./ocr.js";

export interface PdfTableEvidence {
  pageNumber: number; tableTitle?: string; headers: string[]; row: Record<string, string>;
  normalizedEntities?: { commodityId?: number; marketId?: number; date?: string; unit?: string };
}
export interface PdfPage {
  pageNumber: number;
  text: string;
  extractionMethod: "text" | "ocr";
  ocrConfidence?: number;
}
export interface PdfExtractionResult {
  title: string; author?: string; subject?: string; pageCount: number; pages: PdfPage[];
  tables: PdfTableEvidence[]; chunks: TextChunk[]; warnings: string[];
}
export interface PdfExtractOptions {
  language?: "en" | "si" | "ta";
  maxPages?: number;
  textOnly?: boolean;
}

type PositionedItem = { text: string; x: number; y: number };
const require = createRequire(import.meta.url);
const standardFontDataUrl = join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + sep;

export class PdfExtractor {
  private chunker = new DocumentChunker();

  async extract(bytes: Uint8Array, fallbackTitle: string, options: PdfExtractOptions = {}): Promise<PdfExtractionResult> {
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") throw new Error("PDF_PARSE_FAILED: invalid PDF signature");
    const loading = getDocument({ data: bytes.slice(), isEvalSupported: false, useWorkerFetch: false, standardFontDataUrl });
    try {
      const pdf = await loading.promise;
      const metadata = await pdf.getMetadata().catch(() => undefined);
      const info = (metadata?.info ?? {}) as Record<string, unknown>;
      const title = typeof info.Title === "string" && info.Title.trim() ? info.Title.trim() : fallbackTitle;
      const pages: PdfPage[] = [];
      const tables: PdfTableEvidence[] = [];
      const warnings: string[] = [];
      const weak: number[] = [];
      const pageLimit = Math.min(pdf.numPages, options.maxPages ?? pdf.numPages);
      for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const items: PositionedItem[] = (content.items as any[]).filter((item) => typeof item.str === "string" && item.str.trim())
          .map((item) => ({ text: item.str.trim(), x: Number(item.transform?.[4] ?? 0), y: Number(item.transform?.[5] ?? 0) }));
        const lines = this.lines(items);
        const text = lines.map((line) => line.map((item) => item.text).join(" ")).join("\n").trim();
        const letters = text.match(/\p{L}/gu)?.length ?? 0;
        if (letters >= 40) {
          pages.push({ pageNumber, text, extractionMethod: "text" });
          if (!options.textOnly) tables.push(...this.tables(lines, pageNumber));
        } else weak.push(pageNumber);
      }
      const ocrTargets = options.textOnly ? [] : weak.slice(0, 3);
      if (!options.textOnly && weak.length > ocrTargets.length) warnings.push("OCR read the first 3 scanned pages.");
      if (ocrTargets.length) {
        try {
          const language = options.language ?? "en";
          let recognized = await ocrPdfPages(bytes, ocrTargets, language);
          const retryPages = recognized.filter((page) => this.ocrLetters(page.text) >= 12 && page.confidence < 45).map((page) => page.pageNumber);
          const alternate = language === "en" ? "si" : "en";
          if (retryPages.length) {
            const second = await ocrPdfPages(bytes, retryPages, alternate);
            recognized = recognized.map((page) => second.find((item) => item.pageNumber === page.pageNumber && item.confidence > page.confidence) ?? page);
          }
          for (const page of recognized) {
            const letters = this.ocrLetters(page.text);
            if (page.confidence < 45 || letters < 12) {
              warnings.push(`Page ${page.pageNumber} OCR confidence ${Math.round(page.confidence)} was too low to use.`);
              continue;
            }
            pages.push({ pageNumber: page.pageNumber, text: page.text, extractionMethod: "ocr", ocrConfidence: page.confidence });
            if (page.confidence < 60) warnings.push(`Page ${page.pageNumber} OCR confidence ${Math.round(page.confidence)} is low.`);
            if (page.tableStatus === "TABLE_EXTRACTION_UNCERTAIN") warnings.push(`Page ${page.pageNumber} TABLE_EXTRACTION_UNCERTAIN`);
            if (page.tableStatus === "OK") {
              tables.push(...page.tables.map((table, index) => ({
                pageNumber: page.pageNumber,
                tableTitle: `OCR table ${index + 1}`,
                headers: table.headers,
                row: table.row,
              })));
            }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(`OCR failed: ${message}`);
          if (!pages.length) throw new Error(`PDF_PARSE_FAILED: ${message}`);
        }
      }
      pages.sort((a, b) => a.pageNumber - b.pageNumber);
      if (options.textOnly) {
        if (!pages.length) throw new Error("PDF_PARSE_FAILED: no extractable text.");
        return { title, pageCount: pdf.numPages, pages, tables, warnings, chunks: [] };
      }
      const chunks: TextChunk[] = [];
      for (const page of pages) {
        chunks.push(...this.chunker.chunkText(`${title}\nPage ${page.pageNumber}\n\n${page.text}`, 2_400, 320, {
          contentKind: "pdf_prose", documentTitle: title, pageNumber: page.pageNumber,
        }));
      }
      for (const table of tables) {
        const values = Object.entries(table.row).map(([header, value]) => `${header}: ${value}`);
        const text = [`Document: ${title}`, `Page: ${table.pageNumber}`, `Table: ${table.tableTitle ?? "Detected table"}`, ...values].join("\n");
        chunks.push({ chunkIndex: 0, content: text, tokenCountEstimate: Math.max(1, Math.ceil(text.length / 4)), metadata: {
          contentKind: "pdf_table_row", documentTitle: title, pageNumber: table.pageNumber,
          tableTitle: table.tableTitle, tableHeaders: table.headers, tableRow: table.row,
        } });
      }
      if (!pages.length) throw new Error(`PDF_PARSE_FAILED: no extractable text after OCR. ${warnings.join(" ")}`.trim());
      return { title, author: typeof info.Author === "string" ? info.Author : undefined,
        subject: typeof info.Subject === "string" ? info.Subject : undefined, pageCount: pdf.numPages,
        pages, tables, warnings, chunks: chunks.map((chunk, index) => ({ ...chunk, chunkIndex: index, metadata: { ...chunk.metadata, chunkIndex: index } })) };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("PDF_PARSE_FAILED")) throw error;
      throw new Error(`PDF_PARSE_FAILED: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await loading.destroy().catch(() => undefined);
    }
  }

  private ocrLetters(text: string): number {
    return text.match(/\p{L}/gu)?.length ?? 0;
  }

  private lines(items: PositionedItem[]): PositionedItem[][] {
    const sorted = [...items].sort((a, b) => Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x);
    const lines: PositionedItem[][] = [];
    for (const item of sorted) {
      const line = lines.find((candidate) => Math.abs(candidate[0].y - item.y) <= 2);
      if (line) line.push(item); else lines.push([item]);
    }
    return lines.map((line) => line.sort((a, b) => a.x - b.x));
  }

  private tables(lines: PositionedItem[][], pageNumber: number): PdfTableEvidence[] {
    const blocks: PositionedItem[][][] = [];
    let current: PositionedItem[][] = [];
    for (const line of lines) {
      const cells = this.cells(line);
      if (cells.length >= 2) current.push(cells.map((text, index) => ({ text, x: index, y: line[0].y })));
      else if (current.length >= 2) { blocks.push(current); current = []; }
      else current = [];
    }
    if (current.length >= 2) blocks.push(current);
    return blocks.flatMap((block, tableIndex) => {
      const width = Math.max(...block.map((row) => row.length));
      if (width < 2) return [];
      const headers = block[0].map((item, index) => item.text || `Column ${index + 1}`);
      while (headers.length < width) headers.push(`Column ${headers.length + 1}`);
      return block.slice(1).filter((row) => row.some((item) => item.text.trim())).map((row) => ({
        pageNumber, tableTitle: `Detected table ${tableIndex + 1}`, headers,
        row: Object.fromEntries(headers.map((header, index) => [header, row[index]?.text ?? ""])),
      }));
    });
  }

  private cells(line: PositionedItem[]): string[] {
    if (line.length < 2) return [];
    const cells: string[] = [];
    let current = line[0].text;
    for (let index = 1; index < line.length; index++) {
      const gap = line[index].x - line[index - 1].x;
      if (gap > 55) { cells.push(current); current = line[index].text; }
      else current += ` ${line[index].text}`;
    }
    cells.push(current);
    return cells;
  }
}
