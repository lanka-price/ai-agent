import { load } from "cheerio";
import type { IngestContext, SourceDefinition, SourceDocument } from "./pipeline.js";
import type { AgriLanguage } from "./types.js";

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

export const SOURCES: SourceDefinition[] = [slgap];

export function findSource(key: string): SourceDefinition | undefined {
  return SOURCES.find((source) => source.key === key);
}
