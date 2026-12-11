import { classifySourceUrl } from "../../ingestion/source-policy.js";
import { AuthorityRegistry, SearchDeduplicator, SearchDiscoveryProvider, SearchHit, SearchRequest } from "./provider.js";

const DDG_HTML_ENDPOINT = "https://html.duckduckgo.com/html/";
const UNVERIFIED_AUTHORITY_CAP = 0.35;

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function unwrapDuckDuckGoUrl(rawHref: string): string | null {
  try {
    const cleaned = decodeHtmlEntities(rawHref);
    if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
      const parsed = new URL(cleaned);
      const uddg = parsed.searchParams.get("uddg");
      return uddg ? decodeURIComponent(uddg) : cleaned;
    }
    if (cleaned.startsWith("//")) {
      const parsed = new URL(`https:${cleaned}`);
      const uddg = parsed.searchParams.get("uddg");
      return uddg ? decodeURIComponent(uddg) : parsed.toString();
    }
    if (cleaned.startsWith("/l/?")) {
      const parsed = new URL(`https://duckduckgo.com${cleaned}`);
      const uddg = parsed.searchParams.get("uddg");
      return uddg ? decodeURIComponent(uddg) : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseDuckDuckGoHtml(html: string, maxResults: number): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();

  // Match result anchors from DuckDuckGo HTML lite response
  const linkRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(html)) !== null && hits.length < maxResults) {
    const targetUrl = unwrapDuckDuckGoUrl(match[1]);
    if (!targetUrl) continue;

    const canonicalUrl = SearchDeduplicator.canonicalizeUrl(targetUrl);
    if (seen.has(canonicalUrl)) continue;

    const policy = classifySourceUrl(canonicalUrl);
    if (policy.decision === "REJECTED") continue;

    let hostname: string;
    try {
      hostname = new URL(canonicalUrl).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      continue;
    }

    const rawTitle = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, " "));
    if (!rawTitle) continue;

    const isTrusted = policy.decision === "TRUSTED";
    const authorityScore = isTrusted
      ? AuthorityRegistry.getBaseAuthority(hostname)
      : Math.min(AuthorityRegistry.getBaseAuthority(hostname), UNVERIFIED_AUTHORITY_CAP);

    seen.add(canonicalUrl);
    hits.push({
      title: isTrusted ? rawTitle : `[Unverified Web Source] ${rawTitle}`,
      url: canonicalUrl,
      canonicalUrl,
      sourceDomain: hostname,
      authorityScore,
      discoveryMethod: "direct_search",
    });
  }

  return hits;
}

/**
 * Live open-web search discovery provider backed by DuckDuckGo HTML search.
 * Enforces the project's source trust policy:
 * - REJECTED domains are dropped immediately.
 * - TRUSTED domains keep their registry authority score.
 * - All other domains are tagged as `[Unverified Web Source]` and capped at authorityScore <= 0.35.
 */
export class DuckDuckGoWebSearchProvider implements SearchDiscoveryProvider {
  public readonly id = "duckduckgo_web_search";
  public readonly name = "duckduckgo_web_search";

  constructor(private readonly timeoutMs = 6_000) {}

  public supports(_request: SearchRequest): boolean {
    return process.env.WEB_SEARCH_ENABLED !== "false";
  }

  public async search(queryOrRequest: string | SearchRequest, maxResults = 6): Promise<SearchHit[]> {
    if (process.env.WEB_SEARCH_ENABLED === "false") return [];

    const query = typeof queryOrRequest === "string" ? queryOrRequest : queryOrRequest.query;
    const limit = typeof queryOrRequest === "object" && queryOrRequest.maxResults
      ? queryOrRequest.maxResults
      : maxResults;

    const scopedQuery = /sri\s*lanka/i.test(query) ? query : `${query} Sri Lanka agriculture`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const body = new URLSearchParams({ q: scopedQuery, kl: "wt-wt" }).toString();
      const response = await fetch(DDG_HTML_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "LankaPriceResearchBot/1.0 (+https://lankaprice.lk)",
          Accept: "text/html,application/xhtml+xml",
        },
        body,
        signal: controller.signal,
      });

      if (!response.ok) return [];
      const html = await response.text();
      return parseDuckDuckGoHtml(html, limit);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}
