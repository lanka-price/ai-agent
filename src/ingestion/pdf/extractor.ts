import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { TextChunk } from "../../search/indexing/chunker.js";
import { DocumentChunker } from "../../search/indexing/chunker.js";

export interface PdfTableEvidence {
  pageNumber: number; tableTitle?: string; headers: string[]; row: Record<string, string>;
  normalizedEntities?: { commodityId?: number; marketId?: number; date?: string; unit?: string };
}
export interface PdfPage { pageNumber: number; text: string; }
export interface PdfExtractionResult {
  title: string; author?: string; subject?: string; pageCount: number; pages: PdfPage[];
  tables: PdfTableEvidence[]; chunks: TextChunk[];
}

type PositionedItem = { text: string; x: number; y: number };
const require = createRequire(import.meta.url);
const standardFontDataUrl = join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + sep;

export class PdfExtractor {
  private chunker = new DocumentChunker();

  async extract(bytes: Uint8Array, fallbackTitle: string): Promise<PdfExtractionResult> {
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") throw new Error("PDF_PARSE_FAILED: invalid PDF signature");
    const loading = getDocument({ data: bytes.slice(), isEvalSupported: false, useWorkerFetch: false, standardFontDataUrl });
    try {
      const pdf = await loading.promise;
      const metadata = await pdf.getMetadata().catch(() => undefined);
      const info = (metadata?.info ?? {}) as Record<string, unknown>;
      const title = typeof info.Title === "string" && info.Title.trim() ? info.Title.trim() : fallbackTitle;
      const pages: PdfPage[] = [];
      const tables: PdfTableEvidence[] = [];
      const chunks: TextChunk[] = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const items: PositionedItem[] = (content.items as any[]).filter((item) => typeof item.str === "string" && item.str.trim())
          .map((item) => ({ text: item.str.trim(), x: Number(item.transform?.[4] ?? 0), y: Number(item.transform?.[5] ?? 0) }));
        const lines = this.lines(items);
        const text = lines.map((line) => line.map((item) => item.text).join(" ")).join("\n").trim();
        if (text) {
          pages.push({ pageNumber, text });
          chunks.push(...this.chunker.chunkText(`${title}\nPage ${pageNumber}\n\n${text}`, 2_400, 320, {
            contentKind: "pdf_prose", documentTitle: title, pageNumber,
          }));
        }
        tables.push(...this.tables(lines, pageNumber));
      }
      for (const table of tables) {
        const values = Object.entries(table.row).map(([header, value]) => `${header}: ${value}`);
        const text = [`Document: ${title}`, `Page: ${table.pageNumber}`, `Table: ${table.tableTitle ?? "Detected table"}`, ...values].join("\n");
        chunks.push({ chunkIndex: 0, content: text, tokenCountEstimate: Math.max(1, Math.ceil(text.length / 4)), metadata: {
          contentKind: "pdf_table_row", documentTitle: title, pageNumber: table.pageNumber,
          tableTitle: table.tableTitle, tableHeaders: table.headers, tableRow: table.row,
        } });
      }
      if (!pages.length) throw new Error("PDF_PARSE_FAILED: no extractable text; OCR fallback is not configured");
      return { title, author: typeof info.Author === "string" ? info.Author : undefined,
        subject: typeof info.Subject === "string" ? info.Subject : undefined, pageCount: pdf.numPages,
        pages, tables, chunks: chunks.map((chunk, index) => ({ ...chunk, chunkIndex: index, metadata: { ...chunk.metadata, chunkIndex: index } })) };
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("PDF_PARSE_FAILED")) throw error;
      throw new Error(`PDF_PARSE_FAILED: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await loading.destroy().catch(() => undefined);
    }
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
