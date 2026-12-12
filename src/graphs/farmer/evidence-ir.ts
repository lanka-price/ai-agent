import { createHash } from "node:crypto";
import { HtmlCleaner } from "../../search/html/cleaner.js";

export type EvidenceBlockType = "heading" | "paragraph" | "list" | "table" | "image";

export interface EvidenceBlock {
  id: string;
  sourceId: string;
  type: EvidenceBlockType;
  text?: string;
  headingPath?: string[];
  table?: { headers: string[]; rows: string[][] };
  image?: { url: string; alt?: string; caption?: string };
  pageNumber?: number;
  relevance?: number;
  contentHash: string;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function tokens(value: string): string[] {
  return value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((term) => term.length > 2);
}

/** Lexical score. Heading matches count more. This is not an embedding reranker. */
export function lexicalScore(query: string, block: EvidenceBlock): number {
  const queryTerms = tokens(query);
  if (queryTerms.length === 0) return 0;
  const body = tokens(`${block.headingPath?.join(" ") ?? ""} ${block.text ?? ""} ${(block.table?.headers ?? []).join(" ")}`);
  const freq = new Map<string, number>();
  for (const term of body) freq.set(term, (freq.get(term) ?? 0) + 1);
  let score = 0;
  for (const term of queryTerms) {
    const count = freq.get(term) ?? 0;
    if (!count) continue;
    score += (count / (count + 1.2)) * 2;
    if (block.headingPath?.some((heading) => heading.toLowerCase().includes(term))) score += 1.5;
  }
  return Math.round(score * 100) / 100;
}

/**
 * HTML stays on the server. The model receives only the selected blocks.
 * Nav, scripts, and footer are dropped before ranking.
 */
export function htmlToBlocks(html: string, sourceId: string): EvidenceBlock[] {
  const $ = new HtmlCleaner().clean(html);
  const blocks: EvidenceBlock[] = [];
  const headingPath: string[] = [];

  $("h1, h2, h3, p, li, table").each((_, element) => {
    const tag = element.tagName?.toLowerCase() ?? "";
    if (tag === "h1" || tag === "h2" || tag === "h3") {
      const text = cleanText($(element).text());
      if (!text) return;
      const level = Number(tag[1]);
      headingPath.splice(level - 1);
      headingPath[level - 1] = text;
      const content = text;
      blocks.push({
        id: `b_${hash(sourceId + content)}`,
        sourceId,
        type: "heading",
        text,
        headingPath: headingPath.filter(Boolean),
        contentHash: hash(content),
      });
      return;
    }
    if (tag === "table") {
      const headers = $(element).find("th").map((__, cell) => cleanText($(cell).text())).get().filter(Boolean);
      const rows: string[][] = [];
      $(element).find("tr").each((__, row) => {
        const cells = $(row).find("td").map((___, cell) => cleanText($(cell).text())).get();
        if (cells.some(Boolean)) rows.push(cells);
      });
      if (rows.length === 0 && headers.length === 0) return;
      const content = JSON.stringify({ headers, rows });
      blocks.push({
        id: `b_${hash(sourceId + content)}`,
        sourceId,
        type: "table",
        headingPath: headingPath.filter(Boolean),
        table: { headers, rows: rows.slice(0, 8) },
        text: [headers.join(" | "), ...rows.slice(0, 4).map((row) => row.join(" | "))].join("\n"),
        contentHash: hash(content),
      });
      return;
    }
    const text = cleanText($(element).text());
    if (text.length < 40) return;
    blocks.push({
      id: `b_${hash(sourceId + text)}`,
      sourceId,
      type: tag === "li" ? "list" : "paragraph",
      text: text.slice(0, 700),
      headingPath: headingPath.filter(Boolean),
      contentHash: hash(text),
    });
  });

  const seen = new Set<string>();
  return blocks.filter((block) => {
    if (seen.has(block.contentHash)) return false;
    seen.add(block.contentHash);
    return true;
  });
}

export function selectBlocks(blocks: EvidenceBlock[], query: string, limit: number): EvidenceBlock[] {
  return blocks
    .map((block) => ({ ...block, relevance: lexicalScore(query, block) }))
    .filter((block) => (block.relevance ?? 0) > 0 || block.type === "table")
    .sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0))
    .slice(0, limit);
}

export function blocksToMarkdown(blocks: EvidenceBlock[]): string {
  return blocks.map((block) => {
    if (block.type === "heading") return `## ${block.text ?? ""}`;
    if (block.type === "table" && block.table) {
      const header = block.table.headers.join(" | ");
      const rows = block.table.rows.map((row) => row.join(" | ")).join("\n");
      return [header, rows].filter(Boolean).join("\n");
    }
    return block.text ?? "";
  }).join("\n\n");
}

export function estimateTokens(value: string): number {
  return Math.ceil(value.length / 4);
}

/** Images on a fetched page. Icons, pixels, and data URLs are dropped. */
export function imagesFromHtml(html: string, pageUrl: string): Array<{ url: string; caption?: string; source: string }> {
  const found: Array<{ url: string; caption?: string; source: string }> = [];
  const tags = html.match(/<img\b[^>]*>/gi) ?? [];
  for (const tag of tags.slice(0, 40)) {
    const src = tag.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    const alt = tag.match(/\balt=["']([^"']*)["']/i)?.[1]?.replace(/\s+/g, " ").trim();
    if (!src || src.startsWith("data:") || /logo|icon|sprite|pixel|spacer|banner/i.test(src)) continue;
    let url: string;
    try { url = new URL(src, pageUrl).toString(); } catch { continue; }
    if (!/^https?:\/\//i.test(url)) continue;
    found.push({ url, caption: alt || undefined, source: pageUrl });
    if (found.length >= 6) break;
  }
  return found;
}

/** Measured comparison of representations. Callers record the numbers; this does not claim a winner. */
export function compareRepresentations(html: string, query: string, limit = 4): {
  rawTokens: number;
  cleanTextTokens: number;
  markdownTokens: number;
  selectedTokens: number;
  selected: EvidenceBlock[];
} {
  const blocks = htmlToBlocks(html, "bench");
  const selected = selectBlocks(blocks, query, limit);
  const $ = new HtmlCleaner().clean(html);
  const plain = cleanText($("body").text() || $.root().text());
  return {
    rawTokens: estimateTokens(html),
    cleanTextTokens: estimateTokens(plain),
    markdownTokens: estimateTokens(blocksToMarkdown(blocks)),
    selectedTokens: estimateTokens(JSON.stringify(selected.map(({ text, type, headingPath, table, relevance }) => ({ text, type, headingPath, table, relevance })))),
    selected,
  };
}
