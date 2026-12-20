import { load } from "cheerio";
import { parseHtml } from "./parsers/html.js";
import { detectLanguage } from "./parsers/pdf.js";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { runTool } from "./parsers/ocr.js";
import { parseDmcListing, parseLandslideReport, parseSituationReport, parseWaterLevelReport, parseWeatherBulletin, slTime } from "./parsers/disaster.js";
import type { EventChunk } from "./types.js";
import { config } from "../config/index.js";
import { searchYoutube, transcribeYoutube } from "./parsers/youtube.js";
import type { IngestContext, SourceDefinition, SourceDocument } from "./pipeline.js";
import type { AgriLanguage, ParsedAgriDocument } from "./types.js";

function languageFromLabel(label: string): AgriLanguage | undefined {
  if (/tamil|தமிழ்/i.test(label) && !/sinhala/i.test(label)) return "ta";
  if (/sinhala|සිංහල/i.test(label)) return "si";
  if (/english/i.test(label)) return "en";
  return undefined;
}

/** Hrefs on these sites contain raw spaces and brackets. */
export function encodeHref(href: string, base: string): string {
  const safe = (segment: string) => {
    try { return encodeURIComponent(decodeURIComponent(segment)); } catch { return encodeURIComponent(segment); }
  };
  const [path, query] = href.trim().split(/\?(.*)/s, 2);
  const absolute = new URL(path, base);
  absolute.pathname = absolute.pathname.split("/").map(safe).join("/");
  if (query) absolute.search = `?${query}`;
  return absolute.toString();
}

async function fetchHtml(ctx: IngestContext, url: string): Promise<{ html: string; finalUrl: string }> {
  const page = await ctx.crawler.fetch(url, { maxBytes: 8 * 1024 * 1024 });
  if (page.status !== 200) throw new Error(`HTTP_${page.status} ${url}`);
  return { html: page.body.toString("utf8"), finalUrl: page.finalUrl };
}

/** Forms, applications, record books, agreements and checklists carry no farming knowledge. */
const SLGAP_ADMIN = /application|record\s*book|record keeping|agreement|registration|checklist|guidl?ine to fill|handlers?/i;

const slgap: SourceDefinition = {
  key: "slgap",
  label: "DOA SL-GAP",
  cadence: "weekly",
  async discover(ctx) {
    const base = "https://slgap.doa.gov.lk/";
    const { html } = await fetchHtml(ctx, base);
    const $ = load(html);
    const docs = new Map<string, SourceDocument>();
    $("a[href$='.pdf'], a[href$='.PDF']").each((_, el) => {
      const href = $(el).attr("href");
      const label = $(el).text().replace(/\s+/g, " ").trim();
      if (!href || !label || SLGAP_ADMIN.test(label) || SLGAP_ADMIN.test(href)) return;
      const url = encodeHref(href, base);
      docs.set(url, {
        url,
        title: label,
        format: "pdf",
        docType: "guide",
        sourceName: "DOA SL-GAP",
        language: languageFromLabel(label) ?? languageFromLabel(href),
        maxOcrPages: 80,
      });
    });
    // Farmer guides first; the 46 MB English code of practice is last.
    return [...docs.values()].sort((a, b) => Number(/farmer|guid/i.test(b.title ?? "")) - Number(/farmer|guid/i.test(a.title ?? "")));
  },
};

const DOA = "https://doa.gov.lk";

/** Crop pages read_crop_guide does not cover. Stubs ("page under construction") are skipped at load time. */
const DOA_CROP_PAGES: Record<string, string[]> = {
  banana: ["fruit-crops-banana-s", "fruit-crops-banana-e", "fruit-crops-banana-t"],
  onion: ["field-crops-bigonion-si", "field-crops-bigonion", "field-crops-bigonion-ta", "field-crops-redonion-si", "field-crops-redonion", "field-crops-redonion-ta"],
  beans: ["sinhala-hordi-crop-bean", "hordi-crop-bean", "tamil-hordi-crop-bean", "sinhala-hordi-variety-bean", "tamil-hordi-variety-bean"],
};

/** Farmer-facing RRDI rice pages: pests, diseases, weeds, fertilizer, establishment, technologies, varieties overview. */
const RRDI_KEEP = /^rrdi_(?:pests_|ricediseases_|commonricediseases|riceweeds|weed_|fertilizerrecomendation|cropestablishment|technology_(?!.*_div_)|rice_varities|paddyclinic|service_diagnosis)/;
const RRDI_SKIP = /_temp(?:-\d+)?$|_div_|_research/;

const DOA_CONTACT = /^(?:ලිපිනය|address|office address|e-?\s?mail|email address|telephone|tel|fax|දුරකථන|ෆැක්ස්|විද්‍යුත් තැපෑල|முகவரி|மின்னஞ்சல்|தொலைபேசி|தொலைநகல்)\b\s*[:：]?/iu;
const DOA_NAV = /^(?:facebook|envelope|english|தமிழ்|සිංහල|en|த|සි|e|s|t|<<.*|.*>>)$|වැඩිදුර කියවන්න|read more|மேலும் வாசிக்க/iu;
const DOA_FOOTER = /useful links|more links|ප්‍රයෝජනවත් සබැඳි|பயனுள்ள இணைப்புகள்/iu;
const DOA_STUB = /under construction|will be available soon|සැකසෙමින් පවතී|පිටුව බලන්න|view in (?:sinhala|english|tamil)|கட்டுமானத்தில்/iu;

export function languageFromSlug(slug: string): AgriLanguage {
  if (/(?:^sinhala-|[-_](?:si|s|sin|sn)(?:-\d+)?$)/.test(slug)) return "si";
  if (/(?:^tamil-|[-_](?:ta|t)(?:-\d+)?$)/.test(slug)) return "ta";
  return "en";
}

/** Drops institute address blocks and navigation tiles, and treats a page with almost no text left as a stub. */
export function cleanDoaSections(doc: ParsedAgriDocument): ParsedAgriDocument | undefined {
  const sections = doc.sections.filter((section) => !DOA_FOOTER.test(section.heading ?? "")).map((section) => ({
    ...section,
    text: section.text.split("\n").map((line) => line.trim())
      .filter((line) => line && !DOA_CONTACT.test(line) && !DOA_NAV.test(line) && !/@|\+94|\b0\d{2,3}[-\s]?\d{6,7}\b/.test(line))
      .join("\n"),
  })).filter((section) => section.text.replace(/\s/g, "").length >= 40);
  const text = sections.map((section) => section.text).join("\n");
  if (text.length < 400 || (DOA_STUB.test(text) && text.length < 1500)) return undefined;
  return { ...doc, sections };
}

async function doaPage(ctx: IngestContext, slug: string, crop: string): Promise<SourceDocument> {
  const language = languageFromSlug(slug);
  return {
    url: `${DOA}/${slug}/`,
    format: "custom",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    crop,
    language,
    async load(innerCtx) {
      const api = `${DOA}/wp-json/wp/v2/pages?slug=${encodeURIComponent(slug)}&_fields=link,title,modified,content`;
      const response = await innerCtx.crawler.fetch(api, { maxBytes: 6 * 1024 * 1024 });
      if (response.status !== 200) throw new Error(`HTTP_${response.status}`);
      const [page] = JSON.parse(response.body.toString("utf8")) as Array<{ link: string; title: { rendered: string }; modified: string; content: { rendered: string } }>;
      if (!page) return undefined;
      const html = parseHtml(page.content.rendered, page.link, { wholeDocument: true });
      const title = load(`<p>${page.title.rendered}</p>`)("p").text().trim();
      return cleanDoaSections({
        url: `${DOA}/${slug}/`,
        title: `${title} (${crop})`,
        // English slugs often hold the Sinhala text while the translation is pending.
        language: detectLanguage(html.sections.map((section) => section.text).join("\n")),
        publishedDate: page.modified.slice(0, 10),
        sections: html.sections,
        images: innerCtx.images ? html.images : [],
        quality: "ok",
        warnings: [],
      });
    },
  };
}

const doa: SourceDefinition = {
  key: "doa",
  label: "DOA crop pages (paddy, onion, beans, banana)",
  cadence: "weekly",
  async discover(ctx) {
    const docs: SourceDocument[] = [];
    for (const [crop, slugs] of Object.entries(DOA_CROP_PAGES)) {
      for (const slug of slugs) docs.push(await doaPage(ctx, slug, crop));
    }
    const rrdi: string[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const response = await ctx.crawler.fetch(`${DOA}/wp-json/wp/v2/pages?search=rrdi&per_page=100&page=${page}&_fields=slug`);
      if (response.status !== 200) break;
      const rows = JSON.parse(response.body.toString("utf8")) as Array<{ slug: string }>;
      rrdi.push(...rows.map((row) => row.slug).filter((slug) => RRDI_KEEP.test(slug) && !RRDI_SKIP.test(slug)));
      if (rows.length < 100) break;
    }
    for (const slug of [...new Set(rrdi)].sort()) docs.push(await doaPage(ctx, slug, "paddy"));
    return docs;
  },
};

const DMC = "https://www.dmc.gov.lk";
const DMC_LISTING = (type: number) => `${DMC}/index.php?option=com_dmcreports&view=reports&Itemid=273&report_type_id=${type}&lang=en`;
/** Expired warnings are kept this long so "what happened last week" still has an answer. */
const WARNING_GRACE_MS = 2 * 24 * 3600_000;

type DmcKind = "situation" | "weather" | "landslide" | "water";
const DMC_TYPES: Array<{ type: number; kind: DmcKind; keep: (title: string) => boolean; latest: number }> = [
  { type: 1, kind: "situation", keep: () => true, latest: 1 },
  { type: 2, kind: "weather", keep: (title) => !/fishermen|sea area/i.test(title), latest: 3 },
  { type: 5, kind: "landslide", keep: () => true, latest: 1 },
  { type: 6, kind: "water", keep: () => true, latest: 1 },
];

function dmcEvents(kind: DmcKind, text: string, url: string, title: string, issued: string): EventChunk[] {
  if (kind === "situation") return parseSituationReport(text, url, issued);
  if (kind === "landslide") return parseLandslideReport(text, url);
  if (kind === "water") return parseWaterLevelReport(text, url, issued);
  return parseWeatherBulletin(text, url, title, issued);
}

const disaster: SourceDefinition = {
  key: "disaster",
  label: "DMC situation reports, Met forecasts and advisories, NBRO landslide warnings, irrigation water levels",
  cadence: "disaster",
  async discover(ctx) {
    const docs: SourceDocument[] = [];
    for (const spec of DMC_TYPES) {
      const listing = await ctx.crawler.fetch(DMC_LISTING(spec.type), { maxBytes: 4 * 1024 * 1024 });
      if (listing.status !== 200) {
        ctx.log(`disaster: listing ${spec.type} returned HTTP ${listing.status}`);
        continue;
      }
      const rows = parseDmcListing(listing.body.toString("utf8"), DMC).filter((row) => spec.keep(row.title)).slice(0, spec.latest);
      for (const row of rows.reverse()) {
        const [y, m, d] = row.date.split("-").map(Number);
        const [hh, mm] = row.time.split(":").map(Number);
        const issued = slTime(y, m, d, hh, mm);
        docs.push({
          url: row.url,
          title: `${row.title} ${row.date} ${row.time}`,
          format: "custom",
          docType: "disaster_warning",
          sourceName: spec.kind === "landslide" ? "NBRO via DMC" : spec.kind === "water" ? "Irrigation Department via DMC" : spec.kind === "weather" ? "Department of Meteorology via DMC" : "Disaster Management Centre",
          crop: null,
          language: "en",
          publishedDate: row.date,
          async load(innerCtx, workDir) {
            const pdf = await innerCtx.crawler.fetch(row.url, { maxBytes: 15 * 1024 * 1024 });
            if (pdf.status !== 200) throw new Error(`HTTP_${pdf.status}`);
            const path = join(workDir, "bulletin.pdf");
            await writeFile(path, pdf.body);
            const text = await runTool("pdftotext", ["-layout", path, "-"]);
            const cutoff = Date.now() - WARNING_GRACE_MS;
            return dmcEvents(spec.kind, text, row.url, row.title, issued)
              .filter((event) => !event.metadata.valid_until || Date.parse(event.metadata.valid_until) >= cutoff);
          },
        });
      }
    }
    return docs;
  },
};

const HARTI = "https://www.harti.gov.lk/";
const HARTI_CATEGORIES: Array<{ category: string; tab: string; language?: AgriLanguage }> = [
  { category: "research_reports_sinhala", tab: "sinhala", language: "si" },
  { category: "policy_briefs", tab: "english" },
  { category: "research_reports", tab: "english" },
];
/** Older reports are already in the document_chunks archive that search_rag falls back to. */
const HARTI_FROM_YEAR = 2023;

export function parseHartiListing(html: string): Array<{ title: string; author: string; year: number; number: string; url: string }> {
  const $ = load(html);
  const rows: Array<{ title: string; author: string; year: number; number: string; url: string }> = [];
  $("tr").each((_, tr) => {
    const href = $(tr).find("a[href$='.pdf']").attr("href");
    const cells = $(tr).find("td").map((__, td) => $(td).text().replace(/\s+/g, " ").trim()).get();
    if (!href || cells.length < 5) return;
    const year = Number(cells.find((cell) => /^(?:19|20)\d{2}$/.test(cell)));
    rows.push({ title: cells[1], author: cells[2], year, number: cells[4] ?? "", url: encodeHref(href, HARTI) });
  });
  return rows;
}

const harti: SourceDefinition = {
  key: "harti",
  label: "HARTI research reports and policy briefs",
  cadence: "weekly",
  filtersSince: true,
  async discover(ctx) {
    const sinceYear = Math.max(HARTI_FROM_YEAR, ctx.since ? Number(ctx.since.slice(0, 4)) : 0);
    const docs = new Map<string, SourceDocument>();
    for (const spec of HARTI_CATEGORIES) {
      for (let page = 1; page <= 10; page += 1) {
        const { html } = await fetchHtml(ctx, `${HARTI}publications.php?category=${spec.category}&publish_year=&author=&page=${page}&tab=${spec.tab}`);
        const rows = parseHartiListing(html);
        for (const row of rows.filter((item) => item.year >= sinceYear)) {
          docs.set(row.url, {
            url: row.url,
            title: `${row.title} (HARTI ${row.number || row.year})`,
            format: "pdf",
            docType: "research",
            sourceName: "HARTI",
            language: spec.language,
            publishedDate: `${row.year}-01-01`,
            maxPages: 24,
            maxOcrPages: 20,
          });
        }
        if (!rows.length || rows.every((item) => item.year < sinceYear)) break;
      }
    }
    return [...docs.values()];
  },
};

const YOUTUBE_TERMS = ["කුඹුරු වගා", "පළිබෝධ පාලනය", "කාබනික වගා", "මිරිස් වගා"];
/** Long videos cost too many model tokens to transcribe; farmer how-to videos are usually short. */
const YOUTUBE_MAX_SECONDS = 20 * 60;

const youtube: SourceDefinition = {
  key: "youtube",
  label: "Sinhala YouTube agriculture videos (captioned)",
  cadence: "weekly",
  async discover(ctx) {
    if (!config.youtubeApiKey) {
      ctx.log("youtube: YOUTUBE_API_KEY is not set; skipped (youtube.com robots.txt disallows scraping search and captions)");
      return [];
    }
    const transcribeKey = config.geminiApiKey;
    const videos = await searchYoutube(config.youtubeApiKey, YOUTUBE_TERMS, { perTerm: 10, publishedAfter: ctx.since });
    return videos
      .filter((video) => video.hasCaptions && video.durationSeconds > 60 && video.durationSeconds <= YOUTUBE_MAX_SECONDS)
      .map((video): SourceDocument => ({
        url: video.url,
        title: video.title,
        format: "custom",
        docType: "video_transcript",
        sourceName: `YouTube – ${video.channel}`,
        publishedDate: video.publishedAt.slice(0, 10),
        async load() {
          if (!transcribeKey) throw new Error("GEMINI_API_KEY is required to transcribe videos");
          return transcribeYoutube(video, transcribeKey, config.youtubeTranscribeModel);
        },
      }));
  },
};

export const SOURCES: SourceDefinition[] = [slgap, doa, disaster, harti, youtube];

export function findSource(key: string): SourceDefinition | undefined {
  return SOURCES.find((source) => source.key === key);
}
