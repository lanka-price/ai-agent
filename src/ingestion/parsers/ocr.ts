import { spawn } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import Tesseract from "tesseract.js";
import type { AgriLanguage } from "../types.js";

export interface OcrPage {
  page: number;
  text: string;
  confidence: number;
}

/** Below this mean word confidence a page is kept but flagged low quality. */
export const OCR_LOW_CONFIDENCE = 60;

const LANGS: Record<AgriLanguage, string> = { si: "sin+eng", ta: "tam+eng", en: "eng" };

export function runTool(command: string, args: string[], timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => { err += chunk.toString(); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else reject(new Error(`${command} ${signal ? `killed by ${signal}` : `exited ${code}`}: ${err.slice(0, 200)}`));
    });
  });
}

/**
 * Renders and reads one page at a time so memory stays flat on the 1 GB VM.
 * Language data is cached under .tessdata after the first download.
 */
export async function ocrPdfPages(pdfPath: string, pages: number[], language: AgriLanguage, workDir: string, dpi = 300): Promise<OcrPage[]> {
  if (!pages.length) return [];
  const worker = await Tesseract.createWorker(LANGS[language].split("+"), 1, { cachePath: join(process.cwd(), ".tessdata") });
  const results: OcrPage[] = [];
  try {
    for (const page of pages) {
      const prefix = join(workDir, `ocr-${page}`);
      await runTool("pdftoppm", ["-f", String(page), "-l", String(page), "-r", String(dpi), "-gray", "-png", "-singlefile", pdfPath, prefix]);
      const image = await readFile(`${prefix}.png`);
      const { data } = await worker.recognize(image);
      await rm(`${prefix}.png`, { force: true });
      const confidence = Number.isFinite(Number(data.confidence)) ? Number(data.confidence) : 0;
      results.push({ page, text: data.text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), confidence });
    }
  } finally {
    await worker.terminate().catch(() => undefined);
  }
  return results;
}
