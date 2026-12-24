import { isFixtureReference } from "../../ingestion/fixture-guard.js";
import type { ToolExecutionRecord } from "./types.js";

export type ReportBlock =
  | { type: "text"; text: string }
  | { type: "metric"; label: string; value: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "evidence"; id: string; summary: string; source?: string; url?: string; page?: string | number }
  | { type: "image"; url: string; caption?: string; source?: string }
  | { type: "video"; url: string; title: string; thumbnail_url?: string; duration?: number }
  | { type: "warning"; text: string };

/**
 * Retrieved text that is not guidance for a farmer: pages of a government data or standards document, and
 * table cells rebuilt from a PDF as "Section / Row / Column" fragments.
 */
const DATA_FRAMEWORK = /INTEROPERABILITY FRAMEWORK|Crop Registry|Data Dictionary|Field Name\s+Data Type|data exchange standard|\bSection: Table \d+\b/i;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

/** Blocks the phone can render. Built from tool records, not from model-written markup. */
export function reportFromRecords(records: ToolExecutionRecord[], limitations: string[]): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  for (const record of records) {
    const data = asRecord(record.envelope.data);
    if (!data) continue;
    if (record.name === "research_price_drivers" && typeof data.sourceDocumentUrl === "string" &&
      /^https:\/\//i.test(data.sourceDocumentUrl)) {
      blocks.push({ type: "evidence", id: record.id, summary: "Official bulletin checked", source: "HARTI", url: data.sourceDocumentUrl });
    }
    if (record.envelope.status !== "OK") continue;
    if (typeof data.modalPrice === "number") {
      const unit = typeof data.unit === "string" ? data.unit.replace(/^rs\.?\s*\/?/i, "") || "kg" : "kg";
      const money = `Rs. ${data.modalPrice}/${unit}`;
      blocks.push({ type: "metric", label: record.name === "get_price_movement" ? "Recorded quote" : "Current", value: money });
      if (typeof data.sameMonthMedian === "number") {
        blocks.push({ type: "metric", label: "Historical median", value: `Rs. ${data.sameMonthMedian}/${unit}` });
      }
      if (typeof data.historicalPercentile === "number") {
        blocks.push({ type: "metric", label: "Percentile", value: `${data.historicalPercentile}th` });
      }
      if (typeof data.recentMean === "number" && typeof data.earlierMean === "number") {
        blocks.push({ type: "metric", label: "This period", value: `Rs. ${Math.round(data.recentMean * 100) / 100}/${unit}` });
        const earlierLabel = data.comparison === "year" ? "Same period last year" : data.comparison === "month" ? "Previous month" : "Previous period";
        blocks.push({ type: "metric", label: earlierLabel, value: `Rs. ${Math.round(data.earlierMean * 100) / 100}/${unit}` });
      }
    }
    const evidenceBlocks = Array.isArray(data.blocks) ? data.blocks : [];
    for (const item of evidenceBlocks.slice(0, 3)) {
      const block = asRecord(item);
      if (!block) continue;
      const table = asRecord(block.table);
      if (table && Array.isArray(table.headers) && Array.isArray(table.rows)) {
        blocks.push({
          type: "table",
          headers: table.headers.map(String),
          rows: (table.rows as unknown[]).slice(0, 6).map((row) => Array.isArray(row) ? row.map(String) : []),
        });
      } else if (typeof block.text === "string" && block.text.trim() && block.relevanceType !== "background" && block.relevanceType !== "irrelevant" && !isFixtureReference({ url: typeof block.url === "string" ? block.url : undefined, title: typeof block.title === "string" ? block.title : undefined, text: block.text }) && !/^Column \d+\b/.test(block.text) && !DATA_FRAMEWORK.test(block.text)) {
        const summary = block.text.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim().slice(0, 140);
        blocks.push({
          type: "evidence",
          id: String(block.id ?? record.id),
          summary,
          source: typeof block.source === "string" ? block.source : typeof block.title === "string" ? block.title : record.name,
          url: typeof block.url === "string" ? block.url : undefined,
        });
        const pictures = Array.isArray(block.image_urls) ? block.image_urls : [];
        for (const url of pictures) {
          if (typeof url === "string" && /^https:\/\//i.test(url)) {
            blocks.push({ type: "image", url, source: typeof block.source === "string" ? block.source : undefined });
          }
        }
      }
    }
    const pages = Array.isArray(data.pages) ? data.pages : [];
    for (const item of pages.slice(0, 2)) {
      const page = asRecord(item);
      if (!page || typeof page.text !== "string") continue;
      if (isFixtureReference({ title: typeof data.title === "string" ? data.title : undefined, text: page.text }) || DATA_FRAMEWORK.test(page.text)) continue;
      blocks.push({
        type: "evidence",
        id: `p${String(page.pageNumber ?? "")}`,
        summary: page.text.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim().slice(0, 140),
        source: typeof data.title === "string" ? data.title : record.name,
        url: typeof data.url === "string" ? data.url : undefined,
        page: typeof page.pageNumber === "number" || typeof page.pageNumber === "string" ? page.pageNumber : undefined,
      });
    }
    const images = Array.isArray(data.images) ? data.images : [];
    for (const item of images.slice(0, 3)) {
      const image = asRecord(item);
      if (!image || typeof image.url !== "string") continue;
      blocks.push({ type: "image", url: image.url, caption: typeof image.caption === "string" ? image.caption : undefined, source: typeof image.source === "string" ? image.source : undefined });
    }
  }
  for (const line of limitations) blocks.push({ type: "warning", text: line });
  const seen = new Set<string>();
  const unique = blocks.filter((block) => {
    const key = block.type === "image" ? block.url : "text" in block ? block.text : "summary" in block ? block.summary : "value" in block ? block.value : block.type;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const evidence = unique.filter((block) => block.type === "evidence").slice(0, 3);
  let pictures = 0;
  const rest = unique.filter((block) => block.type !== "evidence" && (block.type !== "image" || ++pictures <= 3));
  return [...rest.filter((block) => block.type === "metric"), ...evidence, ...rest.filter((block) => block.type === "warning" || block.type === "image" || block.type === "table")].slice(0, 8);
}
