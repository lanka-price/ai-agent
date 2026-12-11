export interface SearchRequest {
  query: string;
  maxResults?: number;
  targetCrops?: string[];
  targetLocations?: string[];
  preferredDomains?: string[];
  dateWindow?: { from?: string; to?: string };
}

export interface SearchHit {
  title: string;
  url: string;
  snippet?: string;
  publishedAt?: Date;
  sourceDomain: string;
  authorityScore: number;
  discoveryMethod?: "direct_search" | "rss" | "sitemap" | "link_follow" | "local_index";
  cropMentions?: string[];
  locationMentions?: string[];
  canonicalUrl?: string;
  contentHash?: string;
}

export interface SearchDiscoveryProvider {
  id?: string;
  name: string;
  supports(request: SearchRequest): boolean;
  search(queryOrRequest: string | SearchRequest, maxResults?: number): Promise<SearchHit[]>;
}

export interface TrustedDomain {
  domain: string;
  name: string;
  category: "government" | "market_board" | "university" | "research_org" | "news";
  baseAuthority: number; // 0.0 - 1.0
  searchPath?: string;
}

export const SRI_LANKA_TRUSTED_DOMAINS: TrustedDomain[] = [
  {
    domain: "doa.gov.lk",
    name: "Sri Lanka Department of Agriculture",
    category: "government",
    baseAuthority: 0.95,
  },
  {
    domain: "harti.gov.lk",
    name: "Hector Kobbekaduwa Agrarian Research and Training Institute",
    category: "market_board",
    baseAuthority: 0.95,
  },
  {
    domain: "statistics.gov.lk",
    name: "Department of Census and Statistics Sri Lanka",
    category: "government",
    baseAuthority: 0.92,
  },
  {
    domain: "meteo.gov.lk",
    name: "Department of Meteorology Sri Lanka",
    category: "government",
    baseAuthority: 0.92,
  },
  {
    domain: "agri.pdn.ac.lk",
    name: "Faculty of Agriculture, University of Peradeniya",
    category: "university",
    baseAuthority: 0.88,
  },
  {
    domain: "agri.ruh.ac.lk",
    name: "Faculty of Agriculture, University of Ruhuna",
    category: "university",
    baseAuthority: 0.85,
  },
  {
    domain: "fao.org",
    name: "Food and Agriculture Organization (Sri Lanka)",
    category: "research_org",
    baseAuthority: 0.90,
  },
  {
    domain: "ft.lk",
    name: "Daily FT (Agriculture & Economy)",
    category: "news",
    baseAuthority: 0.75,
  },
  {
    domain: "dailymirror.lk",
    name: "Daily Mirror (Agriculture News)",
    category: "news",
    baseAuthority: 0.72,
  },
];

export class AuthorityRegistry {
  public static getDomainInfo(domain: string): TrustedDomain | undefined {
    const clean = domain.toLowerCase().replace(/^www\./, "");
    return SRI_LANKA_TRUSTED_DOMAINS.find((d) => clean === d.domain || clean.endsWith(`.${d.domain}`));
  }

  public static getBaseAuthority(domain: string): number {
    const info = this.getDomainInfo(domain);
    return info ? info.baseAuthority : 0.5;
  }
}

export class SearchDeduplicator {
  public static canonicalizeUrl(rawUrl: string): string {
    try {
      const u = new URL(rawUrl);
      u.hash = "";
      // Strip tracking params
      const paramsToStrip = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid"];
      for (const p of paramsToStrip) {
        u.searchParams.delete(p);
      }
      let pathname = u.pathname;
      if (pathname.length > 1 && pathname.endsWith("/")) {
        pathname = pathname.slice(0, -1);
      }
      return `${u.protocol}//${u.host.toLowerCase()}${pathname}${u.search ? u.search : ""}`;
    } catch {
      return rawUrl.trim().toLowerCase();
    }
  }

  public static normalizeTitle(title: string): string {
    return title
      .toLowerCase()
      .replace(/[^\w\s\u0D80-\u0DFF\u0B80-\u0BFF]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  public static isNearDuplicateTitle(titleA: string, titleB: string): boolean {
    const normA = this.normalizeTitle(titleA);
    const normB = this.normalizeTitle(titleB);
    if (normA === normB) return true;

    const tokensA = new Set(normA.split(" ").filter((t) => t.length > 2));
    const tokensB = new Set(normB.split(" ").filter((t) => t.length > 2));
    if (tokensA.size === 0 || tokensB.size === 0) return false;

    let intersect = 0;
    for (const t of tokensA) {
      if (tokensB.has(t)) intersect++;
    }
    const union = new Set([...tokensA, ...tokensB]).size;
    return union > 0 && intersect / union >= 0.8;
  }

  public static deduplicateHits<T extends { url: string; title: string; canonicalUrl?: string }>(hits: T[]): T[] {
    const deduped: T[] = [];
    const seenCanonicalUrls = new Set<string>();

    for (const hit of hits) {
      const canon = this.canonicalizeUrl(hit.canonicalUrl || hit.url);
      if (seenCanonicalUrls.has(canon)) continue;

      // Check near-duplicate titles against already accepted hits
      const isTitleDup = deduped.some((existing) => this.isNearDuplicateTitle(existing.title, hit.title));
      if (isTitleDup) continue;

      seenCanonicalUrls.add(canon);
      deduped.push({
        ...hit,
        canonicalUrl: canon,
      });
    }

    return deduped;
  }
}

export class LocalKnownDomainProvider implements SearchDiscoveryProvider {
  id = "known_domain_provider";
  name = "known_domain_provider";

  private indexedLinks: SearchHit[] = [];

  constructor(initialHits: SearchHit[] = []) {
    this.indexedLinks = initialHits;
  }

  public supports(_request: SearchRequest): boolean {
    return true;
  }

  public registerHit(hit: SearchHit) {
    this.indexedLinks.push(hit);
  }

  public async search(queryOrRequest: string | SearchRequest, maxResults: number = 10): Promise<SearchHit[]> {
    const query = typeof queryOrRequest === "string" ? queryOrRequest : queryOrRequest.query;
    const limit = typeof queryOrRequest === "object" && queryOrRequest.maxResults ? queryOrRequest.maxResults : maxResults;
    const preferredDomains = typeof queryOrRequest === "object" ? queryOrRequest.preferredDomains : undefined;

    const tokens = query.toLowerCase().split(/\s+/).filter((t) => t.length > 1);

    const scored = this.indexedLinks.map((hit) => {
      let score = 0;
      const titleLower = hit.title.toLowerCase();
      const snippetLower = (hit.snippet || "").toLowerCase();

      for (const token of tokens) {
        if (titleLower.includes(token)) score += 3;
        if (snippetLower.includes(token)) score += 1;
      }

      // Boost preferred domains if specified
      if (preferredDomains && preferredDomains.some((d) => hit.sourceDomain.includes(d))) {
        score += 5;
      }

      // Domain authority weight
      score *= hit.authorityScore || 0.5;

      return { hit, score };
    });

    const results = scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((s) => s.hit);

    return SearchDeduplicator.deduplicateHits(results).slice(0, limit);
  }
}

export class AggregatedSearchDiscovery {
  private providers: SearchDiscoveryProvider[] = [];

  constructor(providers: SearchDiscoveryProvider[] = []) {
    this.providers = providers;
  }

  public addProvider(provider: SearchDiscoveryProvider) {
    this.providers.push(provider);
  }

  public async discover(queryOrRequest: string | SearchRequest, maxResults: number = 10): Promise<SearchHit[]> {
    const allHits: SearchHit[] = [];
    const limit = typeof queryOrRequest === "object" && queryOrRequest.maxResults ? queryOrRequest.maxResults : maxResults;

    for (const provider of this.providers) {
      try {
        const hits = await provider.search(queryOrRequest, limit);
        allHits.push(...hits);
      } catch {
        // Continue if single provider fails
      }
    }

    return SearchDeduplicator.deduplicateHits(allHits).slice(0, limit);
  }
}

