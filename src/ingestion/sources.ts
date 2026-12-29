import { load } from "cheerio";
import { parseHtml } from "./parsers/html.js";
import { detectLanguage, parsePdf } from "./parsers/pdf.js";
import { detectCrop } from "./crops.js";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { runTool } from "./parsers/ocr.js";
import { parseDmcListing, parseLandslideReport, parseSituationReport, parseWaterLevelReport, parseWeatherBulletin, slTime } from "./parsers/disaster.js";
import type { EventChunk } from "./types.js";
import { config } from "../config/index.js";
import { CULTIVATION_TITLE, DOA_KRUSHI_TV_CHANNEL_ID, OFFICIAL_YOUTUBE_CHANNELS, preferOfficialChannels, searchYoutube, transcribeYoutube, youtubeSkipReason } from "./parsers/youtube.js";
import { discoverCic, discoverInstituteGuides, discoverLankem, nieTeacherGuides } from "./institutes.js";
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
    docs.push(...APPROVED_GUIDE_PDFS);
    return docs;
  },
};

/** Reviewed DOA and NSF PDFs. No public 2019 fertilizer-recommendations PDF was found; the RRDI page is HTML with no file link. */
const APPROVED_GUIDE_PDFS: SourceDocument[] = [
  {
    url: "https://doa.gov.lk/wp-content/uploads/2020/05/Paddy-disease-1.pdf",
    title: "Paddy diseases",
    format: "pdf",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    crop: "paddy",
    maxPages: 40,
    maxOcrPages: 20,
  },
  {
    url: "https://doa.gov.lk/wp-content/uploads/2021/01/3.-pest_Risk_Analysis.pdf",
    title: "Pest risk analysis",
    format: "pdf",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    maxPages: 40,
    maxOcrPages: 20,
  },
  {
    url: "https://dl.nsf.gov.lk/server/api/core/bitstreams/0e1c7f22-93e4-41da-a8a8-6dbbc238348a/content",
    title: "Integrated Pest Management of food crops",
    format: "pdf",
    docType: "research",
    sourceName: "National Science Foundation of Sri Lanka",
    language: "en",
    maxPages: 24,
    maxOcrPages: 20,
  },
  {
    url: "https://doa.gov.lk/wp-content/uploads/2019/12/technoguide-book.pdf",
    title: "DOA techno guide (2019)",
    format: "pdf",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    language: "si",
    maxPages: 140,
    maxOcrPages: 20,
  },
  {
    url: "https://doa.gov.lk/wp-content/uploads/2020/01/VegetableBook-2-2018.pdf",
    title: "Vegetable cultivation (2018)",
    format: "pdf",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    language: "si",
    maxPages: 140,
    maxOcrPages: 50,
  },
  {
    url: "https://doa.gov.lk/wp-content/uploads/2020/05/Wet-zone-Leaflet.pdf",
    title: "Crops suited to the wet and intermediate zones",
    format: "pdf",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    language: "si",
    maxPages: 8,
    maxOcrPages: 4,
  },
  {
    url: "https://doa.gov.lk/wp-content/uploads/2020/05/Agtech_book.pdf",
    title: "Agricultural technology information sheets",
    format: "pdf",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    language: "si",
    maxPages: 200,
    maxOcrPages: 20,
  },
  {
    url: "https://doa.gov.lk/wp-content/uploads/2020/06/Ratakaju.pdf",
    title: "Groundnut cultivation",
    format: "pdf",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    crop: "groundnut",
    language: "si",
    maxPages: 4,
    maxOcrPages: 4,
  },
  {
    url: "https://doa.gov.lk/wp-content/uploads/2020/06/IPM_vegetable_Sinhala.pdf",
    title: "Integrated pest management for vegetable cultivation",
    format: "pdf",
    docType: "guide",
    sourceName: "Department of Agriculture Sri Lanka",
    language: "si",
    maxPages: 160,
    maxOcrPages: 160,
  },
];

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
    for (const pinned of HARTI_PINNED_REPORTS) docs.set(pinned.url, pinned);
    return [...docs.values()];
  },
};

/** Older reports kept for the next successful HARTI crawl after the expired certificate is renewed. */
const HARTI_PINNED_REPORTS: SourceDocument[] = [
  {
    url: "https://www.harti.gov.lk/assets/pdf/publications/1/report_175.pdf",
    title: "HARTI research report 175",
    format: "pdf",
    docType: "research",
    sourceName: "HARTI",
    maxPages: 24,
    maxOcrPages: 20,
  },
  {
    url: "https://www.harti.gov.lk/assets/pdf/publications/1/report_226.pdf",
    title: "HARTI research report 226",
    format: "pdf",
    docType: "research",
    sourceName: "HARTI",
    maxPages: 24,
    maxOcrPages: 20,
  },
];

const YOUTUBE_TERMS = [
  "කුඹුරු වගා", "පළිබෝධ පාලනය", "කාබනික වගා", "මිරිස් වගා",
  "පොල් වගාව", "කෙසෙල් වගා", "වී වගා", "DOA Sri Lanka", "කෘෂිකර්ම උපදේශන",
];
/** Batch 3 cultivation searches. Bare පොල් returns recipes; කෝමාරිකා is aloe, not cabbage. */
export const YOUTUBE_BATCH3_TERMS = ["ගෝවා වගාව", "පොල් වගාව", "තේ වගාව", "කුඹුරු වගාව", "කුරුඳු වගාව"];
/** Corpus Sinhala for snake gourd is පතෝල. වැල් දොඩම් is passion fruit. English terms fill gaps the Sinhala search misses. */
export const YOUTUBE_BATCH4_TERMS = [
  "බතල වගාව", "බීට් වගාව", "පතෝල වගාව", "සෝයා වගාව",
  "sweet potato cultivation", "beetroot cultivation", "snake gourd cultivation", "soybean cultivation",
];
const YOUTUBE_BATCH4_CROPS = ["sweet_potato", "beetroot", "snake_gourd", "soybean"] as const;
/** Gap-crop titles often say grow, plant, වවමු rather than වගා. */
const BATCH4_TITLE = /වගා|ගොවි|කෘෂි|පැළ|පැල|තවාන|පළිබෝධ|පොහොර|වවමු|වවන|වවන්න|\b(?:cultivat\w*|grow\w*|plant\w*|nursery|pest|fertili[sz]\w*|harvest\w*)\b/i;
const YOUTUBE_RUN_CAP = 50;
const YOUTUBE_BATCH3_CAP = 30;
/** Extra candidates, because some captioned videos still return no usable transcript. */
const YOUTUBE_BATCH4_CAP = 40;

/** Keep each gap crop represented before filling the remaining slots. */
function takeBatch4<T extends { title: string; description: string }>(videos: T[], cap: number): T[] {
  const buckets = new Map<string, T[]>(YOUTUBE_BATCH4_CROPS.map((crop) => [crop, []]));
  for (const video of videos) {
    const crop = detectCrop(video.title) ?? detectCrop(video.description.replace(/https?:\/\/\S+|#\S+/g, " "));
    if (crop && buckets.has(crop)) buckets.get(crop)!.push(video);
  }
  const selected: T[] = [];
  const perCrop = Math.max(1, Math.ceil(cap / YOUTUBE_BATCH4_CROPS.length));
  for (const crop of YOUTUBE_BATCH4_CROPS) selected.push(...(buckets.get(crop) ?? []).slice(0, perCrop));
  for (const crop of YOUTUBE_BATCH4_CROPS) {
    for (const video of buckets.get(crop) ?? []) {
      if (selected.length >= cap) return selected.slice(0, cap);
      if (!selected.includes(video)) selected.push(video);
    }
  }
  return selected.slice(0, cap);
}

const youtube: SourceDefinition = {
  key: "youtube",
  label: "Sinhala YouTube agriculture videos (captioned)",
  cadence: "weekly",
  filtersSince: true,
  async discover(ctx) {
    if (!config.youtubeApiKey?.trim()) throw new Error("YOUTUBE_API_KEY is missing");
    // Transcription spends ingestion quota, so it must never fall back to the live query key.
    const transcribeKey = config.agriIngestEmbeddingApiKey?.trim();
    if (!transcribeKey) throw new Error("AGRI_INGEST_EMBEDDING_API_KEY is required to transcribe public videos");
    const batch3 = ctx.youtubeBatch === 3;
    const batch4 = ctx.youtubeBatch === 4;
    const filtered = batch3 || batch4;
    const terms = batch4 ? YOUTUBE_BATCH4_TERMS : batch3 ? YOUTUBE_BATCH3_TERMS : YOUTUBE_TERMS;
    const cap = batch4 ? YOUTUBE_BATCH4_CAP : batch3 ? YOUTUBE_BATCH3_CAP : YOUTUBE_RUN_CAP;
    const videos = await searchYoutube(config.youtubeApiKey, terms, {
      perTerm: batch4 ? 10 : batch3 ? 8 : 10,
      // A gap-crop fill needs older videos; the weekly since-window would hide them.
      publishedAfter: batch4 ? undefined : ctx.since,
      channelId: filtered ? undefined : DOA_KRUSHI_TV_CHANNEL_ID,
      // Batch 4 searches the gap-crop terms only. A channel-wide pass would fill the cap with other crops.
      channelIds: batch3 ? OFFICIAL_YOUTUBE_CHANNELS : undefined,
    });
    if (batch3) ctx.log(`youtube: batch 3 terms ${YOUTUBE_BATCH3_TERMS.join(", ")}; channels ${OFFICIAL_YOUTUBE_CHANNELS.join(", ")}`);
    if (batch4) ctx.log(`youtube: batch 4 terms ${YOUTUBE_BATCH4_TERMS.join(", ")}`);
    const usable = videos.filter((video) => {
      const crop = detectCrop(video.title) ?? detectCrop(video.description.replace(/https?:\/\/\S+|#\S+/g, " "));
      const skip = youtubeSkipReason(video);
      const reason = batch4
        ? ((!BATCH4_TITLE.test(video.title) ? "no cultivation topic in title" : undefined)
          ?? (/\bsprouts?\b|콩나물|豆芽/i.test(video.title) ? "sprout title" : undefined)
          ?? (!(YOUTUBE_BATCH4_CROPS as readonly string[]).includes(crop ?? "") ? "crop outside batch 4" : undefined)
          ?? (skip && skip !== "no agriculture topic in title" ? skip : undefined))
        : skip ?? (batch3 && !CULTIVATION_TITLE.test(video.title) ? "no cultivation topic in title" : undefined);
      if (reason) ctx.log(`youtube: skipped ${video.id} — ${reason}`);
      return !reason;
    });
    const ranked = preferOfficialChannels(usable).filter((video) => !ctx.onlyUrl || video.url === ctx.onlyUrl);
    const selected = batch4 ? takeBatch4(ranked, Math.min(ctx.limit ?? cap, cap)) : ranked.slice(0, Math.min(ctx.limit ?? cap, cap));
    ctx.log(`youtube: found ${videos.length}, rejected ${videos.length - usable.length}, eligible ${usable.length}, selected ${selected.length}`);
    if (batch4) {
      for (const video of selected) {
        const crop = detectCrop(video.title) ?? detectCrop(video.description.replace(/https?:\/\/\S+|#\S+/g, " "));
        ctx.log(`youtube: selected ${crop ?? "untagged"} — ${video.title}`);
      }
    }
    return selected.map((video): SourceDocument => ({
      url: video.url,
      title: video.title,
      format: "custom",
      docType: "video_transcript",
      sourceName: `YouTube – ${video.channel}`,
      publishedDate: video.publishedAt.slice(0, 10),
      crop: /මුකුනුවැන්න|mukunuwenna/i.test(video.title) ? "mukunuwenna" :
        detectCrop(video.title) ?? detectCrop(video.description.replace(/https?:\/\/\S+|#\S+/g, " ")),
      async load() {
        const transcript = await transcribeYoutube(video, transcribeKey, config.youtubeTranscribeModel);
        ctx.log(`youtube: ${video.id} — ${transcript ? `transcript fetched (${transcript.language})` : "no usable transcript"}`);
        return transcript;
      },
    }));
  },
};

const EDUPUB = "http://www.edupub.gov.lk/";
const TEXTBOOK_SUBJECT = /කෘෂි|விவசாய|agricultur/i;
const TEXTBOOK_SETS: Array<{ grade: string; language: string; view: string; lang: AgriLanguage }> = [
  { grade: "10", language: "2", view: " Sinhala", lang: "si" },
  { grade: "11", language: "2", view: " Sinhala", lang: "si" },
  { grade: "10", language: "3", view: " Tamil", lang: "ta" },
  { grade: "11", language: "3", view: " Tamil", lang: "ta" },
];

/** Educational Publications Department: book and chapter lists sit behind two POST forms. Grade 12/13 agriculture is not published there. */
const textbooks: SourceDefinition = {
  key: "textbooks",
  label: "Grade 10-11 Agriculture and Food Technology textbooks (Educational Publications Department)",
  cadence: "weekly",
  async discover(ctx) {
    const docs = new Map<string, SourceDocument>();
    for (const set of TEXTBOOK_SETS) {
      const list = await ctx.crawler.fetch(`${EDUPUB}SelectSyllabuss.php`, { form: { BookLanguage: set.language, BookGrade: set.grade } });
      if (list.status !== 200) continue;
      const $ = load(list.body.toString("utf8"));
      const books = $("a.SelectSyllabuss").map((_, el) => ({ id: $(el).attr("bookid") ?? "", name: ($(el).attr("bookname") ?? "").replace(/\s+/g, " ").trim() })).get()
        .filter((book) => book.id && TEXTBOOK_SUBJECT.test(book.name));
      for (const book of books) {
        const chapters = await ctx.crawler.fetch(`${EDUPUB}SelectChapter.php`, { form: { bookId: book.id, BookGrade: set.grade, BookLanguageView: set.view, bookName: book.name } });
        if (chapters.status !== 200) continue;
        const $c = load(chapters.body.toString("utf8"));
        const name = book.name.replace(/\s*-\s*(?:නව විෂය නිර්දේශය|\d{4}\s*புதிய பாடத்திட்டம்).*$/u, "").trim();
        $c("a.SelectChapter[href$='.pdf']").each((_, el) => {
          const url = encodeHref($c(el).attr("href") ?? "", EDUPUB);
          const part = $c(el).text().replace(/\s+/g, " ").trim();
          docs.set(url, {
            url,
            title: `${name} – Grade ${set.grade}${part && part !== name ? ` – ${part}` : ""}`,
            format: "pdf",
            docType: "textbook",
            sourceName: "Educational Publications Department",
            crop: null,
            language: set.lang,
            resumable: true,
            maxOcrPages: 40,
          });
        });
      }
    }
    return [...docs.values()];
  },
};

interface WpPage { link: string; slug: string; modified: string; title: { rendered: string }; content: { rendered: string } }

/** Some WordPress installs print PHP warnings after the JSON body. */
export function parseWpJson<T>(body: string): T {
  const start = body.trimStart();
  if (!/^[[{]/.test(start)) throw new Error(`WP_JSON_INVALID: ${start.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 160)}`);
  try {
    return JSON.parse(start) as T;
  } catch (error) {
    const cut = start.search(/\s*<br\s*\/?>\s*<b>|\s*<b>(?:Warning|Notice|Deprecated|Fatal error)/);
    if (cut > 0) return JSON.parse(start.slice(0, cut)) as T;
    throw error;
  }
}

function wpTitle(rendered: string): string {
  return load(`<p>${rendered}</p>`)("p").text().replace(/\s+/g, " ").trim();
}

const SAFE = "https://safe.doa.gov.lk/";
/** Record-keeping forms, video lists and the project plan carry no field advice. */
const SAFE_SKIP = /^(?:format-0\d|video|comprehensive-action-plan|posters|pictorial-cards|home|sample-page)/;

/** The cabbage pest pages are the only ones without the crop in their slug; the crop page is a flipbook. */
const SAFE_CABBAGE_PESTS = /^(?:downey-mildew|head-rot|black-rot|ring-spot|club-root|root-maggot|aphids|cutworm|semilooper|diamond-?back-moth)(?:-|$)/;

function pdfLanguage(file: string): AgriLanguage | undefined {
  if (/sinhala|[-_\s]sin\b/i.test(file)) return "si";
  if (/tamil|[-_\s]ta\b/i.test(file)) return "ta";
  if (/english/i.test(file)) return "en";
  return undefined;
}

/** DOA–JICA SAFE project: pest pages per crop and pesticide/fertilizer safety. Pretty permalinks 404, so pages come from ?rest_route. */
const safe: SourceDefinition = {
  key: "safe",
  label: "DOA–JICA SAFE project (safe pesticide and fertilizer use)",
  cadence: "weekly",
  async discover(ctx) {
    const pages: WpPage[] = [];
    // Rendering 100 Elementor pages exceeds the server's 30 s PHP limit.
    for (let page = 1; page <= 20; page += 1) {
      const response = await ctx.crawler.fetch(`${SAFE}?rest_route=/wp/v2/pages&per_page=20&page=${page}&_fields=link,slug,modified,title,content`, { maxBytes: 20 * 1024 * 1024 });
      if (response.status !== 200) break;
      const rows = parseWpJson<WpPage[]>(response.body.toString("utf8"));
      pages.push(...rows);
      if (rows.length < 20) break;
    }
    const cropOf = (page: WpPage, ...texts: string[]): string | null =>
      detectCrop(...texts, page.slug.replace(/[-_]/g, " "), wpTitle(page.title.rendered)) ?? (SAFE_CABBAGE_PESTS.test(page.slug) ? "cabbage" : null);
    const docs = new Map<string, SourceDocument>();
    for (const page of pages) {
      if (SAFE_SKIP.test(page.slug)) continue;
      const title = wpTitle(page.title.rendered);
      const parsed = parseHtml(page.content.rendered, page.link, { wholeDocument: true });
      const text = parsed.sections.map((section) => section.text).join("\n");
      if (text.replace(/\s/g, "").length >= 200) {
        docs.set(page.link, {
          url: page.link,
          title,
          format: "custom",
          docType: "guide",
          sourceName: "DOA–JICA SAFE project",
          crop: cropOf(page),
          publishedDate: page.modified.slice(0, 10),
          async load(innerCtx) {
            return {
              url: page.link,
              title,
              language: detectLanguage(text),
              publishedDate: page.modified.slice(0, 10),
              sections: parsed.sections,
              images: innerCtx.images ? parsed.images : [],
              quality: "ok",
              warnings: [],
            };
          },
        });
      }
      const $ = load(page.content.rendered);
      $("a[href$='.pdf']").each((_, el) => {
        const href = encodeHref($(el).attr("href") ?? "", SAFE);
        if (docs.has(href) || !href.startsWith(SAFE)) return;
        const file = decodeURIComponent(href.split("/").pop() ?? "").replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").replace(/\bcompressed\b/i, "").trim();
        docs.set(href, {
          url: href,
          title: `${title} – ${file}`,
          format: "pdf",
          docType: "guide",
          sourceName: "DOA–JICA SAFE project",
          crop: cropOf(page, file),
          language: pdfLanguage(file),
          publishedDate: page.modified.slice(0, 10),
          maxPages: 60,
          maxOcrPages: 40,
          // Scanned SAFE sheets OOM-kill pdftoppm on the 1 GB VM. Leave them pending_ocr.
          ocr: false,
        });
      });
    }
    return [...docs.values()];
  },
};

const HAYLEYS = "https://www.hayleysagriculture.com";
/** Crop how-to pages and farmer guides; machinery, locations and sales pages are skipped. */
const HAYLEYS_KEEP = /\/(?:crop-solutions|farmer-guides)\//;

/** Product and pest guidance from Hayleys Agriculture. REST content is raw page-builder shortcode, so the rendered page is parsed instead. */
const hayleys: SourceDefinition = {
  key: "hayleys",
  label: "Hayleys Agriculture crop solutions and farmer guides",
  cadence: "weekly",
  async discover(ctx) {
    const links = new Map<string, { title: string; modified: string }>();
    for (const type of ["farmer-guides", "pages"]) {
      for (let page = 1; page <= 5; page += 1) {
        const response = await ctx.crawler.fetch(`${HAYLEYS}/wp-json/wp/v2/${type}?per_page=100&page=${page}&_fields=link,title,modified`);
        if (response.status !== 200) break;
        const rows = parseWpJson<Array<Pick<WpPage, "link" | "title" | "modified">>>(response.body.toString("utf8"));
        for (const row of rows) if (HAYLEYS_KEEP.test(row.link)) links.set(row.link, { title: wpTitle(row.title.rendered), modified: row.modified });
        if (rows.length < 100) break;
      }
    }
    return [...links.entries()].map(([url, row]): SourceDocument => ({
      url,
      title: row.title,
      format: "html",
      docType: "product_guide",
      sourceName: "Hayleys Agriculture",
      language: "en",
      publishedDate: row.modified.slice(0, 10),
    }));
  },
};

const cic: SourceDefinition = {
  key: "cic",
  label: "CIC Holdings agribusiness (crop protection, nutrition, seeds)",
  cadence: "weekly",
  discover: discoverCic,
};

const instituteGuides: SourceDefinition = {
  key: "institute-guides",
  label: "Crop research institute advisory circulars and extension pages",
  cadence: "weekly",
  discover: discoverInstituteGuides,
};

const lankem: SourceDefinition = {
  key: "lankem",
  label: "Lankem Agro crop protection, seeds and home garden",
  cadence: "weekly",
  discover: discoverLankem,
};

const nie: SourceDefinition = {
  key: "nie",
  label: "NIE Grade 12/13 Agricultural Science teachers' guides",
  cadence: "weekly",
  async discover() {
    return nieTeacherGuides();
  },
};

const FAO_COUNTRY = ["https://www.fao.org/srilanka/en/", "https://www.fao.org/srilanka/resources/publications/en/"];
/** Funding appeals, programme frameworks and urban food-waste studies are not farming advice. */
const FAO_SKIP = /urgent call|country programming framework|food waste/i;

/**
 * OpenKnowledge publishes citation_pdf_url as /bitstreams/<uuid>/download.
 * That path now returns the HTML repository shell. The file itself is the
 * robots-allowed bitstream content URL.
 */
export function faoPdfUrl(citation: string | undefined): string | undefined {
  if (!citation?.trim()) return undefined;
  const absolute = citation.trim().replace(/^http:/, "https:");
  const bitstream = absolute.match(/openknowledge\.fao\.org\/bitstreams\/([0-9a-f-]{36})\/download/i);
  if (bitstream) return `https://openknowledge.fao.org/server/api/core/bitstreams/${bitstream[1]}/content`;
  return absolute.startsWith("https://openknowledge.fao.org/") ? absolute : undefined;
}

/** FAO Sri Lanka publications. Item pages are HTML; the PDF is the bitstream content URL. */
const fao: SourceDefinition = {
  key: "fao",
  label: "FAO Sri Lanka publications",
  cadence: "weekly",
  async discover(ctx) {
    const items = new Map<string, string>();
    for (const page of FAO_COUNTRY) {
      const { html } = await fetchHtml(ctx, page);
      const $ = load(html);
      $("a[href*='openknowledge.fao.org/']").each((_, el) => {
        const href = ($(el).attr("href") ?? "").replace(/^http:\/\/https:\/\//, "https://");
        const title = $(el).text().replace(/\s+/g, " ").trim();
        if (/\/(?:handle|items)\//.test(href) && title && !FAO_SKIP.test(title)) items.set(href, title);
      });
    }
    return [...items.entries()].map(([url, title]): SourceDocument => ({
      url,
      title,
      format: "custom",
      docType: "research",
      sourceName: "FAO Sri Lanka",
      language: "en",
      maxPages: 16,
      async load(innerCtx, workDir) {
        const { html } = await fetchHtml(innerCtx, url);
        const $ = load(html);
        const pdfUrl = faoPdfUrl($("meta[name='citation_pdf_url']").attr("content"));
        if (!pdfUrl) return undefined;
        const year = $("meta[name='citation_publication_date']").attr("content")?.match(/\d{4}/)?.[0];
        const pdf = await innerCtx.crawler.download(pdfUrl, { maxBytes: 40 * 1024 * 1024 });
        if (pdf.status !== 200) throw new Error(`HTTP_${pdf.status}`);
        if (pdf.body.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("FAO_NOT_PDF");
        const parsed = await parsePdf(pdf.body, url, { workDir, title, language: "en", ocr: innerCtx.ocr, images: innerCtx.images, maxPages: 16, maxOcrPages: 10 });
        return { ...parsed, publishedDate: year ? `${year}-01-01` : parsed.publishedDate };
      },
    }));
  },
};

export const SOURCES: SourceDefinition[] = [slgap, doa, disaster, harti, textbooks, nie, safe, hayleys, cic, lankem, instituteGuides, fao, youtube];

export function findSource(key: string): SourceDefinition | undefined {
  return SOURCES.find((source) => source.key === key);
}
