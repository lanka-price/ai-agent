import { z } from "zod";
import { detectCrop } from "../../ingestion/crops.js";
import { pestTopics } from "../../ingestion/pest-topics.js";
import type { ToolExecutionRecord } from "./types.js";
import { reportFromRecords, type ReportBlock } from "./report.js";

/** The shape the model fills in to present a researched answer. Sections and steps are its own choice. */
// The bounds here only stop runaway output. checkedAnswer cuts each part to the length a phone shows well,
// so a model that writes a little more than wanted still has its answer used.
export const PresentAnswerSchema = z.object({
  summary: z.string().min(1).max(1200).describe("The direct answer to what the farmer asked, in two or three short sentences."),
  sections: z.array(z.object({
    title: z.string().min(1).max(90).describe("A short heading, for example: What to do now, Treatment, Recovery, Where to get help."),
    kind: z.enum(["steps", "points"]).default("points").describe("steps when the lines are done in this order, one after another; points for anything else."),
    lines: z.array(z.string().min(1).max(700)).max(8).describe("Short lines under the heading, each line one point. Steps go in the order to do them."),
  })).max(6),
  metrics: z.array(z.object({
    label: z.string().min(1).max(60),
    value: z.string().min(1).max(100).describe("A short value that came from the conversation or a tool result."),
  })).max(4).describe("Up to four facts to show as tiles, for example the crop, the stage, the weather, the likely cause."),
  images: z.array(z.object({
    url: z.string().min(8).max(600).describe("An image address that appeared in a tool result. Nothing else is shown."),
    caption: z.string().max(260).default("").describe("What the farmer should look at in the picture."),
  })).max(3),
  videos: z.array(z.object({
    url: z.string().min(8).max(600).describe("A video address that appeared in a tool result."),
    title: z.string().min(1).max(200).describe("The video title from its source."),
    thumbnail_url: z.string().min(8).max(600).optional(),
    duration: z.number().int().positive().max(86400).optional().describe("Duration in seconds."),
  })).max(2).default([]),
  limitations: z.array(z.string().min(1).max(400)).max(6).describe("What is not confirmed, and advice that is general rather than from a source."),
  followUp: z.string().max(300).optional().describe("One question offering a refinement of this answer. Never a fact you should have asked before researching."),
});
export type PresentedAnswer = z.infer<typeof PresentAnswerSchema>;

/** A question the model writes for this farmer, from what is still missing in the conversation. */
export const AskFarmerSchema = z.object({
  question: z.string().min(4).max(300).describe("One question in the farmer's language."),
  options: z.array(z.string().min(1).max(80)).min(2).max(5).describe("Two to five short tappable answers in the farmer's language, most likely first."),
  missing: z.string().max(160).describe("The fact this question fills, in English."),
});
export type AskFarmer = z.infer<typeof AskFarmerSchema>;

/** The answer after checking: each line kept or removed on its own, so the layout survives. */
export interface CheckedAnswer {
  summary: string[];
  sections: Array<{ title: string; kind?: "steps" | "points"; lines: string[] }>;
  metrics: Array<{ label: string; value: string }>;
  images: Array<{ url: string; caption: string }>;
  videos?: Array<{ url: string; title: string; thumbnail_url?: string; duration?: number }>;
  limitations: string[];
  followUp?: string;
}

const REMOVED = {
  en: (count: number) => count === 1
    ? "One statement was left out because no source supported it."
    : `${count} statements were left out because no source supported them.`,
  si: (count: number) => count === 1
    ? "මූලාශ්‍රයකින් තහවුරු නොවූ ප්‍රකාශයක් ඉතුරු කළා."
    : `මූලාශ්‍රයකින් තහවුරු නොවූ ප්‍රකාශ ${count}ක් ඉතුරු කළා.`,
  ta: (count: number) => count === 1
    ? "ஆதாரம் இல்லாத ஒரு கூற்று நீக்கப்பட்டது."
    : `ஆதாரம் இல்லாத ${count} கூற்றுகள் நீக்கப்பட்டன.`,
} as const;

/** One line for everything the checks removed, instead of one warning per kind. */
export function removedStatementsNote(count: number, language: "en" | "si" | "ta"): string {
  return REMOVED[language](count);
}

const BULLET = /^\s*(?:[•\-\*·▪]|(?:\d{1,2}[.)]|මූලික|படி)\s*)/u;
const IMAGE_FILE = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#].*)?$/i;
/** A spray or a product amount is being discussed. A mention of a disease alone is not a reason for the note. */
const PESTICIDE_WORDS = /\b(?:pesticid|insecticid|fungicid|herbicid|acaricid)\w*\b|\b(?:spray|spraying|sprayed)\b|\b\d+(?:\.\d+)?\s*(?:ml|g|kg|l)\b|කෘමිනාශක|දිලීරනාශක|පළිබෝධනාශක|ඉසීම|මාත්‍රාව|பூச்சிக்கொல்லி|தெளிக்க|மருந்தளவு/iu;

/** One line without web addresses, cut with an ellipsis when longer than a phone shows well. */
export const clipLine = (text: string, max: number): string => {
  const clean = text.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
};
const clip = clipLine;

/**
 * Every picture address a tool result carried, wherever a tool keeps them: a list of addresses under
 * "images" or "photos", or an address under "url", "src" or "image". Only these can be shown to the farmer.
 */
export function imageUrlsIn(value: unknown, out: Set<string> = new Set(), inPictureList = false): Set<string> {
  if (typeof value === "string") {
    if (inPictureList && /^https:\/\//i.test(value) && IMAGE_FILE.test(value)) out.add(value);
  } else if (Array.isArray(value)) {
    value.forEach((item) => imageUrlsIn(item, out, inPictureList));
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (/^(?:images|photos|image_urls)$/i.test(key)) imageUrlsIn(child, out, true);
      else if (typeof child === "string") {
        if (/^(?:url|src|image|imageurl)$/i.test(key) && /^https?:\/\//i.test(child) && IMAGE_FILE.test(child)) out.add(child);
      } else if (child && typeof child === "object") {
        imageUrlsIn(child, out, false);
      }
    }
  }
  return out;
}

/** Only video and thumbnail URLs present in tool-result video metadata can be presented. */
export function videoUrlsIn(value: unknown, out: Set<string> = new Set(), inVideoList = false): Set<string> {
  if (typeof value === "string") {
    if (inVideoList && /^https:\/\//i.test(value)) out.add(value);
  } else if (Array.isArray(value)) {
    value.forEach((item) => videoUrlsIn(item, out, inVideoList));
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.video_url === "string" && /^https:\/\//i.test(record.video_url)) out.add(record.video_url);
    if (typeof record.thumbnail_url === "string" && /^https:\/\//i.test(record.thumbnail_url) &&
      (typeof record.video_url === "string" || inVideoList)) out.add(record.thumbnail_url);
    for (const [key, child] of Object.entries(record)) {
      if (key === "videos") videoUrlsIn(child, out, true);
      else if (inVideoList && key === "url" && typeof child === "string" && /^https:\/\//i.test(child)) out.add(child);
      else if (key !== "video_url" && key !== "thumbnail_url" && child && typeof child === "object") {
        videoUrlsIn(child, out, inVideoList);
      }
    }
  }
  return out;
}

export function videoMetadataIn(
  value: unknown,
  out: Map<string, { title: string; thumbnail_url?: string; duration?: number }> = new Map(),
  inVideoList = false,
): typeof out {
  if (Array.isArray(value)) {
    value.forEach((item) => videoMetadataIn(item, out, inVideoList));
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const url = typeof record.video_url === "string" ? record.video_url : inVideoList && typeof record.url === "string" ? record.url : undefined;
    const title = typeof record.video_title === "string" ? record.video_title : inVideoList && typeof record.title === "string" ? record.title : undefined;
    if (url && /^https:\/\//i.test(url) && title?.trim()) {
      const thumbnail = typeof record.thumbnail_url === "string" && /^https:\/\//i.test(record.thumbnail_url) ? record.thumbnail_url : undefined;
      const duration = typeof record.video_duration_seconds === "number" ? record.video_duration_seconds :
        inVideoList && typeof record.duration === "number" ? record.duration : undefined;
      out.set(url, { title: title.trim(), ...(thumbnail ? { thumbnail_url: thumbnail } : {}), ...(duration ? { duration } : {}) });
    }
    for (const [key, child] of Object.entries(record)) {
      if (child && typeof child === "object") videoMetadataIn(child, out, key === "videos" || inVideoList);
    }
  }
  return out;
}

function cleanMetrics(metrics: PresentedAnswer["metrics"]): CheckedAnswer["metrics"] {
  const seen = new Set<string>();
  return metrics.flatMap((metric) => {
    const label = clip(metric.label, 32);
    const value = clip(metric.value, 48);
    const key = `${label}|${value}`.toLowerCase();
    if (!label || !value || seen.has(key)) return [];
    seen.add(key);
    return [{ label, value }];
  }).slice(0, 4);
}

/** Drops anything the model wrote that no tool result can back. */
export function checkedAnswer(answer: PresentedAnswer, records: ToolExecutionRecord[]): CheckedAnswer {
  const allowed = imageUrlsIn(records.map((record) => record.envelope.data));
  const allowedVideos = videoMetadataIn(records.map((record) => record.envelope.data), new Map());
  const images = answer.images.flatMap((image) => {
    if (!allowed.has(image.url)) return [];
    const caption = clip(image.caption, 160);
    return [{ url: image.url, caption }];
  }).slice(0, 3);
  const videos = (answer.videos ?? []).flatMap((video) => {
    const source = allowedVideos.get(video.url);
    return source ? [{ url: video.url, ...source }] : [];
  }).slice(0, 2);
  return {
    summary: answer.summary.split(/\n+/).map((line) => line.trim()).filter(Boolean),
    sections: answer.sections.slice(0, 5).map((section) => ({
      title: clip(section.title, 60), kind: section.kind, lines: section.lines.slice(0, 7).map((line) => line.trim()).filter(Boolean),
    })),
    metrics: cleanMetrics(answer.metrics),
    images,
    videos,
    limitations: answer.limitations.slice(0, 4).map((line) => clip(line, 300)).filter(Boolean),
    ...(answer.followUp?.trim() ? { followUp: clip(answer.followUp, 200).replace(/^[\s,;:.]+/u, "") } : {}),
  };
}

/** The lines under a heading: a bullet before each point, or the step number when the order matters. */
export function sectionLines(section: CheckedAnswer["sections"][number]): string[] {
  if (section.kind !== "steps") return section.lines.map((line) => (BULLET.test(line) ? line : `• ${line}`));
  return section.lines.map((line, index) => `${index + 1}. ${line.replace(BULLET, "").trim()}`);
}

/** The text the farmer reads: the answer first, then each section under its heading. */
export function answerText(answer: CheckedAnswer): string {
  const sections = answer.sections.filter((section) => section.lines.length).map((section) => [
    ...(section.title ? [section.title] : []),
    ...sectionLines(section),
  ]);
  return [
    answer.summary.join(" "),
    ...sections.flatMap((lines) => ["", ...lines]),
    ...(answer.followUp ? ["", answer.followUp] : []),
  ].join("\n").trim();
}

const PESTICIDE_NOTE = {
  en: "Where a product is named, it is what the official source recommends for that crop and problem. Read the label, wear protective clothing, and confirm with your local Agriculture Instructor before spraying.",
  si: "ඖෂධයක් නම් කර ඇත්නම් එය එම බෝගයට සහ ප්‍රශ්නයට නිල මූලාශ්‍රය නිර්දේශ කරන දේයි. ලේබලය කියවන්න, ආරක්ෂක ඇඳුම් පළඳින්න, ඉසීමට පෙර ප්‍රදේශයේ කෘෂිකර්ම උපදේශකගෙන් තහවුරු කරගන්න.",
  ta: "மருந்து ஒன்று குறிப்பிடப்பட்டிருந்தால், அது அந்தப் பயிர் மற்றும் பிரச்சனைக்கு அதிகாரப்பூர்வ ஆதாரம் பரிந்துரைப்பது. லேபிளைப் படியுங்கள், பாதுகாப்பு உடை அணியுங்கள், தெளிப்பதற்கு முன் உங்கள் வட்டார வேளாண்மை ஆலோசகரிடம் உறுதிப்படுத்துங்கள்.",
} as const;

export function pesticideNote(text: string, language: "en" | "si" | "ta"): string | undefined {
  return PESTICIDE_WORDS.test(text) ? PESTICIDE_NOTE[language] : undefined;
}

function sourceFor(url: string): string {
  try {
    const host = new URL(url).hostname;
    return /(?:^|\.)doa\.gov\.lk$/i.test(host) ? "Department of Agriculture, Sri Lanka" : host;
  } catch {
    return "Source";
  }
}

const CROP_RESEARCH_TASKS = new Set(["cultivation_recommendation", "crop_problem", "learning", "research", "general_followup"]);

/** Price-card relevance from interpret(). Media cards ignore it: verified evidence decides. */
export interface MediaIntent {
  task?: string;
  cardRelevant?: boolean;
}

function answerMentionsChunk(answer: CheckedAnswer, block: Record<string, unknown>): boolean {
  const said = answerText(answer);
  const chunk = `${typeof block.title === "string" ? block.title : ""} ${typeof block.text === "string" ? block.text : ""} ${typeof block.crop === "string" ? block.crop : ""}`;
  const answerCrop = detectCrop(said);
  const chunkCrop = detectCrop(typeof block.crop === "string" ? block.crop : undefined, chunk);
  if (answerCrop && chunkCrop && answerCrop === chunkCrop) return true;
  const asked = pestTopics(said);
  return asked.length > 0 && pestTopics(chunk).some((topic) => asked.includes(topic));
}

function referencedImages(answer: CheckedAnswer, records: ToolExecutionRecord[]): Array<{ type: "image"; url: string; caption: string; source: string }> {
  const images: Array<{ type: "image"; url: string; caption: string; source: string }> = [];
  for (const record of records) {
    if (record.envelope.status !== "OK") continue;
    const data = record.envelope.data;
    const blocks = data && typeof data === "object" && Array.isArray((data as { blocks?: unknown }).blocks)
      ? (data as { blocks: unknown[] }).blocks : [];
    for (const item of blocks) {
      if (!item || typeof item !== "object") continue;
      const block = item as Record<string, unknown>;
      if (!answerMentionsChunk(answer, block) || !Array.isArray(block.image_urls)) continue;
      for (const url of block.image_urls) {
        if (typeof url === "string" && /^https:\/\//i.test(url)) {
          images.push({ type: "image", url, caption: "", source: typeof block.source === "string" ? block.source : sourceFor(url) });
        }
      }
    }
  }
  return images;
}

/** Blocks the phone renders below the text: tiles, pictures, notes and source cards. */
export function presentedReport(answer: CheckedAnswer, records: ToolExecutionRecord[], limitations: string[], media?: MediaIntent): ReportBlock[] {
  const guideCards: ReportBlock[] = [];
  for (const record of records) {
    if (record.name !== "read_crop_guide" || record.envelope.status !== "OK") continue;
    const data = record.envelope.data as { url?: unknown; cropKey?: unknown; section?: { index?: unknown; lines?: unknown[] }; harvest?: { lines?: unknown[] } } | undefined;
    const part = data?.section ?? data?.harvest;
    if (!data || typeof data.url !== "string" || !part) continue;
    const lines = Array.isArray(part.lines) ? part.lines.filter((line): line is string => typeof line === "string") : [];
    guideCards.push({
      type: "evidence",
      id: `guide:${String(data.cropKey ?? "crop")}:${data.section ? String(data.section.index ?? "") : "harvest"}`,
      summary: clip(lines.slice(0, 2).join(" "), 200),
      source: "Department of Agriculture, Sri Lanka",
      url: data.url,
    });
  }
  // The guide carries its own cards; every other tool's blocks come from the shared report builder.
  const others = reportFromRecords(records.filter((record) => record.name !== "read_crop_guide"), []);
  const cropResearch = !media?.task || CROP_RESEARCH_TASKS.has(media.task);
  const images = [
    ...answer.images.map((image) => ({ type: "image" as const, url: image.url, caption: image.caption, source: sourceFor(image.url) })),
    ...others.filter((block) => block.type === "image"),
    ...(cropResearch ? referencedImages(answer, records) : []),
  ].filter((image, index, all) => all.findIndex((other) => other.url === image.url) === index).slice(0, 3);
  // search_rag has already applied the crop, score and relevance checks. A verified
  // source card can still be rendered when the model omits it from its response.
  // cardRelevant is about the open price card, so a crop or research turn still shows retrieved videos.
  const retrievedVideos = cropResearch || media?.cardRelevant !== false
    ? videoMetadataIn(records.filter((record) => record.name === "search_rag" &&
      record.envelope.status === "OK").map((record) => record.envelope.data))
    : new Map<string, { title: string; thumbnail_url?: string; duration?: number }>();
  const videoByUrl = new Map((answer.videos ?? []).map((video) => [video.url, video]));
  for (const [url, video] of retrievedVideos) {
    if (!videoByUrl.has(url)) videoByUrl.set(url, { url, ...video });
  }
  const videos = [...videoByUrl.values()].slice(0, 2).map((video) => ({
    type: "video" as const,
    url: video.url,
    title: video.title,
    ...(video.thumbnail_url ? { thumbnail_url: video.thumbnail_url } : {}),
    ...(video.duration !== undefined ? { duration: video.duration } : {}),
  }));
  return [
    ...answer.metrics.map((metric) => ({ type: "metric" as const, label: metric.label, value: metric.value })),
    ...others.filter((block) => block.type === "table").slice(0, 1),
    ...images,
    ...videos,
    ...limitations.map((text) => ({ type: "warning" as const, text })),
    ...[...guideCards, ...others.filter((block) => block.type === "evidence")].slice(0, 2),
  ];
}
