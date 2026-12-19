import type { CheerioAPI } from "cheerio";
import type { FetchEngine } from "../../search/fetch/engine.js";
import { classifySourceUrl } from "../../ingestion/source-policy.js";
import { HtmlCleaner } from "../../search/html/cleaner.js";
import { htmlToBlocks } from "./evidence-ir.js";

export type Lang = "en" | "si" | "ta";

export const DOA_NAME = "Department of Agriculture, Sri Lanka";
const LANGUAGE_NAME: Record<Lang, string> = { en: "English", si: "Sinhala", ta: "Tamil" };
const DOA_ORIGIN = "https://doa.gov.lk/";

/** A crop that has an official guide. Paths are relative to https://doa.gov.lk/; a language without a path has no page. */
export interface GuideCrop {
  key: string;
  names: Record<Lang, string>;
  guides: Partial<Record<Lang, string>>;
}

const hordi = (slug: string) => ({ en: `hordi-crop-${slug}/`, si: `sinhala-hordi-crop-${slug}/`, ta: `tamil-hordi-crop-${slug}/` });
const field = (slug: string) => ({ si: `field-crops-${slug}-si/`, ta: `field-crops-${slug}-ta/` });

export const GUIDE_CROPS: GuideCrop[] = [
  { key: "tomato", names: { en: "Tomato", si: "තක්කාලි", ta: "தக்காளி" }, guides: hordi("tomato") },
  { key: "chilli", names: { en: "Chilli", si: "මිරිස්", ta: "மிளகாய்" }, guides: field("chilli") },
  { key: "potato", names: { en: "Potato", si: "අල", ta: "உருளைக்கிழங்கு" }, guides: hordi("potato") },
  { key: "brinjal", names: { en: "Brinjal", si: "වම්බටු", ta: "கத்தரிக்காய்" }, guides: hordi("brinjal") },
  { key: "carrot", names: { en: "Carrot", si: "කැරට්", ta: "கேரட்" }, guides: hordi("carrot") },
  { key: "cabbage", names: { en: "Cabbage", si: "ගෝවා", ta: "முட்டைக்கோஸ்" }, guides: hordi("cabbage") },
  { key: "capsicum", names: { en: "Capsicum", si: "කැප්සිකම්", ta: "குடை மிளகாய்" }, guides: hordi("capsicum") },
  { key: "cucumber", names: { en: "Cucumber", si: "පිපිඤ්ඤා", ta: "வெள்ளரி" }, guides: hordi("cucumber") },
  { key: "bitter_gourd", names: { en: "Bitter gourd", si: "කරවිල", ta: "பாகற்காய்" }, guides: hordi("bitter-gourd") },
  { key: "pumpkin", names: { en: "Pumpkin", si: "වට්ටක්කා", ta: "பூசணி" }, guides: hordi("pumpkin") },
  { key: "okra", names: { en: "Okra", si: "බණ්ඩක්කා", ta: "வெண்டைக்காய்" }, guides: hordi("okra") },
  { key: "beetroot", names: { en: "Beetroot", si: "බීට් මුල්", ta: "பீட்ரூட்" }, guides: hordi("beet-root") },
  { key: "radish", names: { en: "Radish", si: "රාබු", ta: "முள்ளங்கி" }, guides: hordi("raddish") },
  { key: "snake_gourd", names: { en: "Snake gourd", si: "පත්තු වැල්", ta: "புடலங்காய்" }, guides: hordi("snake-gourd") },
  { key: "sweet_potato", names: { en: "Sweet potato", si: "බතල", ta: "சர்க்கரைவள்ளி" }, guides: hordi("sweet-potato") },
  { key: "maize", names: { en: "Maize", si: "ඉරිඟු", ta: "மக்காச்சோளம்" }, guides: field("maize") },
  { key: "cowpea", names: { en: "Cowpea", si: "කව්පි", ta: "காராமணி" }, guides: field("cowpea") },
  { key: "groundnut", names: { en: "Groundnut", si: "රටකජු", ta: "நிலக்கடலை" }, guides: field("groundnut") },
];

export function guideCrop(key: string): GuideCrop | undefined {
  return GUIDE_CROPS.find((crop) => crop.key === key);
}

export function guideUrl(crop: GuideCrop, lang: Lang): string | undefined {
  const path = crop.guides[lang];
  return path ? `${DOA_ORIGIN}${path}` : undefined;
}

/** One pest, disease or disorder entry of an official guide, in the language shown to the farmer. */
export interface GuideSection {
  index: number;
  title: string;
  lines: string[];
  /** Photos placed inside this entry on the official page. */
  images: string[];
}

export interface CropGuide {
  cropKey: string;
  /** Language the text was read in. English is used when the page in the farmer's language is missing. */
  language: Lang;
  url: string;
  sections: GuideSection[];
  harvest: { lines: string[] };
  /** General crop photos from the top of the page. */
  photos: string[];
}

const HARVEST_HEADING = /^(?:harvest(?:ing)?|when to harvest|අස්වනු|අස්වැන්න|නෙළ|අස්වැන්න නෙළීම|அறுவடை|அறுக்க)/iu;
const IMAGE_FILE = /\.(?:jpe?g|png|webp|gif)(?:\?.*)?$/i;
const TOGGLE = ".elementor-toggle-item, .elementor-accordion-item";
const MAX_LINE = 600;
const MAX_HARVEST_CHARS = 1400;

function clean(value: string): string {
  return value.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
}

type Selection = ReturnType<CheerioAPI>;

function pageImages($: CheerioAPI, scope: Selection, pageUrl: string, skipInsideToggle: boolean): string[] {
  const found: string[] = [];
  scope.find("img").each((_, image) => {
    const src = image.attribs?.["src"] ?? image.attribs?.["data-src"] ?? "";
    if (!src || /logo|icon|sprite|pixel|spacer|banner|loading/i.test(src)) return;
    if (skipInsideToggle && $(image).parents(TOGGLE).length > 0) return;
    let url: string;
    try { url = new URL(src, pageUrl).toString(); } catch { return; }
    if (!/^https?:\/\//i.test(url) || !IMAGE_FILE.test(url) || found.includes(url)) return;
    found.push(url);
  });
  return found.slice(0, 4);
}

function parseSections(html: string, pageUrl: string): GuideSection[] {
  const $ = new HtmlCleaner().clean(html);
  return $(TOGGLE).toArray().flatMap((element) => {
    const item = $(element);
    const title = clean(item.find(".elementor-toggle-title, .elementor-accordion-title").first().text())
      .replace(/^\d+\s*[.):|-]\s*/, "").replace(/^["“]|["”]$/g, "").trim();
    const lines = item.find(".elementor-tab-content p, .elementor-tab-content li").toArray()
      .map((node) => clean($(node).text())).filter((text) => text.length >= 3)
      .map((text) => text.slice(0, MAX_LINE));
    if (!title || lines.length === 0) return [];
    return [{ title, lines: [...new Set(lines)], images: pageImages($, item, pageUrl, false) }];
  }).map((section, index) => ({ ...section, index }));
}

/** The paragraphs under the harvest heading of the page. */
function parseHarvest(html: string): string[] {
  const blocks = htmlToBlocks(html, "guide");
  const start = blocks.findIndex((block) => block.type === "heading" && HARVEST_HEADING.test(block.text ?? ""));
  if (start < 0) return [];
  const heading = blocks[start].headingPath?.at(-1);
  const lines: string[] = [];
  let chars = 0;
  for (const block of blocks.slice(start + 1)) {
    if (block.type === "heading") break;
    if (block.type !== "paragraph" && block.type !== "list") continue;
    if (block.headingPath?.at(-1) !== heading) break;
    const text = clean(block.text ?? "");
    if (!text) continue;
    if (chars + text.length > MAX_HARVEST_CHARS) break;
    chars += text.length;
    lines.push(text);
  }
  return lines;
}

interface Page { sections: GuideSection[]; harvestLines: string[]; photos: string[] }

async function readPage(url: string | undefined, fetcher: Pick<FetchEngine, "fetch">): Promise<Page | undefined> {
  if (!url) return undefined;
  try {
    const result = await fetcher.fetch(url, { timeoutMs: 6500, maxRetries: 0, maxSizeInBytes: 1_800_000 });
    if (!result.html || classifySourceUrl(result.finalUrl).decision !== "TRUSTED") return undefined;
    const $ = new HtmlCleaner().clean(result.html);
    // The harvest part and the general photos are what remains of the page outside the pest and disease entries.
    $(TOGGLE).remove();
    return {
      sections: parseSections(result.html, result.finalUrl),
      harvestLines: parseHarvest($.html()),
      photos: pageImages($, $.root(), result.finalUrl, false),
    };
  } catch {
    return undefined;
  }
}

const cache = new Map<string, { at: number; guide?: CropGuide }>();
const CACHE_TTL_MS = 15 * 60_000;
const MAX_CACHE = 64;

/**
 * Reads the official guide in the farmer's language. A crop without a page in that language is read in the
 * first language that has one (English, then Sinhala, then Tamil): the field-crop guides, for example, exist
 * only in Sinhala and Tamil. Pages are kept for a quarter of an hour because one conversation reads a guide
 * first as a list and then entry by entry.
 */
export async function readCropGuide(crop: GuideCrop, language: Lang, fetcher: Pick<FetchEngine, "fetch">): Promise<CropGuide | undefined> {
  const cacheKey = `${crop.key}:${language}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.guide;
  const languages = [...new Set<Lang>([language, "en", "si", "ta"])].filter((candidate) => guideUrl(crop, candidate));
  let guide: CropGuide | undefined;
  for (const candidate of languages) {
    const url = guideUrl(crop, candidate)!;
    const page = await readPage(url, fetcher);
    if (!page?.sections.length) continue;
    guide = {
      cropKey: crop.key,
      language: candidate,
      url,
      sections: page.sections,
      harvest: { lines: page.harvestLines },
      photos: page.photos.slice(0, 3),
    };
    break;
  }
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(cacheKey, { at: Date.now(), guide });
  return guide;
}

type GuideSectionArg = { crop?: unknown; section?: unknown };

/**
 * What the model receives for one read_crop_guide call: the list of entries, one entry in full, or the
 * harvest section.
 */
export function guideResult(
  guide: CropGuide | undefined, args: GuideSectionArg, language: Lang,
): { status: "OK" | "NO_DATA"; data?: Record<string, unknown>; evidenceRefs?: string[]; warnings?: string[]; nextActions?: string[] } {
  const crop = guideCrop(String(args.crop ?? ""));
  if (!crop) return { status: "NO_DATA", warnings: ["There is no official guide for that crop."] };
  if (!guide) {
    return {
      status: "NO_DATA",
      warnings: [`${DOA_NAME} has no readable guide page for ${crop.names[language] ?? crop.names.en}.`],
      nextActions: ["investigate_crop_problem", "discover_sources"],
    };
  }
  const about = {
    cropKey: guide.cropKey,
    language: guide.language,
    source: DOA_NAME,
    url: guide.url,
    ...(guide.language === language ? {} : { note: `This guide exists only in ${LANGUAGE_NAME[guide.language]}. Answer in the farmer's language and keep product names as written.` }),
  };
  if (args.section === "harvest") {
    if (!guide.harvest.lines.length) return { status: "NO_DATA", warnings: ["The guide has no harvest section."] };
    return { status: "OK", data: { ...about, harvest: { lines: guide.harvest.lines }, photos: guide.photos }, evidenceRefs: [`guide:${guide.cropKey}:harvest`] };
  }
  if (typeof args.section === "number") {
    const section = guide.sections[args.section];
    if (!section) return { status: "NO_DATA", warnings: ["The guide has no entry with that section number."] };
    return { status: "OK", data: { ...about, section }, evidenceRefs: [`guide:${guide.cropKey}:${section.index}`] };
  }
  return {
    status: "OK",
    data: {
      ...about,
      note: `This is the list of entries. Call again with the section number of an entry to read it in full.${about.note ? ` ${about.note}` : ""}`,
      harvestSection: guide.harvest.lines.length > 0,
      sections: guide.sections.map((entry) => ({ index: entry.index, title: entry.title, brief: entry.lines[0]?.slice(0, 200) ?? "", photos: entry.images.length })),
    },
  };
}

export function resetGuideCacheForTests(): void {
  cache.clear();
}
