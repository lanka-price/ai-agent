import * as cheerio from "cheerio";

export interface ExtractedMetadata {
  title: string;
  description?: string;
  canonicalUrl?: string;
  author?: string;
  organization?: string;
  publishedAt?: Date;
  language?: "si" | "ta" | "en";
  openGraph: Record<string, string>;
  jsonLd: any[];
}

export class MetadataExtractor {
  public extract($: cheerio.CheerioAPI, baseUrl?: string): ExtractedMetadata {
    const title =
      $('meta[property="og:title"]').attr("content") ||
      $('meta[name="twitter:title"]').attr("content") ||
      $("title").first().text().trim() ||
      $("h1").first().text().trim() ||
      "Untitled Document";

    const description =
      $('meta[property="og:description"]').attr("content") ||
      $('meta[name="description"]').attr("content") ||
      undefined;

    const canonicalUrl =
      $('link[rel="canonical"]').attr("href") ||
      $('meta[property="og:url"]').attr("content") ||
      baseUrl;

    const author =
      $('meta[name="author"]').attr("content") ||
      $('meta[property="article:author"]').attr("content") ||
      $(".author").first().text().trim() ||
      undefined;

    const orgCandidate =
      $('meta[property="og:site_name"]').attr("content") ||
      $('meta[name="publisher"]').attr("content") ||
      undefined;

    // Date extraction
    let publishedAt: Date | undefined;
    const dateStr =
      $('meta[property="article:published_time"]').attr("content") ||
      $('meta[name="date"]').attr("content") ||
      $('meta[name="pubdate"]').attr("content") ||
      $("time").attr("datetime") ||
      $("time").first().text().trim();

    if (dateStr) {
      const parsed = new Date(dateStr);
      if (!isNaN(parsed.getTime())) {
        publishedAt = parsed;
      }
    }

    // Language detection from HTML lang attribute
    let language: "si" | "ta" | "en" = "en";
    const htmlLang = ($("html").attr("lang") || "").toLowerCase();
    if (htmlLang.startsWith("si") || htmlLang.includes("sinhala")) {
      language = "si";
    } else if (htmlLang.startsWith("ta") || htmlLang.includes("tamil")) {
      language = "ta";
    }

    // OpenGraph map
    const openGraph: Record<string, string> = {};
    $('meta[property^="og:"]').each((_, el) => {
      const prop = $(el).attr("property");
      const content = $(el).attr("content");
      if (prop && content) {
        openGraph[prop] = content;
      }
    });

    // JSON-LD scripts
    const jsonLd: any[] = [];
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const text = $(el).html();
        if (text) {
          jsonLd.push(JSON.parse(text));
        }
      } catch {
        // Ignore malformed JSON-LD
      }
    });

    return {
      title,
      description,
      canonicalUrl,
      author,
      organization: orgCandidate,
      publishedAt,
      language,
      openGraph,
      jsonLd,
    };
  }
}
