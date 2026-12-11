import * as cheerio from "cheerio";

export interface ExtractedLink {
  href: string;
  text: string;
  isInternal: boolean;
}

export class LinkExtractor {
  public extract($: cheerio.CheerioAPI, baseUrl: string): ExtractedLink[] {
    let parsedBase: URL | null = null;
    try {
      parsedBase = new URL(baseUrl);
    } catch {
      // ignore invalid base
    }

    const links: ExtractedLink[] = [];
    const seen = new Set<string>();

    $("a[href]").each((_, el) => {
      const hrefRaw = $(el).attr("href")?.trim();
      const text = $(el).text().trim().replace(/\s+/g, " ");

      if (!hrefRaw || hrefRaw.startsWith("#") || hrefRaw.startsWith("javascript:")) {
        return;
      }

      let absoluteUrl: string;
      let isInternal = false;

      try {
        if (parsedBase) {
          const resolved = new URL(hrefRaw, parsedBase);
          absoluteUrl = resolved.href;
          isInternal = resolved.hostname === parsedBase.hostname;
        } else {
          absoluteUrl = hrefRaw;
        }
      } catch {
        return;
      }

      if (!seen.has(absoluteUrl)) {
        seen.add(absoluteUrl);
        links.push({
          href: absoluteUrl,
          text,
          isInternal,
        });
      }
    });

    return links;
  }
}
