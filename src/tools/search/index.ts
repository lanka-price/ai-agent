import { z } from "zod";
import { SearchEngine, RankedDocument } from "../../search/index.js";
import { LocalKnownDomainProvider, SRI_LANKA_TRUSTED_DOMAINS, SearchHit } from "../../search/discovery/provider.js";
import { DuckDuckGoWebSearchProvider } from "../../search/discovery/web-search-provider.js";
import { ShortLivedCache } from "../../services/research-cache.js";

export const SearchToolInputSchema = z.object({
  query: z.string().min(2).max(500), maxResults: z.number().int().min(1).max(20).default(5),
  targetCrops: z.array(z.string()).default([]), targetLocations: z.array(z.string()).default([]),
});

export class SearchAgriTool {
  private readonly knownProvider: LocalKnownDomainProvider;
  private readonly searchEngine: SearchEngine;
  // Optional short-lived cache to avoid re-fetching identical external research within a small
  // window (see services/research-cache.ts). Never caches dynamic "today"/"now" queries beyond a
  // safe 60s window. This is per-process only, matching the current single-instance deployment.
  private readonly cache = new ShortLivedCache<RankedDocument[]>();

  constructor() {
    // This registry contains discovery URLs only. A URL becomes evidence only after a successful fetch and extraction.
    this.knownProvider = new LocalKnownDomainProvider(SRI_LANKA_TRUSTED_DOMAINS.map((source) => ({
      url: `https://${source.domain}/`, title: source.name, sourceDomain: source.domain,
      authorityScore: source.baseAuthority, discoveryMethod: "local_index" as const,
    })));
    this.searchEngine = new SearchEngine([this.knownProvider, new DuckDuckGoWebSearchProvider()]);
  }

  public getSearchEngine(): SearchEngine { return this.searchEngine; }
  public registerKnownHit(hit: SearchHit): void { this.knownProvider.registerHit(hit); }
  public async execute(input: z.infer<typeof SearchToolInputSchema>): Promise<RankedDocument[]> {
    const cacheKey = this.cache.buildKey({
      question: input.query,
      extra: { maxResults: input.maxResults, targetCrops: [...input.targetCrops].sort(), targetLocations: [...input.targetLocations].sort() },
    });
    // Only ever serve/store a NON-EMPTY cache hit. An empty result is far more likely to be a
    // transient search failure than a genuine "no sources exist" fact, and caching it would let
    // one transient miss silently poison every later call with the same query for the cache's
    // full TTL — exactly the failure mode a "must find sources" research invariant cannot afford.
    const cached = this.cache.get(cacheKey);
    if (cached && cached.length > 0) return cached;

    const result = await this.searchEngine.searchAndExtract(input.query, {
      maxResults: input.maxResults, targetCrops: input.targetCrops, targetLocations: input.targetLocations,
    });
    if (result.hits.length > 0) this.cache.set(cacheKey, result.hits, input.query);
    return result.hits;
  }
}

export const searchAgriTool = new SearchAgriTool();
