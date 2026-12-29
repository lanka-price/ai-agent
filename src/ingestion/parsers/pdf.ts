import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PdfExtractor } from "../pdf/extractor.js";
import type { AgriLanguage, ImageCandidate, ParsedAgriDocument, Section } from "../types.js";
import { fmToUnicode, isFmFont, isOtherLegacyFont } from "./fm-sinhala.js";
import { OCR_LOW_CONFIDENCE, ocrPdfPages, runTool } from "./ocr.js";
import { MIN_IMAGE_BYTES, usableImage } from "../images.js";
import { CERTIFICATE_TEXT, pestTopics } from "../pest-topics.js";

export interface PdfParseOptions {
  title?: string;
  language?: AgriLanguage;
  ocr?: boolean;
  images?: boolean;
  maxPages?: number;
  maxOcrPages?: number;
  maxImages?: number;
  workDir: string;
}

export interface Run { text: string; top: number; left: number; width: number; height: number; size: number; bold: boolean }
interface Line { text: string; top: number; height: number; size: number; bold: boolean; page: number }
interface PageText { page: number; height: number; lines: Line[]; legacyFont: boolean; runs: Run[] }
export interface Box { top: number; left: number; width: number; height: number }

const SINHALA = /[\u0D80-\u0DFF]/u;
const SINHALA_ALL = /[\u0D80-\u0DFF]/gu;
const TAMIL_ALL = /[\u0B80-\u0BFF]/gu;
const LATIN_ALL = /[A-Za-z]/g;
const PAGE_BATCH = 15;

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

export function detectLanguage(text: string): AgriLanguage {
  const si = text.match(SINHALA_ALL)?.length ?? 0;
  const ta = text.match(TAMIL_ALL)?.length ?? 0;
  const en = text.match(LATIN_ALL)?.length ?? 0;
  if (si >= ta && si >= en * 0.3 && si > 0) return "si";
  if (ta > si && ta >= en * 0.3) return "ta";
  return "en";
}

/**
 * Text layers made by shaping-unaware tools put Sinhala vowel signs before their consonant or repeat them.
 * Returns the share of dependent signs that cannot be attached to a letter.
 */
export function sinhalaGarbleScore(text: string): number {
  const letters = text.match(SINHALA_ALL)?.length ?? 0;
  if (letters < 40) return 0;
  const orphan = text.match(/(?:^|[^\u0D80-\u0DFF\u200D])[\u0DCA\u0DCF-\u0DDF]/gmu)?.length ?? 0;
  const doubled = text.match(/([\u0DCF-\u0DDF])\1/gu)?.length ?? 0;
  const clash = text.match(/[\u0DD0-\u0DDF][\u0DCF-\u0DDF]/gu)?.length ?? 0;
  return (orphan + doubled + clash) / letters;
}

/** Share of words that look like legacy-font ASCII (symbols inside words, capitals mid-word), e.g. "iy;sllrKh". */
export function legacyAsciiScore(text: string): number {
  const words = text.split(/\s+/).filter((word) => /[A-Za-z]/.test(word) && word.length >= 3);
  if (words.length < 8) return 0;
  const odd = words.filter((word) => /[a-z][;|^&\[\]{}`~<>%$#@!*+=:][a-z]/i.test(word) || /[a-z][A-Z][a-z]/.test(word)).length;
  return odd / words.length;
}

function runsFromXml(xml: string): PageText[] {
  const fonts = new Map<string, { size: number; family: string }>();
  const pages: PageText[] = [];
  const pageRe = /<page number="(\d+)"[^>]*height="(\d+)"[^>]*>([\s\S]*?)<\/page>/g;
  for (const pageMatch of xml.matchAll(pageRe)) {
    const page = Number(pageMatch[1]);
    const height = Number(pageMatch[2]);
    const body = pageMatch[3];
    for (const spec of body.matchAll(/<fontspec id="(\d+)" size="(-?[\d.]+)" family="([^"]*)"/g)) {
      fonts.set(spec[1], { size: Math.abs(Number(spec[2])), family: spec[3] });
    }
    let legacyFont = false;
    const runs: Run[] = [];
    for (const text of body.matchAll(/<text top="(-?\d+)" left="(-?\d+)" width="(\d+)" height="(\d+)" font="(\d+)">([\s\S]*?)<\/text>/g)) {
      const font = fonts.get(text[5]) ?? { size: 0, family: "" };
      const inner = text[6];
      const bold = /<b>/.test(inner) || /bold|black|heavy/i.test(font.family);
      // Symbol and Wingdings glyphs land in the private-use area; they are list bullets in these PDFs.
      let value = decodeEntities(inner.replace(/<[^>]+>/g, "")).replace(/[\uF000-\uF0FF]/g, "•");
      if (isFmFont(font.family) && !SINHALA.test(value)) value = fmToUnicode(value);
      else if (isOtherLegacyFont(font.family) && /[A-Za-z]/.test(value)) legacyFont = true;
      runs.push({ text: value, top: Number(text[1]), left: Number(text[2]), width: Number(text[3]), height: Number(text[4]), size: font.size, bold });
    }
    pages.push({ page, height, lines: linesFromRuns(runs, page), legacyFont, runs });
  }
  return pages;
}

/** Runs from different fonts sit on different tops, so lines are grouped by vertical centre. */
function linesFromRuns(runs: Run[], page: number): Line[] {
  const groups: Run[][] = [];
  for (const run of [...runs].sort((a, b) => (a.top + a.height / 2) - (b.top + b.height / 2) || a.left - b.left)) {
    const centre = run.top + run.height / 2;
    const group = groups.find((candidate) => {
      const first = candidate[0];
      return Math.abs(first.top + first.height / 2 - centre) <= Math.max(2, Math.min(first.height, run.height) * 0.45);
    });
    if (group) group.push(run);
    else groups.push([run]);
  }
  return groups.map((raw) => {
    raw.sort((a, b) => a.left - b.left);
    // Shadowed titles are drawn twice at almost the same spot.
    const group = raw.filter((run, index) => !raw.slice(0, index).some((other) => other.text === run.text && Math.abs(other.left - run.left) < Math.max(4, run.width * 0.1)));
    let text = "";
    let right = -Infinity;
    for (const run of group) {
      if (text && run.left - right > 1.5 && !/\s$/.test(text) && !/^\s/.test(run.text)) text += " ";
      text += run.text;
      right = run.left + run.width;
    }
    const visible = group.filter((run) => run.text.trim());
    const weight = visible.reduce((sum, run) => sum + run.text.trim().length, 0) || 1;
    return {
      // FM fonts key a list bullet as the full-stop glyph.
      text: text.replace(/\s+/g, " ").trim().replace(/^\.\s+(?=\S)/u, "• "),
      top: Math.min(...group.map((run) => run.top)),
      height: Math.max(...group.map((run) => run.height)),
      size: visible.reduce((sum, run) => sum + run.size * run.text.trim().length, 0) / weight,
      bold: visible.length > 0 && visible.every((run) => run.bold),
      page,
    };
  }).filter((line) => line.text).sort((a, b) => a.top - b.top);
}

/** Running headers, footers and page numbers repeat in the top or bottom band of most pages. */
function dropRunningLines(pages: PageText[]): void {
  const key = (text: string) => text.toLowerCase().replace(/[\d\s|.,:-]+/g, "");
  const counts = new Map<string, number>();
  const inBand = (line: Line, page: PageText) => line.top < page.height * 0.07 || line.top + line.height > page.height * 0.93;
  for (const page of pages) {
    for (const k of new Set(page.lines.filter((line) => inBand(line, page)).map((line) => key(line.text)))) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.3));
  for (const page of pages) {
    page.lines = page.lines.filter((line) => {
      if (!inBand(line, page)) return true;
      if (/^[\divxlcIVXLC\s|.-]{1,8}$/.test(line.text)) return false;
      return (counts.get(key(line.text)) ?? 0) < threshold;
    });
  }
}

function bodySize(pages: PageText[]): number {
  const weights = new Map<number, number>();
  for (const line of pages.flatMap((page) => page.lines)) {
    const size = Math.round(line.size);
    weights.set(size, (weights.get(size) ?? 0) + line.text.length);
  }
  let best = 10;
  let bestWeight = -1;
  for (const [size, weight] of weights) if (weight > bestWeight) { best = size; bestWeight = weight; }
  return best;
}

function isHeading(line: Line, body: number): boolean {
  const text = line.text;
  if (text.length > 120 || text.length < 3 || !/[\p{L}]/u.test(text)) return false;
  if (/[.,;:]$/.test(text) && text.length > 60) return false;
  if (line.size >= body * 1.18) return true;
  return line.bold && line.size >= body * 0.95 && text.length <= 90;
}

function sectionsFromPages(pages: PageText[]): Section[] {
  const body = bodySize(pages);
  const sections: Section[] = [];
  let heading: string | undefined;
  for (const page of pages) {
    let text = "";
    let previous: Line | undefined;
    const push = () => {
      if (text.trim()) sections.push({ heading, text: text.trim(), page: page.page });
      text = "";
    };
    for (const line of page.lines) {
      if (isHeading(line, body)) {
        if (previous && isHeading(previous, body) && heading && !text.trim()) {
          heading = `${heading} ${line.text}`.slice(0, 200);
        } else {
          push();
          heading = line.text.slice(0, 200);
        }
        previous = line;
        continue;
      }
      const gap = previous ? line.top - (previous.top + previous.height) : 0;
      const newParagraph = !previous || gap > Math.max(previous.height, line.height) * 0.8 || /^[•●▪◦\-–*]|^\(?\d{1,2}[.)]\s|^[a-z][.)]\s/u.test(line.text);
      text += newParagraph ? `\n${line.text}` : ` ${line.text}`;
      previous = line;
    }
    push();
  }
  return sections;
}

/** A page about pests or diseases. Its photos help a farmer recognise the problem, so they are kept first. */
const PEST_PAGE = /පළිබෝධ|රෝග|කෘමි|කුඩිත්ත|ගුල්ල|දිලීර|වෛරස|පණු|මැක්ක|pest|disease|insect|aphid|weevil|borer|fung|virus|blight|wilt|\brot\b|mite|பூச்சி|நோய்|பீடை/iu;
const CAPTION_START = /^\W*(?:රූපය|රූප\s*සටහන|රූ\s*\.|fig(?:ure)?\.?|plate|photo|படம்|சித்திரம்)\s*[\d(]/iu;

/** Runs grouped into lines and read top to bottom, left to right. */
function textBlock(runs: Run[], maxLines: number, fromBottom = false): string {
  const lines: Run[][] = [];
  for (const run of [...runs].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const line = lines.find((candidate) => Math.abs(candidate[0].top - run.top) <= Math.max(4, run.height * 0.4));
    if (line) line.push(run);
    else lines.push([run]);
  }
  const ordered = fromBottom ? [...lines].reverse() : lines;
  const looks = (line: Run[]) => ({ bold: line.every((run) => run.bold), size: Math.max(...line.map((run) => run.size)) });
  const block: Run[][] = [];
  for (const line of ordered) {
    const previous = block.at(-1);
    if (previous) {
      const [a, b] = [looks(previous), looks(line)];
      // A caption ends at a gap, at a heading in another weight or size, or where the next caption starts.
      if (Math.abs(line[0].top - previous[0].top) > Math.max(line[0].height, previous[0].height) * 1.9) break;
      if (a.bold !== b.bold || (a.size && b.size && Math.abs(a.size - b.size) > Math.max(a.size, b.size) * 0.15)) break;
      if (!fromBottom && CAPTION_START.test(line.map((run) => run.text).join(" "))) break;
    }
    block.push(line);
    if (block.length >= maxLines) break;
  }
  if (fromBottom) block.reverse();
  return block.map((line) => line.sort((a, b) => a.left - b.left).map((run) => run.text.trim()).join(" ")).join(" ").replace(/\s+/g, " ").trim();
}

/**
 * The caption of a figure: numbered text just below or above it, else the nearest lines below or above,
 * else the text printed beside it.
 */
export function figureCaption(box: Box, runs: Run[]): string | undefined {
  const right = box.left + box.width;
  const bottom = box.top + box.height;
  const across = (run: Run) => {
    const centre = run.left + run.width / 2;
    return Boolean(run.text.trim()) && centre > box.left - 20 && centre < right + 20;
  };
  const below = textBlock(runs.filter((run) => across(run) && run.top >= bottom - 4 && run.top <= bottom + 70), 3);
  const above = textBlock(runs.filter((run) => across(run) && run.top + run.height <= box.top + 4 && run.top + run.height >= box.top - 60), 3, true);
  if (CAPTION_START.test(below)) return below;
  if (CAPTION_START.test(above)) return above;
  const near = below || above;
  if (near) return near.slice(0, 200);
  const beside = runs.filter((run) => run.text.trim() && run.top < bottom && run.top + run.height > box.top
    && (Math.abs(box.left - (run.left + run.width)) < 60 || Math.abs(run.left - right) < 60));
  return textBlock(beside, 4).slice(0, 300) || undefined;
}

/** Where each figure is drawn, from pdftohtml, keyed by page in drawing order. */
async function figureBoxes(pdfPath: string, workDir: string, first: number, last: number): Promise<Map<number, Box[]>> {
  await runTool("pdftohtml", ["-xml", "-q", "-f", String(first), "-l", String(last), pdfPath, join(workDir, "fig")], 300_000);
  const xml = await readFile(join(workDir, "fig.xml"), "utf8");
  const boxes = new Map<number, Box[]>();
  for (const page of xml.matchAll(/<page number="(\d+)"[^>]*>([\s\S]*?)<\/page>/g)) {
    boxes.set(Number(page[1]), [...page[2].matchAll(/<image top="(-?\d+)" left="(-?\d+)" width="(\d+)" height="(\d+)"/g)]
      .map((image) => ({ top: Number(image[1]), left: Number(image[2]), width: Number(image[3]), height: Number(image[4]) })));
  }
  return boxes;
}

/**
 * Every usable figure with its caption, then at most maxImages of them: figures captioned with a pest or
 * disease first, then figures on pest pages, then the rest. Cover-page and certificate figures are dropped.
 * The result keeps page order so image numbering follows the document.
 */
async function extractImages(pdfPath: string, workDir: string, sourceUrl: string, maxImages: number, pages: PageText[]): Promise<ImageCandidate[]> {
  const listing = await runTool("pdfimages", ["-list", pdfPath]);
  const rows = listing.split("\n").slice(2).map((line) => line.trim().split(/\s+/)).filter((cols) => cols.length >= 12);
  const pagesPerObject = new Map<string, Set<number>>();
  for (const cols of rows) {
    const id = `${cols[10]}-${cols[11]}`;
    if (!pagesPerObject.has(id)) pagesPerObject.set(id, new Set());
    pagesPerObject.get(id)!.add(Number(cols[0]));
  }
  const keep = new Map<number, number>();
  for (const cols of rows) {
    const [page, num, type, width, height] = [Number(cols[0]), Number(cols[1]), cols[2], Number(cols[3]), Number(cols[4])];
    const repeated = (pagesPerObject.get(`${cols[10]}-${cols[11]}`)?.size ?? 0) >= 3;
    if (type === "image" && page > 1 && width >= 150 && height >= 120 && !repeated) keep.set(num, page);
  }
  if (!keep.size) return [];

  // pdfimages and pdftohtml both list a page's figures in drawing order; the aspect ratio confirms each pair.
  const captions = new Map<number, string>();
  try {
    const keptPages = [...keep.values()];
    const boxes = await figureBoxes(pdfPath, workDir, Math.min(...keptPages), Math.max(...keptPages));
    const runsByPage = new Map(pages.map((page) => [page.page, page.runs]));
    const cursor = new Map<number, number>();
    for (const cols of rows) {
      const [page, num, type, width, height] = [Number(cols[0]), Number(cols[1]), cols[2], Number(cols[3]), Number(cols[4])];
      if (type !== "image" || !boxes.has(page)) continue;
      const onPage = boxes.get(page)!;
      const start = cursor.get(page) ?? 0;
      const ratio = width / Math.max(height, 1);
      const offset = onPage.slice(start, start + 3).findIndex((box) => Math.abs(box.width / Math.max(box.height, 1) / ratio - 1) < 0.12);
      if (offset < 0) continue;
      cursor.set(page, start + offset + 1);
      if (!keep.has(num)) continue;
      const caption = figureCaption(onPage[start + offset], runsByPage.get(page) ?? []);
      if (caption) captions.set(num, caption);
    }
  } catch {
    // Without positions every figure is uncaptioned and is linked only to chunks about no particular pest.
  }
  await runTool("pdfimages", ["-png", pdfPath, join(workDir, "img")], 300_000);
  const files = (await readdir(workDir)).filter((name) => /^img-\d+\.png$/.test(name)).sort();
  const images: ImageCandidate[] = [];
  const seen = new Set<string>();
  const certificatePages = new Set(pages.filter((page) => CERTIFICATE_TEXT.test(page.lines.map((line) => line.text).join(" "))).map((page) => page.page));
  for (const name of files) {
    const num = Number(name.match(/^img-(\d+)\.png$/)![1]);
    const page = keep.get(num);
    if (page === undefined) continue;
    const caption = captions.get(num);
    if (caption ? CERTIFICATE_TEXT.test(caption) : certificatePages.has(page)) continue;
    const path = join(workDir, name);
    if ((await stat(path)).size < MIN_IMAGE_BYTES) continue;
    const bytes = await readFile(path);
    if (!usableImage(bytes, sourceUrl)) continue;
    const fingerprint = `${bytes.byteLength}:${bytes.subarray(0, 64).toString("hex")}:${bytes.subarray(-64).toString("hex")}`;
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    images.push({ sourceUrl: `${sourceUrl}#page=${page}`, bytes, page, ...(caption ? { caption } : {}) });
  }
  if (images.length <= maxImages) return images;
  const pestPages = new Set(pages.filter((page) => PEST_PAGE.test(page.lines.map((line) => line.text).join(" "))).map((page) => page.page));
  const chosen = new Set([
    ...images.filter((image) => pestTopics(image.caption).length),
    ...images.filter((image) => pestPages.has(image.page!)),
    ...images,
  ].slice(0, maxImages));
  return images.filter((image) => chosen.has(image));
}

async function pdfInfo(pdfPath: string): Promise<{ pages: number; title?: string; created?: string }> {
  const info = await runTool("pdfinfo", [pdfPath]);
  const field = (name: string) => info.match(new RegExp(`^${name}:\\s*(.+)$`, "m"))?.[1]?.trim();
  const created = field("CreationDate");
  const parsed = created ? new Date(created) : undefined;
  return {
    pages: Number(field("Pages") ?? 0),
    title: field("Title"),
    created: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : undefined,
  };
}

function usefulTitle(title: string | undefined): string | undefined {
  if (!title || title.length < 4 || /^(untitled|microsoft word|document\d*|\S+\.(?:docx?|indd|pdf))/i.test(title)) return undefined;
  return title;
}

/** pdfjs text without fonts or images, for hosts that lack poppler-utils. */
async function parseWithPdfjs(bytes: Uint8Array, url: string, options: PdfParseOptions): Promise<ParsedAgriDocument> {
  const result = await new PdfExtractor().extract(bytes, options.title ?? url, { textOnly: true, maxPages: options.maxPages, language: options.language });
  const sections = result.pages.filter((page) => page.text.trim()).map((page) => ({ text: page.text, page: page.pageNumber }));
  const all = sections.map((section) => section.text).join("\n");
  const garbled = sinhalaGarbleScore(all) > 0.05 || legacyAsciiScore(all) > 0.2;
  return {
    url,
    title: options.title ?? result.title,
    language: options.language ?? detectLanguage(all),
    sections: garbled ? [] : sections,
    images: [],
    quality: garbled ? "garbled_text_layer" : "ok",
    warnings: ["PDF_PARSED_WITHOUT_POPPLER", ...(garbled ? ["PDF_TEXT_LAYER_UNREADABLE"] : [])],
  };
}

export async function parsePdf(bytes: Uint8Array, url: string, options: PdfParseOptions): Promise<ParsedAgriDocument> {
  const pdfPath = join(options.workDir, "doc.pdf");
  await writeFile(pdfPath, bytes);
  let info: Awaited<ReturnType<typeof pdfInfo>>;
  try {
    info = await pdfInfo(pdfPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseWithPdfjs(bytes, url, options);
    throw error;
  }
  const lastPage = Math.min(info.pages, options.maxPages ?? 400);
  const pages: PageText[] = [];
  const warnings: string[] = [];
  try {
    for (let first = 1; first <= lastPage; first += PAGE_BATCH) {
      const last = Math.min(lastPage, first + PAGE_BATCH - 1);
      const xml = await runTool("pdftohtml", ["-xml", "-i", "-stdout", "-q", "-f", String(first), "-l", String(last), pdfPath]);
      pages.push(...runsFromXml(xml));
    }
  } catch (error) {
    // Copy-restricted scans, including the NSF IPM paper, refuse pdftohtml. OCR can still read the page images.
    warnings.push(`PDFTOHTML_FAILED: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
    pages.length = 0;
    for (let page = 1; page <= lastPage; page += 1) pages.push({ page, height: 1000, lines: [], runs: [], legacyFont: false });
  }
  dropRunningLines(pages);

  const pageQuality: NonNullable<ParsedAgriDocument["pageQuality"]> = {};
  const allText = pages.flatMap((page) => page.lines.map((line) => line.text)).join("\n");
  const language = options.language ?? detectLanguage(allText);
  const unreadable: number[] = [];
  const textless: number[] = [];
  for (const page of pages) {
    const text = page.lines.map((line) => line.text).join("\n");
    const letters = text.replace(/[\s\d\p{P}]/gu, "").length;
    if (page.legacyFont || sinhalaGarbleScore(text) > 0.05 || legacyAsciiScore(text) > 0.2) {
      unreadable.push(page.page);
      page.lines = [];
      page.runs = [];
      pageQuality[page.page] = { quality: "garbled_text_layer" };
    } else {
      if (letters < 40) textless.push(page.page);
      pageQuality[page.page] = { quality: "ok" };
    }
  }
  // Photo pages in a typeset guide are expected; only a mostly textless document is treated as a scan.
  const scanned = textless.length >= pages.length * 0.5;
  const ocrPages = [...unreadable, ...(scanned ? textless : [])].sort((a, b) => a - b);

  let ocrConfidence: number | undefined;
  if (options.ocr && ocrPages.length) {
    const toRead = ocrPages.slice(0, options.maxOcrPages ?? 60);
    if (ocrPages.length > toRead.length) warnings.push(`OCR_PAGE_BUDGET_REACHED: ${ocrPages.length - toRead.length} pages skipped`);
    const results = await ocrPdfPages(pdfPath, toRead, language, options.workDir);
    const confidences: number[] = [];
    for (const result of results) {
      const page = pages.find((item) => item.page === result.page);
      if (!page || result.text.replace(/\s/g, "").length < 30) continue;
      confidences.push(result.confidence);
      page.lines = result.text.split(/\n{2,}/).map((paragraph, index) => ({
        text: paragraph.replace(/\s*\n\s*/g, " ").trim(), top: index * 40, height: 12, size: 0, bold: false, page: result.page,
      })).filter((line) => line.text);
      pageQuality[result.page] = {
        quality: result.confidence < OCR_LOW_CONFIDENCE ? "low_ocr_confidence" : "ok",
        ocrConfidence: Math.round(result.confidence),
      };
    }
    if (confidences.length) ocrConfidence = Math.round(confidences.reduce((a, b) => a + b, 0) / confidences.length);
  } else if (ocrPages.length) {
    warnings.push(`OCR_SKIPPED: ${ocrPages.length} pages without a usable text layer`);
  }

  const sections = sectionsFromPages(pages);
  let images: ImageCandidate[] = [];
  if (options.images !== false) {
    try {
      images = await extractImages(pdfPath, options.workDir, url, options.maxImages ?? 40, pages);
    } catch (error) {
      warnings.push(`PDF_IMAGES_FAILED: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
    }
  }
  const qualities = Object.values(pageQuality).map((value) => value.quality);
  const share = (quality: string) => (qualities.length ? qualities.filter((value) => value === quality).length / qualities.length : 0);
  return {
    url,
    title: options.title ?? usefulTitle(info.title) ?? decodeURIComponent(url.split("/").pop() ?? url).replace(/\.pdf$/i, ""),
    language,
    publishedDate: info.created,
    sections,
    images,
    quality: share("garbled_text_layer") > 0.5 ? "garbled_text_layer" : share("low_ocr_confidence") > 0.3 ? "low_ocr_confidence" : "ok",
    pageQuality,
    warnings,
    extra: ocrConfidence === undefined ? {} : { ocr_confidence: ocrConfidence },
  };
}
