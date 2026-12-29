import { load } from "cheerio";
import { detectCrop } from "./crops.js";
import type { IngestContext, SourceDocument } from "./pipeline.js";
import type { AgriLanguage } from "./types.js";

/** Forms, tenders, annual reports, newsletters and monthly statistical returns are not field advice. */
export const INSTITUTE_SKIP = /tender|vacanc|recruit|citizen|application|format for|request of|requesting |progress of|details of cow|returning of|annual[\s_-]?report|admin-report|annual[\s_-]?review|journal|newsletter|puwath|mou\b|agreement|price list|procurement|statistical|stat_book|key[\s-]?statistics|ten year|record[\s_-]?books?|cladding|curtain|concreting|sanskaraka|redirect_to|act no|regulation|checklist|registration|bulletin|bulleting|bulietin|buletin|buetin|monthly[\s_]?report|monthly[\s_]?return|monthlyreturn|poultry[\s_]?bull|outlook|out[\s-]?look|forecast|forcast|epidemiolog|dairy[\s_-]?bull|d_bul_|stat[\s_-]?bul|live[\s_-]?stat|action-plan|human-resource|\/SL-[\d-]+\.pdf|\/20\d\d-(?:january|february|march|april|may|june|july|august|september|october|november|december|decembar|novembar)\.pdf|\/20\d\d_(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|(january|february|march|april|may|june|july|august|september|october|november|december)[_-]?\d{2,4}|\d{4}(?:january|february|march|april|may|june|july|august|september|october|november|december)|(?:january|february|march|april|may|june|july|august|september|october|november|december)[_-]\d|\/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[_-]?\d{2,4}\.pdf|\/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[_-]\d+\.pdf|\/\d{2,4}[_-]?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\.pdf|\/(?:january|february|march|april|may|june|july|august|september|october|november|december)\.pdf|\/PB[_-]?december\.pdf|\/CPP(?:path)?-|\/CRM-\d|full-report|\/AR-20\d\d|\/ar[_-]?\d{4}|report-on-|maturity-pattern|payment-inspection|food_security|\/technicalbooks\/|cinnamonpests/i;

/** Numbered DAPH circulars such as 6-2005.pdf are scans of livestock advice. */
export const DAPH_CIRCULAR = /\/\d-\d{4}(?:\([^)]+\))?(?:\.*)?\.pdf$/i;
export const DAPH_PDF = /circular|guideline|criteria|breed|goat|cattle|dairy|livestock|manual|leaflet|transport|things[_ ]to[_ ]do|කළ යුතු|පශු|එළු|ගව/i;

const PER_HOST = 48;
/** Production VM TCP to 43.224.126.115 times out. Crawl these hosts only from the ingest workstation. */
export const LOCAL_ONLY_INSTITUTE_HOSTS = new Set(["dea.gov.lk", "daph.gov.lk"]);

export function instituteHostEnabled(host: string, localHosts = process.env.AGRI_INGEST_LOCAL_HOSTS === "true"): boolean {
  return localHosts || !LOCAL_ONLY_INSTITUTE_HOSTS.has(host);
}

export function languageFromInstituteUrl(url: string, label = ""): AgriLanguage | undefined {
  const text = `${url} ${label}`;
  if (/\/ta\/|\/tamil|tamil|[-_]t(?:a|m)(?:\.|\/|$)|தமிழ்/i.test(text) && !/sinhala|සිංහල/i.test(text)) return "ta";
  if (/\/si\/|\/sinhala|sinhala|සිංහල|[-_]s(?:i|n|inhala)?(?:\.|\/|$)|[0-9]s[_-]|[\u0D80-\u0DFF]/i.test(text)) return "si";
  if (/\/en\/|english/i.test(text)) return "en";
  return undefined;
}

function sinhalaRank(doc: SourceDocument): number {
  if (doc.language === "si") return 0;
  if (doc.language === "ta") return 2;
  if (doc.language === "en") return 3;
  return 1;
}

async function fetchHtml(ctx: IngestContext, url: string): Promise<{ html: string; finalUrl: string } | undefined> {
  try {
    const page = await ctx.crawler.fetch(url, { maxBytes: 8 * 1024 * 1024, timeoutMs: url.includes("dea.gov.lk") || url.includes("daph.gov.lk") ? 60_000 : undefined });
    if (page.status !== 200) {
      ctx.log(`institute-guides: ${url} HTTP_${page.status}`);
      return undefined;
    }
    return { html: page.body.toString("utf8"), finalUrl: page.finalUrl };
  } catch (error) {
    ctx.log(`institute-guides: ${url} ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`);
    return undefined;
  }
}

function encodeHref(href: string, base: string): string | undefined {
  try {
    const absolute = new URL(href.trim(), base);
    if (!/^https?:$/.test(absolute.protocol)) return undefined;
    absolute.hash = "";
    return absolute.toString();
  } catch {
    return undefined;
  }
}

interface Listing {
  host: string;
  sourceName: string;
  crop?: string | null;
  pages: string[];
  keep: RegExp;
  htmlKeep?: RegExp;
  extraHosts?: string[];
  /** Fetch discovered HTML item pages and keep PDFs they embed. */
  followHtml?: boolean;
  /** When set, a PDF is kept only if its label or URL matches. Opaque advisory filenames stay allowed without it. */
  pdfMatch?: RegExp;
}

function hostAllowed(url: string, listing: Listing): boolean {
  const host = new URL(url).hostname.replace(/^www\./, "");
  return host === listing.host || Boolean(listing.extraHosts?.includes(host));
}

/** Next.js publication pages embed the file URL in the HTML instead of an anchor. */
export function pdfUrlsInHtml(html: string, base: string): string[] {
  const urls = new Set<string>();
  for (const match of html.matchAll(/https?:\/\/[^"'\\\s>]+\.pdf/gi)) {
    const encoded = encodeHref(match[0].replace(/\\+$/, ""), base);
    if (encoded) urls.add(encoded);
  }
  return [...urls];
}

const LISTINGS: Listing[] = [
  {
    host: "tri.lk",
    sourceName: "Tea Research Institute",
    crop: "tea",
    pages: [
      "https://tri.lk/si/advisory-circulars/",
      "https://tri.lk/advisory-circulars/",
      "https://tri.lk/tri-advisory-circulars/",
      "https://tri.lk/research-based-recommendations/",
      "https://tri.lk/si/",
    ],
    keep: /advisory|circular|recommend|extension|cultivat|tea|තේ/i,
    htmlKeep: /advisory|recommend|circular/i,
  },
  {
    host: "cri.gov.lk",
    sourceName: "Coconut Research Institute",
    crop: "coconut",
    pages: [
      "https://cri.gov.lk/advisory-circulars",
      "https://cri.gov.lk/publication-and-media-materials",
      "https://cri.gov.lk/other-publications",
      "https://cri.gov.lk/coconut-cultivation-program-2",
      "https://cri.gov.lk/kapruka-potha",
    ],
    keep: /advisory|circular|cultivat|coconut|cocos|guideline|publication|පොල්/i,
    htmlKeep: /cultivat|advisory|circular|kapruka/i,
  },
  {
    host: "rrisl.gov.lk",
    sourceName: "Rubber Research Institute",
    crop: "rubber",
    pages: [
      "https://www.rrisl.gov.lk/e-Library-Publications",
      "https://www.rrisl.gov.lk/e-Library-Publications?category=advisory-circulars",
      "https://www.rrisl.gov.lk/e-Library-Publications/hand-book-volume-1-agronomy",
      "https://www.rrisl.gov.lk/e-Library-Publications/hand-book-volume-2-technology",
      "https://www.rrisl.gov.lk/e-Library-Publications/frequently-asked-questions-in-rubber-agronomy",
      "https://www.rrisl.gov.lk/e-Library-Publications/fertilizer-for-rubber",
      "https://www.rrisl.gov.lk/e-Library-Publications/production-of-budded-plants",
      "https://www.rrisl.gov.lk/e-Library-Publications/nature-safe-fertilizers-for-rubber-plantations",
    ],
    keep: /hand-?book|faq|fertilizer|budded|agronomy|rubber|extension|advisory/i,
    htmlKeep: /hand-?book|faq|fertilizer|budded|agronomy|advisory|circular|elibrary|e-library/i,
    extraHosts: ["rrisl-backend.77.42.26.240.sslip.io"],
    followHtml: true,
  },
  {
    host: "sugarres.lk",
    sourceName: "Sugarcane Research Institute",
    crop: "sugarcane",
    pages: [
      "https://sugarres.lk/advisory-publications",
      "https://sugarres.lk/technology-transfer/advisory-publications",
      "https://sugarres.lk/information/publications/publications-crop-protection-2",
      "https://sugarres.lk/information/publications/publications-crop-resource-management",
      "https://sugarres.lk/information/publications/publications-crop-improvement",
    ],
    keep: /advisory|information|seedcane|cultivat|crop|sugar|fertilizer|pest|disease|crm-/i,
  },
  {
    host: "dea.gov.lk",
    sourceName: "Department of Export Agriculture",
    pages: [
      "https://dea.gov.lk/language/si/wp-sitemap-posts-page-1.xml",
      "https://dea.gov.lk/downloads/",
      "https://dea.gov.lk/crops/",
      "https://dea.gov.lk/cinnamon/",
      "https://dea.gov.lk/%e0%b6%9a%e0%b7%94%e0%b6%bb%e0%b7%94%e0%b6%b3%e0%b7%94/",
      "https://dea.gov.lk/pepper/",
      "https://dea.gov.lk/cardamom/",
      "https://dea.gov.lk/%e0%b6%b7%e0%b7%9d%e0%b6%9c-%e0%b6%b1%e0%b7%80-%e0%b7%80%e0%b6%9c%e0%b7%8f/",
    ],
    keep: /cinnamon|pepper|cardamom|clove|coffee|cocoa|nutmeg|citronella|betel|cultivat|download|extension|කුරුඳු|ගම්මිරිස්|එනසාල්|වගා/i,
    htmlKeep: /cinnamon|pepper|cardamom|clove|coffee|cocoa|nutmeg|citronella|betel|crops|වගා|භෝග/i,
  },
  {
    host: "daph.gov.lk",
    sourceName: "Department of Animal Production and Health",
    crop: "livestock",
    pages: [
      "https://daph.gov.lk/downloads/leaflets",
      "https://daph.gov.lk/downloads/circulars/",
      "https://daph.gov.lk/downloads/daph-publications/",
      "https://daph.gov.lk/services/breeding_service",
      "https://daph.gov.lk/divisions/animal_breeding",
    ],
    keep: /leaflet|goat|cattle|poultry|buffalo|pig|livestock|dairy|manual|breed|feed|circular|guideline|criteria/i,
    htmlKeep: /breeding_service|animal_breeding|leaflet|circular/i,
    pdfMatch: DAPH_PDF,
  },
  {
    host: "coconutsrilanka.lk",
    sourceName: "Coconut Cultivation Board",
    crop: "coconut",
    pages: [
      "https://coconutsrilanka.lk/harvest",
      "https://coconutsrilanka.lk/maintaining",
      "https://coconutsrilanka.lk/suhuru-technology",
      "https://coconutsrilanka.lk/services-instructions",
    ],
    keep: /harvest|maintain|suhuru|instruction|cultivat|coconut|පොල්/i,
    htmlKeep: /harvest|maintain|suhuru|instruction/i,
  },
];

function pdfDoc(url: string, title: string, listing: Listing): SourceDocument {
  return {
    url,
    title,
    format: "pdf",
    docType: "guide",
    sourceName: listing.sourceName,
    crop: listing.crop ?? detectCrop(title, url),
    language: languageFromInstituteUrl(url, title),
    maxPages: 40,
    maxOcrPages: 20,
    resumable: true,
  };
}

function htmlDoc(url: string, title: string, listing: Listing): SourceDocument {
  return {
    url,
    title,
    format: "html",
    docType: "guide",
    sourceName: listing.sourceName,
    crop: listing.crop ?? detectCrop(title, url),
    language: languageFromInstituteUrl(url, title),
  };
}

/** Advisory circulars, handbooks and extension pages from the crop research institutes. */
export async function discoverInstituteGuides(ctx: IngestContext): Promise<SourceDocument[]> {
  const docs = new Map<string, SourceDocument>();
  for (const listing of LISTINGS) {
    if (!instituteHostEnabled(listing.host)) {
      ctx.log(`institute-guides: skip ${listing.host}; local-only host. Set AGRI_INGEST_LOCAL_HOSTS=true on the ingest workstation.`);
      continue;
    }
    const found = new Map<string, SourceDocument>();
    const pinned = new Set<string>();
    for (const page of listing.pages) {
      const fetched = await fetchHtml(ctx, page);
      if (!fetched) continue;
      const sitemap = /sitemap|\.xml$/i.test(page);
      if (sitemap) {
        for (const loc of fetched.html.matchAll(/<loc>(.*?)<\/loc>/g)) {
          const url = loc[1]?.trim();
          if (!url || INSTITUTE_SKIP.test(url) || !listing.htmlKeep?.test(decodeURIComponent(url))) continue;
          found.set(url, htmlDoc(url, decodeURIComponent(url.split("/").filter(Boolean).pop() ?? url), listing));
        }
        continue;
      }
      const $ = load(fetched.html);
      $("a[href]").each((_, el) => {
        const href = $(el).attr("href");
        if (!href) return;
        const url = encodeHref(href, fetched.finalUrl);
        if (!url) return;
        if (!hostAllowed(url, listing)) return;
        const label = `${$(el).text()} ${decodeURIComponent(url)}`.replace(/\s+/g, " ").trim();
        if (INSTITUTE_SKIP.test(label) || INSTITUTE_SKIP.test(url)) return;
        if (/\.pdf(?:$|\?)/i.test(url)) {
          // Advisory filenames such as a1.pdf carry no crop words; the listing page is the filter.
          if (listing.pdfMatch && !listing.pdfMatch.test(label) && !DAPH_CIRCULAR.test(url)) return;
          found.set(url, pdfDoc(url, $(el).text().replace(/\s+/g, " ").trim() || decodeURIComponent(url.split("/").pop() ?? url), listing));
          return;
        }
        if (listing.htmlKeep?.test(url) || listing.htmlKeep?.test(label)) {
          if (url.replace(/\/$/, "") === fetched.finalUrl.replace(/\/$/, "")) return;
          found.set(url, htmlDoc(url, $(el).text().replace(/\s+/g, " ").trim() || url, listing));
        }
      });
      for (const url of pdfUrlsInHtml(fetched.html, fetched.finalUrl)) {
        if (!hostAllowed(url, listing) || INSTITUTE_SKIP.test(url) || found.has(url)) continue;
        found.set(url, pdfDoc(url, decodeURIComponent(url.split("/").pop() ?? url), listing));
      }
      if (!sitemap && (listing.htmlKeep?.test(page) || listing.htmlKeep?.test(decodeURIComponent(page)))) {
        const title = $("title").first().text().replace(/\s+/g, " ").trim() || page;
        found.set(fetched.finalUrl, htmlDoc(fetched.finalUrl, title, listing));
        pinned.add(fetched.finalUrl);
      }
    }
    if (listing.followHtml) {
      for (const item of [...found.values()].filter((doc) => doc.format === "html")) {
        if (listing.pages.some((page) => page.replace(/\/$/, "") === item.url.replace(/\/$/, ""))) continue;
        const fetched = await fetchHtml(ctx, item.url);
        if (!fetched) continue;
        for (const url of pdfUrlsInHtml(fetched.html, fetched.finalUrl)) {
          if (!hostAllowed(url, listing) || INSTITUTE_SKIP.test(url)) continue;
          found.set(url, pdfDoc(url, decodeURIComponent(url.split("/").pop() ?? url), listing));
        }
      }
    }
    const ranked = [...found.values()].sort((a, b) => sinhalaRank(a) - sinhalaRank(b) || Number(b.format === "pdf") - Number(a.format === "pdf"));
    const kept = [...ranked.filter((doc) => pinned.has(doc.url)), ...ranked.filter((doc) => !pinned.has(doc.url))].slice(0, Math.max(PER_HOST, pinned.size));
    for (const doc of kept) docs.set(doc.url, doc);
    ctx.log(`institute-guides: ${listing.sourceName} kept ${kept.length}`);
  }
  return [...docs.values()];
}

const NIE_GUIDES: Array<{ url: string; title: string; language: AgriLanguage }> = [
  { url: "https://nie.lk/pdffiles/tg/sGr12TG%20Agri.pdf", title: "Grade 12 Agricultural Science Teachers' Guide (Sinhala)", language: "si" },
  { url: "https://nie.lk/pdffiles/tg/sGr13TG%20AgriScience.pdf", title: "Grade 13 Agricultural Science Teachers' Guide (Sinhala)", language: "si" },
  { url: "https://nie.lk/pdffiles/other/sALOM%20Agri%20PracGuide.pdf", title: "Grades 12-13 Agricultural Science practical guide (Sinhala)", language: "si" },
  { url: "https://nie.lk/pdffiles/tg/tGr12TG%20Agri.pdf", title: "Grade 12 Agricultural Science Teachers' Guide (Tamil)", language: "ta" },
  { url: "https://nie.lk/pdffiles/tg/tGr13TG%20AgriScience.pdf", title: "Grade 13 Agricultural Science Teachers' Guide (Tamil)", language: "ta" },
  { url: "https://nie.lk/pdffiles/other/tALOM%20Agri%20PracGuide.pdf", title: "Grades 12-13 Agricultural Science practical guide (Tamil)", language: "ta" },
  { url: "https://nie.lk/pdffiles/tg/eGr12TG%20Agri.pdf", title: "Grade 12 Agricultural Science Teachers' Guide (English)", language: "en" },
  { url: "https://nie.lk/pdffiles/tg/eGr13TG%20AgriScience.pdf", title: "Grade 13 Agricultural Science Teachers' Guide (English)", language: "en" },
];

/** NIE Grade 12/13 Agricultural Science teachers' guides. Textbooks for these grades are not on edupub. */
export function nieTeacherGuides(): SourceDocument[] {
  return NIE_GUIDES.map((guide) => ({
    url: guide.url,
    title: guide.title,
    format: "pdf" as const,
    docType: "textbook" as const,
    sourceName: "National Institute of Education",
    language: guide.language,
    resumable: true,
    maxOcrPages: 280,
  }));
}

const LANKEM = "https://lankemagro.lk";
const LANKEM_KEEP = /\/(?:buy-now|product)\//;
const LANKEM_SKIP = /cart|checkout|wishlist|compare|portfolio|buy-now-2|sample|privacy|cookie/i;

/** Lankem Agro crop-protection, seed and home-garden pages, plus leaflet PDFs. */
export async function discoverLankem(ctx: IngestContext): Promise<SourceDocument[]> {
  const docs = new Map<string, SourceDocument>();
  const sitemap = await fetchHtml(ctx, `${LANKEM}/product-sitemap.xml`);
  const urls = new Set<string>([
    `${LANKEM}/product/fungicides`,
    `${LANKEM}/product/insecticides2`,
    `${LANKEM}/product/agro-weedicides`,
    `${LANKEM}/product/seeds`,
    `${LANKEM}/product/seed-paddy`,
    `${LANKEM}/product/home-gardening-range`,
  ]);
  if (sitemap) {
    for (const loc of sitemap.html.matchAll(/<loc>(.*?)<\/loc>/g)) {
      const url = loc[1]?.trim();
      if (url && LANKEM_KEEP.test(url) && !LANKEM_SKIP.test(url)) urls.add(url);
    }
  }
  for (const url of urls) {
    docs.set(url, {
      url,
      format: "html",
      docType: "product_guide",
      sourceName: "Lankem Agro",
      language: "en",
      crop: detectCrop(url) ?? undefined,
    });
  }
  for (const page of [`${LANKEM}/product/fungicides`, `${LANKEM}/product/insecticides2`, `${LANKEM}/product/agro-weedicides`, `${LANKEM}/products`]) {
    const fetched = await fetchHtml(ctx, page);
    if (!fetched) continue;
    const $ = load(fetched.html);
    $("a[href$='.pdf'], a[href*='.pdf']").each((_, el) => {
      const href = $(el).attr("href");
      const url = href ? encodeHref(href, fetched.finalUrl) : undefined;
      if (!url || !url.includes("lankemagro.lk")) return;
      const label = `${$(el).text()} ${decodeURIComponent(url)}`;
      docs.set(url, {
        url,
        title: $(el).text().replace(/\s+/g, " ").trim() || decodeURIComponent(url.split("/").pop() ?? url),
        format: "pdf",
        docType: "product_guide",
        sourceName: "Lankem Agro",
        language: /sinhala|සිංහල/i.test(label) ? "si" : /tamil/i.test(label) ? "ta" : "en",
        crop: detectCrop(label) ?? undefined,
        maxPages: 8,
      });
    });
  }
  return [...docs.values()].sort((a, b) => Number(b.language === "si") - Number(a.language === "si"));
}

const CIC = "https://www.cic.lk";
const CIC_PAGES = ["crop-solution", "crop-guard", "plant-protection", "plant-nutrition", "agri-speciality-inputs", "seeds-and-planting", "advisory-services"];

/**
 * CIC landing pages, plus any product URL the crop-solution page or its Gatsby chunk actually links.
 * The public site currently publishes the section pages and no individual herbicide pages.
 */
export async function discoverCic(ctx: IngestContext): Promise<SourceDocument[]> {
  const docs = new Map<string, SourceDocument>();
  for (const slug of CIC_PAGES) {
    docs.set(`${CIC}/${slug}/`, {
      url: `${CIC}/${slug}/`,
      format: "html",
      docType: "product_guide",
      sourceName: "CIC Holdings",
      language: "en",
    });
  }
  const pages = [`${CIC}/crop-solution/`, `${CIC}/page-data/crop-solution/page-data.json`];
  const landing = await fetchHtml(ctx, `${CIC}/crop-solution/`);
  const chunk = landing?.html.match(/component---src-pages-crop-solution-jsx-[a-z0-9]+\.js/)?.[0];
  if (chunk) pages.push(`${CIC}/${chunk}`);
  let products = 0;
  for (const page of pages) {
    const fetched = page === `${CIC}/crop-solution/` ? landing : await fetchHtml(ctx, page);
    if (!fetched) continue;
    const hrefs = [
      ...fetched.html.matchAll(/https?:\/\/(?:www\.)?cic\.lk\/crop-solution\/[a-z0-9\-_/]+/gi),
      ...fetched.html.matchAll(/["'](\/crop-solution\/[a-z0-9\-_/]+)["']/gi),
    ].map((match) => match[1] ?? match[0]);
    for (const href of hrefs) {
      const url = encodeHref(href, CIC);
      if (!url || url.replace(/\/$/, "") === `${CIC}/crop-solution`) continue;
      if (docs.has(url)) continue;
      products += 1;
      docs.set(url, {
        url,
        format: "html",
        docType: "product_guide",
        sourceName: "CIC Holdings",
        crop: detectCrop(url) ?? undefined,
        language: "en",
      });
    }
  }
  ctx.log(products
    ? `cic: ${products} product pages under /crop-solution/`
    : "cic: no product-level pages under /crop-solution/; the public site only publishes the section page");
  return [...docs.values()];
}
