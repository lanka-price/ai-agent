import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Tesseract from "tesseract.js";

export interface OcrTableRow {
  headers: string[];
  row: Record<string, string>;
}

export interface OcrPageResult {
  pageNumber: number;
  text: string;
  confidence: number;
  tableStatus: "NONE" | "OK" | "TABLE_EXTRACTION_UNCERTAIN";
  tables: OcrTableRow[];
}

const LANG: Record<string, string> = { en: "eng", si: "sin", ta: "tam" };
let pagesRead = 0;

export function ocrPagesRead(): number {
  return pagesRead;
}

export function resetOcrPagesRead(): void {
  pagesRead = 0;
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString(); });
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited ${code}: ${err.slice(0, 180)}`));
    });
  });
}

function cellsFromWords(words: Tesseract.Word[]): string[] {
  const ordered = [...words].sort((a, b) => a.bbox.x0 - b.bbox.x0);
  const cells: string[] = [];
  let current = "";
  let lastX1 = -1;
  for (const word of ordered) {
    const text = word.text.trim();
    if (!text) continue;
    if (lastX1 >= 0 && word.bbox.x0 - lastX1 > 40) {
      cells.push(current);
      current = text;
    } else current = current ? `${current} ${text}` : text;
    lastX1 = word.bbox.x1;
  }
  if (current) cells.push(current);
  return cells;
}

/** A table is emitted only when OCR word boxes line up. Otherwise the status says the structure is uncertain. */
export function tableFromWords(words: Tesseract.Word[], confidence: number): Pick<OcrPageResult, "tableStatus" | "tables"> {
  const usable = words.filter((word) => word.text.trim() && word.confidence >= 0);
  const lines: Tesseract.Word[][] = [];
  for (const word of [...usable].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0)) {
    const line = lines.find((candidate) => Math.abs(candidate[0].bbox.y0 - word.bbox.y0) <= 10);
    if (line) line.push(word);
    else lines.push([word]);
  }
  const grid = lines.map(cellsFromWords).filter((row) => row.length >= 2);
  if (grid.length < 2) return { tableStatus: "NONE", tables: [] };
  const width = grid[0].length;
  const aligned = grid.every((row) => row.length === width);
  if (!aligned || confidence < 75) return { tableStatus: "TABLE_EXTRACTION_UNCERTAIN", tables: [] };
  const headers = grid[0];
  return {
    tableStatus: "OK",
    tables: grid.slice(1).filter((row) => row.some((cell) => cell.trim())).map((row) => ({
      headers,
      row: Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])),
    })),
  };
}

/**
 * Renders only the requested pages and reads them with Tesseract.
 * Callers must pass pages whose text layer is already empty or too short.
 */
export async function ocrPdfPages(bytes: Uint8Array, pageNumbers: number[], language: "en" | "si" | "ta" = "en"): Promise<OcrPageResult[]> {
  const wanted = [...new Set(pageNumbers.filter((page) => page > 0))].slice(0, 3);
  if (!wanted.length) return [];
  const dir = await mkdtemp(join(tmpdir(), "lp-ocr-"));
  const lang = LANG[language] ?? "eng";
  let worker: Tesseract.Worker | undefined;
  try {
    const pdfPath = join(dir, "doc.pdf");
    await writeFile(pdfPath, bytes);
    worker = await Tesseract.createWorker(lang, 1, { cachePath: join(process.cwd(), ".tessdata") });
    const results: OcrPageResult[] = [];
    for (const pageNumber of wanted) {
      const prefix = join(dir, `p${pageNumber}`);
      await run("pdftoppm", ["-f", String(pageNumber), "-l", String(pageNumber), "-png", "-r", "160", "-singlefile", pdfPath, prefix]);
      const png = await readFile(`${prefix}.png`);
      const recognized = await worker.recognize(png);
      const text = recognized.data.text.replace(/[ \t]+\n/g, "\n").trim();
      const confidence = Number(recognized.data.confidence);
      const table = tableFromWords(recognized.data.words ?? [], Number.isFinite(confidence) ? confidence : 0);
      pagesRead += 1;
      results.push({
        pageNumber,
        text,
        confidence: Number.isFinite(confidence) ? confidence : 0,
        tableStatus: table.tableStatus,
        tables: table.tables,
      });
    }
    return results;
  } finally {
    await worker?.terminate().catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
