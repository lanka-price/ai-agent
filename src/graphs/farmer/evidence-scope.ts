import { GAZETTEER } from "./locations.js";
import { schemaCharacters } from "./catalog.js";
import type { ContextTurn, FarmerMessage, FarmerToolSpec, ToolEnvelope, ToolExecutionRecord } from "./types.js";

/** What a single tool result is allowed to support. One record cannot lend its scope to another. */
export type EvidenceDimension =
  | "location_identity"
  | "administrative_boundary"
  | "agro_ecological_zone"
  | "crop_suitability"
  | "price"
  | "weather"
  | "disease"
  | "treatment"
  | "season"
  | "market"
  | "causal";

export interface EvidenceUnit {
  id: string;
  tool: string;
  text: string;
  entities: string[];
  dimensions: EvidenceDimension[];
  geographicScope: string[];
  authorityDomains: string[];
  source?: string;
  extractionMethod?: "text" | "ocr";
  ocrConfidence?: number;
}

const ZONE_ASSIGNMENT = /(?:is|sits|lies|falls|located|belongs)\s+(?:in|within|to)\s+(?:the\s+)?(?:up[- ]country|wet zone|dry zone|intermediate zone|agro[- ]ecological|zone\s+[a-z0-9]+)/i;

export function placeNames(): string[] {
  const names = new Set<string>();
  for (const place of GAZETTEER) {
    for (const label of [place.name, place.district, place.province, ...place.aliases]) {
      if (label.trim().length >= 4) names.add(label);
    }
  }
  return [...names].sort((a, b) => b.length - a.length);
}

export function mentions(text: string, phrase: string): boolean {
  const norm = (value: string) => value.toLowerCase().replace(/up[\s-]*country/g, "up-country").replace(/\s+/g, " ").trim();
  const haystack = norm(text);
  const needle = norm(phrase);
  if (!needle) return false;
  if (/[^\u0000-\u007f]/.test(needle)) return haystack.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, "i").test(haystack);
}

export function authorityDomainsFor(source?: string, url?: string): string[] {
  const blob = `${source ?? ""} ${url ?? ""}`.toLowerCase();
  const domains: string[] = [];
  if (/survey|gazetteer|administrative district/.test(blob)) domains.push("geography");
  if (/harti|market bulletin|wholesale price/.test(blob)) domains.push("market_prices");
  if (/meteor|meteo|department of meteorology/.test(blob)) domains.push("weather");
  if (/department of agriculture|doa|hordi|agrimin/.test(blob)) domains.push("cultivation");
  if (/\bnews\b|daily mirror|newspaper/.test(blob)) domains.push("news");
  return domains.length ? domains : ["retrieved_document"];
}

function dimensionsForText(text: string): EvidenceDimension[] {
  const dims: EvidenceDimension[] = [];
  const lower = text.toLowerCase();
  if (/suitab|unsuitab|can be grown|cultivat|recommend|spacing/.test(lower)) dims.push("crop_suitability");
  if (ZONE_ASSIGNMENT.test(text)) dims.push("agro_ecological_zone");
  if (/virus|disease|pest|whitefly|symptom|curl/.test(lower)) dims.push("disease");
  if (/spray|fungicide|insecticide|treatment|ml\/l/.test(lower)) dims.push("treatment");
  if (/caused by|because of|due to|led to/.test(lower)) dims.push("causal");
  if (/\bmaha\b|\byala\b/.test(lower)) dims.push("season");
  if (/rainfall|precipitation|temperature/.test(lower)) dims.push("weather");
  if (/price|rs\/kg|modal/.test(lower)) dims.push("price");
  return dims;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function blockUnits(record: ToolExecutionRecord, blocks: unknown[]): EvidenceUnit[] {
  return blocks.flatMap((block, index) => {
    const row = asRecord(block);
    if (!row) return [];
    const text = String(row.text ?? "");
    if (!text.trim()) return [];
    const source = typeof row.source === "string" ? row.source : undefined;
    const url = typeof row.url === "string" ? row.url : undefined;
    return [{
      id: String(row.id ?? `${record.id}_${index}`),
      tool: record.name,
      text,
      entities: [],
      dimensions: dimensionsForText(text),
      geographicScope: placeNames().filter((place) => mentions(text, place)),
      authorityDomains: authorityDomainsFor(source, url),
      source,
    }];
  });
}

/** Split a tool result into the facts that result is allowed to support. Records are not merged. */
export function unitsFromRecord(record: ToolExecutionRecord): EvidenceUnit[] {
  if (record.envelope.status !== "OK") return [];
  const data = asRecord(record.envelope.data);
  if (!data) return [];

  if (typeof data.zoneRelation === "string" && data.zoneRelation.trim()) {
    const place = typeof data.name === "string" ? data.name : "";
    return [{
      id: record.envelope.evidenceRefs?.[0] ?? record.id,
      tool: record.name,
      text: data.zoneRelation,
      entities: place ? [place] : [],
      dimensions: ["agro_ecological_zone", "location_identity"],
      geographicScope: place ? [place] : [],
      authorityDomains: ["geography"],
      source: typeof data.source === "string" ? data.source : undefined,
    }];
  }

  if (record.name === "resolve_location") {
    const name = String(data.name ?? "");
    const district = String(data.district ?? "");
    const province = String(data.province ?? "");
    return [{
      id: record.envelope.evidenceRefs?.[0] ?? record.id,
      tool: record.name,
      text: `${name} is in ${district} District, ${province} Province.`,
      entities: [name, district, province].filter(Boolean),
      dimensions: ["location_identity", "administrative_boundary"],
      geographicScope: [name, district, province].filter(Boolean),
      authorityDomains: ["geography"],
      source: typeof data.source === "string" ? data.source : undefined,
    }];
  }

  if (record.name.includes("price") || record.name === "compare_markets" || record.name === "compare_commodities" || record.name === "compare_periods" || record.name === "get_market_statistics" || record.name === "get_data_coverage") {
    return [{
      id: record.envelope.evidenceRefs?.[0] ?? record.id,
      tool: record.name,
      text: JSON.stringify(data),
      entities: [],
      dimensions: ["price", "market"],
      geographicScope: [],
      authorityDomains: ["market_prices"],
    }];
  }

  if (record.name === "get_weather_data") {
    return [{
      id: record.envelope.evidenceRefs?.[0] ?? record.id,
      tool: record.name,
      text: JSON.stringify(data),
      entities: typeof data.location === "string" ? [data.location] : [],
      dimensions: ["weather"],
      geographicScope: typeof data.location === "string" ? [data.location] : [],
      authorityDomains: ["weather"],
    }];
  }

  if (record.name === "read_crop_guide") {
    // One official guide entry, or its harvest section. Each line is a fact that entry can support.
    const section = asRecord(data.section) ?? asRecord(data.harvest);
    const lines = Array.isArray(section?.lines) ? section.lines : [];
    return lines.filter((line): line is string => typeof line === "string" && line.trim().length > 0).slice(0, 10).map((line, index) => ({
      id: `${record.id}:line${index}`,
      tool: record.name,
      text: line,
      entities: [],
      dimensions: dimensionsForText(line),
      geographicScope: [],
      authorityDomains: ["cultivation"],
      source: "Department of Agriculture, Sri Lanka",
    }));
  }

  if (record.name === "analyze_photo") {
    // What the photo check saw, one unit per visible sign. It is something the farmer reported seeing, not a sourced fact.
    const findings = Array.isArray(data.findings) ? data.findings : [];
    return findings.slice(0, 5).flatMap((item, index) => {
      const finding = asRecord(item);
      const name = String(finding?.name ?? "");
      const seen = Array.isArray(finding?.visible_evidence) ? finding.visible_evidence.filter((line): line is string => typeof line === "string" && line.trim().length > 0) : [];
      return (seen.length ? seen.map((line) => `${name}: ${line}`) : [name]).filter((text) => text.trim()).map((text, at) => ({
        id: `${record.id}:${index}:${at}`,
        tool: record.name,
        text,
        entities: [],
        dimensions: dimensionsForText(text),
        geographicScope: [],
        authorityDomains: ["photo_observation"],
        source: "Photo check",
      }));
    });
  }

  if (Array.isArray(data.blocks)) return blockUnits(record, data.blocks);
  if (Array.isArray(data.pages)) {
    return data.pages.slice(0, 4).map((item, index) => {
      const page = asRecord(item);
      const text = String(page?.text ?? "");
      const pageNumber = Number(page?.pageNumber ?? index + 1);
      const method = page?.extractionMethod === "ocr" ? "ocr" as const : page?.extractionMethod === "text" ? "text" as const : undefined;
      const confidence = typeof page?.ocrConfidence === "number" ? page.ocrConfidence : undefined;
      return {
        id: `${record.id}:p${pageNumber}`,
        tool: record.name,
        text,
        entities: [],
        dimensions: ["crop_suitability"] as EvidenceDimension[],
        geographicScope: [],
        authorityDomains: ["retrieved_document"],
        source: typeof data.title === "string" ? `${data.title} p.${pageNumber}` : undefined,
        ...(method ? { extractionMethod: method } : {}),
        ...(confidence !== undefined ? { ocrConfidence: confidence } : {}),
      };
    }).filter((unit) => unit.text.length > 0);
  }
  if (Array.isArray(data.candidates)) {
    return data.candidates.slice(0, 4).map((candidate, index) => {
      const item = asRecord(candidate);
      const title = String(item?.title ?? "");
      return {
        id: `${record.id}:cand:${index}`,
        tool: record.name,
        text: title,
        entities: [],
        dimensions: ["crop_suitability"] as EvidenceDimension[],
        geographicScope: [],
        authorityDomains: ["retrieved_document"],
        source: typeof item?.url === "string" ? item.url : undefined,
      };
    }).filter((unit) => unit.text.length > 0);
  }
  return [];
}

export function unitsFromRecords(records: ToolExecutionRecord[]): EvidenceUnit[] {
  return records.flatMap(unitsFromRecord);
}

/** Keep whole sentences, then stop. A single huge sentence is cut on a word boundary. */
export function semanticSummary(text: string): string {
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  let summary = "";
  for (const sentence of sentences) {
    const next = summary ? `${summary} ${sentence}` : sentence;
    if (next.length > 240 && summary) break;
    summary = next;
    if (summary.length >= 240) break;
  }
  if (summary.length <= 240) return summary;
  const cut = summary.slice(0, 240);
  const space = cut.lastIndexOf(" ");
  return space > 120 ? cut.slice(0, space) : cut;
}

/** What the model sees on the next turn. Full blocks stay on the server record. */
export function compactToolContent(name: string, envelope: ToolEnvelope): string {
  const data = asRecord(envelope.data);
  let nextData: unknown = envelope.data;
  const fallback = data && asRecord(data.situationFallback);
  if (data && fallback) {
    // The app prints the notice and the report itself, so the model only needs the status.
    const { situationFallback: _hidden, ...rest } = data;
    nextData = {
      ...rest,
      warningStatus: {
        district: fallback.district,
        noActiveWarnings: fallback.noActiveWarnings,
        checkedAgainst: "Official disaster warning bulletins collected from the Disaster Management Centre and related Sri Lankan agencies",
        note: "No such warning is currently active for this district. The app already opens the answer with this status and the general DMC situation report, so keep your reply to brief practical safety advice and do not restate the warning status.",
      },
    };
  } else if (data && Array.isArray(data.blocks)) {
    nextData = {
      ...data,
      blocks: data.blocks.map((block) => {
        const row = asRecord(block);
        if (!row) return block;
        const text = String(row.text ?? "");
        return {
          id: row.id,
          source: row.source,
          scope: dimensionsForText(text),
          authorityDomains: authorityDomainsFor(typeof row.source === "string" ? row.source : undefined, typeof row.url === "string" ? row.url : undefined),
          text: semanticSummary(text),
          ...(Array.isArray(row.image_urls) && row.image_urls.length ? { image_urls: row.image_urls.slice(0, 3) } : {}),
          ...(typeof row.video_url === "string" && typeof row.video_title === "string" ? {
            video_url: row.video_url,
            video_title: row.video_title,
            ...(typeof row.thumbnail_url === "string" ? { thumbnail_url: row.thumbnail_url } : {}),
          } : {}),
        };
      }),
    };
  } else if (data && Array.isArray(data.pages)) {
    nextData = {
      title: data.title,
      pageCount: data.pageCount,
      pages: data.pages.slice(0, 2).map((item) => {
        const page = asRecord(item);
        return {
          pageNumber: page?.pageNumber,
          text: semanticSummary(String(page?.text ?? "")),
          extractionMethod: page?.extractionMethod,
          ...(typeof page?.ocrConfidence === "number" ? { ocrConfidence: page.ocrConfidence } : {}),
        };
      }),
      tables: Array.isArray(data.tables) ? data.tables.slice(0, 2) : [],
    };
  } else if (data && Array.isArray(data.images)) {
    nextData = {
      note: data.note,
      images: data.images.slice(0, 4),
    };
  } else if (name === "resolve_location" && data) {
    nextData = {
      ...data,
      scope: ["location_identity", "administrative_boundary"],
      authorityDomains: ["geography"],
    };
  }
  return JSON.stringify({
    status: envelope.status,
    data: nextData,
    warnings: envelope.warnings,
    nextActions: envelope.nextActions,
    evidenceRefs: envelope.evidenceRefs,
    meta: envelope.meta,
  });
}

export function foldToolContent(content: string): string {
  if (content.length < 480) return content;
  try {
    const parsed = JSON.parse(content) as {
      status?: string;
      meta?: { tool?: string };
      data?: {
        blocks?: Array<{ text?: string; id?: string; video_url?: string; video_title?: string; thumbnail_url?: string }>;
        candidates?: Array<{ title?: string }>;
        name?: string;
        district?: string;
        province?: string;
        direction?: string;
        note?: string;
        location?: string;
        section?: { index?: number; title?: string; lines?: unknown[]; images?: string[] };
        harvest?: { lines?: unknown[] };
        sections?: Array<{ index?: number; title?: string }>;
        findings?: Array<{ name?: string; category?: string; confidence?: number; visible_evidence?: string[] }>;
        imageQualityNote?: string;
      };
    };
    const data = parsed.data ?? {};
    const facts = (data.blocks ?? []).slice(0, 2).map((block) => ({ id: block.id, summary: semanticSummary(String(block.text ?? "")) }));
    const videos = new Map<string, { id?: string; video_url: string; video_title: string; thumbnail_url?: string }>();
    for (const { id, video_url, video_title, thumbnail_url } of data.blocks ?? []) {
      if (video_url && video_title && !videos.has(video_url)) videos.set(video_url, { id, video_url, video_title, thumbnail_url });
    }
    const titles = (data.candidates ?? []).slice(0, 3).map((candidate) => candidate.title).filter(Boolean);
    // An official guide entry stays readable once it is old: it is the evidence a later step cites.
    const entry = data.section ? {
      section: {
        index: data.section.index,
        title: data.section.title,
        lines: (data.section.lines ?? []).slice(0, 6).map((line) => semanticSummary(String(line ?? ""))),
        images: data.section.images,
      },
    } : Array.isArray(data.harvest?.lines) ? { harvest: { lines: data.harvest.lines.slice(0, 4).map((line) => semanticSummary(String(line ?? ""))) } } : {};
    const entries = Array.isArray(data.sections) ? { sections: data.sections.map((section) => ({ index: section.index, title: section.title })) } : {};
    // The photo check stays with the case: what it saw is what the farmer reported seeing.
    const photo = Array.isArray(data.findings) ? { imageQualityNote: data.imageQualityNote, findings: data.findings.slice(0, 5) } : {};
    return JSON.stringify({
      status: parsed.status,
      meta: parsed.meta,
      data: {
        name: data.name,
        district: data.district,
        province: data.province,
        direction: data.direction,
        note: data.note,
        location: data.location,
        ...entry,
        ...entries,
        ...photo,
        ...(videos.size ? { videos: [...videos.values()].slice(0, 2) } : {}),
      },
      facts,
      titles,
    });
  } catch {
    return content.slice(0, 900);
  }
}

/** Older tool payloads become one-line facts. The latest round stays intact. */
export function foldOldToolMessages(messages: FarmerMessage[]): FarmerMessage[] {
  let lastAssistant = -1;
  messages.forEach((message, index) => {
    if (message.role === "assistant") lastAssistant = index;
  });
  return messages.map((message, index) => {
    if (message.role !== "tool" || index > lastAssistant) return message;
    return { ...message, content: foldToolContent(message.content) };
  });
}

export function contextBreakdown(messages: FarmerMessage[], tools: FarmerToolSpec[]): Omit<ContextTurn, "operation" | "inputTokens" | "outputTokens"> {
  const estimate = (chars: number) => Math.ceil(chars / 4);
  const lengthOf = (role: FarmerMessage["role"]) => messages.filter((message) => message.role === role).reduce((sum, message) => sum + message.content.length, 0);
  return {
    systemTokens: estimate(lengthOf("system")),
    toolSchemaTokens: estimate(schemaCharacters(tools)),
    historyTokens: estimate(lengthOf("user") + lengthOf("assistant")),
    toolResultTokens: estimate(lengthOf("tool")),
    estimated: true,
  };
}
