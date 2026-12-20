import { load, type CheerioAPI } from "cheerio";
import type { AnyNode, Element } from "domhandler";
import type { ImageCandidate, Section } from "../types.js";

export interface ParsedHtml {
  title: string;
  lang?: string;
  publishedDate?: string;
  sections: Section[];
  images: ImageCandidate[];
  links: Array<{ url: string; text: string }>;
}

const NOISE = [
  "script", "style", "noscript", "iframe", "svg", "form", "button", "nav", "header", "footer", "aside",
  "[role=navigation]", "[role=banner]", "[role=contentinfo]", ".menu", ".navbar", ".nav", ".sidebar", ".widget-area",
  ".breadcrumb", ".breadcrumbs", ".comments", "#comments", ".share", ".social", ".cookie", ".skip-link",
  ".elementor-location-header", ".elementor-location-footer", ".site-header", ".site-footer", "#header", "#footer",
].join(",");

const MAIN_CANDIDATES = [
  "article", "main", "[role=main]", ".entry-content", ".post-content", ".item-page", ".article-content",
  ".elementor-widget-theme-post-content", ".page-content", "#content", ".content",
];

const BLOCK = new Set(["p", "li", "blockquote", "pre", "figcaption", "dd", "dt", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "div", "section", "article", "ul", "ol", "table", "figure"]);
const TEXT_BLOCK = new Set(["p", "li", "blockquote", "pre", "figcaption", "dd", "dt"]);
const HEADING = /^h[1-6]$/;
const SKIP_IMAGE = /(?:^data:|\.svg(?:[?#]|$)|pixel|tracking|spacer|blank\.gif|1x1|beacon|logo|icon|avatar|emoji|sprite|loader|placeholder)/i;

function absolute(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href.trim(), base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

function clean(text: string): string {
  return text.replace(/[ \t\u00A0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

/** Picks the element that holds most paragraph text, the way Readability scores parents of <p>. */
function mainElement($: CheerioAPI): ReturnType<CheerioAPI> {
  for (const selector of MAIN_CANDIDATES) {
    const found = $(selector).filter((_, el) => clean($(el).text()).length > 300).first();
    if (found.length) return found;
  }
  const scores = new Map<Element, number>();
  $("p, li, td").each((_, el) => {
    const length = clean($(el).text()).length;
    if (length < 25) return;
    const parent = el.parent as Element | null;
    if (parent) scores.set(parent, (scores.get(parent) ?? 0) + length);
    const grand = parent?.parent as Element | null;
    if (grand) scores.set(grand, (scores.get(grand) ?? 0) + length / 2);
  });
  let best: Element | undefined;
  for (const [el, score] of scores) if (!best || score > (scores.get(best) ?? 0)) best = el;
  return best ? $(best) : $("body");
}

function imageSource($: CheerioAPI, el: Element, base: string): string | undefined {
  const node = $(el);
  const srcset = node.attr("srcset") || node.attr("data-srcset");
  const largest = srcset?.split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean).pop();
  return absolute(node.attr("data-src") || node.attr("data-lazy-src") || node.attr("src") || largest, base);
}

/** wholeDocument: the HTML is already the article (a CMS API body), so no main-content guess is made. */
export function parseHtml(html: string, pageUrl: string, options: { wholeDocument?: boolean } = {}): ParsedHtml {
  const $ = load(html);
  const links: ParsedHtml["links"] = [];
  $("a[href]").each((_, el) => {
    const url = absolute($(el).attr("href"), pageUrl);
    if (url) links.push({ url, text: clean($(el).text()).slice(0, 200) });
  });
  const title = clean($("meta[property='og:title']").attr("content") || $("h1").first().text() || $("title").text() || pageUrl);
  const lang = ($("html").attr("lang") || "").slice(0, 2).toLowerCase() || undefined;
  const published = $("meta[property='article:published_time']").attr("content") || $("time[datetime]").first().attr("datetime")
    || $("meta[name='date']").attr("content") || $("meta[property='article:modified_time']").attr("content");
  const publishedDate = published && /^\d{4}-\d{2}-\d{2}/.test(published) ? published.slice(0, 10) : undefined;

  $(NOISE).remove();
  const main = options.wholeDocument ? $.root() : mainElement($);
  const sections: Section[] = [];
  const images: ImageCandidate[] = [];
  let current: Section = { text: "" };
  const seenImages = new Set<string>();

  const flush = () => {
    if (clean(current.text)) sections.push({ heading: current.heading, text: clean(current.text) });
    current = { text: "" };
  };

  const walk = (node: AnyNode) => {
    if (node.type !== "tag") return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "img") {
      const url = imageSource($, el, pageUrl);
      const width = Number($(el).attr("width") ?? 0);
      const height = Number($(el).attr("height") ?? 0);
      if (url && !SKIP_IMAGE.test(url) && !(width && width < 120) && !(height && height < 120) && !seenImages.has(url)) {
        seenImages.add(url);
        const alt = clean($(el).attr("alt") ?? "") || undefined;
        const caption = clean($(el).closest("figure").find("figcaption").first().text()).slice(0, 300) || alt;
        images.push({ sourceUrl: url, alt, sectionIndex: sections.length, ...(caption ? { caption } : {}) });
      }
      return;
    }
    if (HEADING.test(tag)) {
      const heading = clean($(el).text());
      if (heading) {
        flush();
        current.heading = heading.slice(0, 200);
      }
      return;
    }
    if (tag === "tr") {
      const cells = $(el).children("td,th").map((_, cell) => clean($(cell).text())).get().filter(Boolean);
      if (cells.length) current.text += `\n${cells.join(" | ")}`;
      return;
    }
    if (TEXT_BLOCK.has(tag)) {
      $(el).find("img").each((_, img) => walk(img));
      const text = clean($(el).text());
      if (text) current.text += `\n${text}`;
      return;
    }
    const children = (el.children ?? []).filter((child) => child.type === "tag");
    const hasBlockChild = children.some((child) => BLOCK.has((child as Element).tagName.toLowerCase()) || (child as Element).tagName.toLowerCase() === "img");
    if (!hasBlockChild && (tag === "div" || tag === "section" || tag === "span" || tag === "td")) {
      const text = clean($(el).text());
      if (text) current.text += `\n${text}`;
      return;
    }
    for (const child of el.children ?? []) walk(child);
  };

  const root = main.get(0);
  for (const child of root && "children" in root ? root.children : []) walk(child);
  flush();
  return { title, lang, publishedDate, sections, images, links };
}
