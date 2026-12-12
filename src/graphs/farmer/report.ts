import { isFixtureReference } from "../../ingestion/fixture-guard.js";
import type { ToolExecutionRecord } from "./types.js";

export type ReportBlock =
  | { type: "text"; text: string }
  | { type: "metric"; label: string; value: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "evidence"; id: string; summary: string; source?: string }
  | { type: "image"; url: string; caption?: string; source?: string }
  | { type: "warning"; text: string };

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

/** Blocks the phone can render. Built from tool records, not from model-written markup. */
export function reportFromRecords(records: ToolExecutionRecord[], limitations: string[]): ReportBlock[] {
  const blocks: ReportBlock[] = [];
  for (const record of records) {
    if (record.envelope.status !== "OK") continue;
    const data = asRecord(record.envelope.data);
    if (!data) continue;
    if (typeof data.name === "string" && typeof data.province === "string") {
      blocks.push({ type: "text", text: `${data.name} is in ${String(data.district ?? "")} District, ${data.province} Province.` });
    }
    if (typeof data.modalPrice === "number") {
      const unit = typeof data.unit === "string" ? data.unit.replace(/^rs\.?\s*\/?/i, "") || "kg" : "kg";
      blocks.push({ type: "metric", label: String(data.commodity ?? data.market ?? "Observed price"), value: `Rs. ${data.modalPrice}/${unit}` });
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
      } else if (typeof block.text === "string" && block.text.trim() && !isFixtureReference({ url: typeof block.url === "string" ? block.url : undefined, title: typeof block.title === "string" ? block.title : undefined, text: block.text }) && !/^Column \d+\b/.test(block.text)) {
        blocks.push({ type: "evidence", id: String(block.id ?? record.id), summary: block.text.slice(0, 240), source: typeof block.source === "string" ? block.source : record.name });
      }
    }
    const pages = Array.isArray(data.pages) ? data.pages : [];
    for (const item of pages.slice(0, 2)) {
      const page = asRecord(item);
      if (!page || typeof page.text !== "string") continue;
      if (isFixtureReference({ title: typeof data.title === "string" ? data.title : undefined, text: page.text })) continue;
      blocks.push({ type: "evidence", id: `p${String(page.pageNumber ?? "")}`, summary: page.text.slice(0, 240), source: typeof data.title === "string" ? data.title : record.name });
    }
    const images = Array.isArray(data.images) ? data.images : [];
    for (const item of images.slice(0, 3)) {
      const image = asRecord(item);
      if (!image || typeof image.url !== "string") continue;
      blocks.push({ type: "image", url: image.url, caption: typeof image.caption === "string" ? image.caption : undefined, source: typeof image.source === "string" ? image.source : undefined });
    }
  }
  for (const line of limitations) blocks.push({ type: "warning", text: line });
  return blocks.slice(0, 12);
}
