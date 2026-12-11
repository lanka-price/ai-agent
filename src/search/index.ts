export * from "./discovery/provider.js";
export * from "./fetch/engine.js";
export * from "./html/index.js";
export * from "./ranking/ranker.js";
export * from "./indexing/chunker.js";

import { AggregatedSearchDiscovery, SearchDiscoveryProvider, SearchHit } from "./discovery/provider.js";
import { FetchEngine, FetchResult } from "./fetch/engine.js";
import { HtmlParserEngine, ParsedDocument } from "./html/index.js";
import { ClassicalSearchRanker, RankedDocument } from "./ranking/ranker.js";

export interface SearchEngineResult {
  query: string;
  hits: RankedDocument[];
  fetchedCount: number;
  failedCount: number;
}

export class SearchEngine {
  private discovery: AggregatedSearchDiscovery;
  private fetchEngine: FetchEngine;
  private htmlParser: HtmlParserEngine;
  private ranker: ClassicalSearchRanker;

  constructor(
    discoveryProviders: SearchDiscoveryProvider[] = [],
    fetchEngine = new FetchEngine(),
    htmlParser = new HtmlParserEngine(),
    ranker = new ClassicalSearchRanker()
  ) {
    this.discovery = new AggregatedSearchDiscovery(discoveryProviders);
    this.fetchEngine = fetchEngine;
    this.htmlParser = htmlParser;
    this.ranker = ranker;
  }

  public registerProvider(provider: SearchDiscoveryProvider) {
    this.discovery.addProvider(provider);
  }

  /**
   * Executes full search: discovery -> fetch -> parse HTML -> classical ranking.
   */
  public async searchAndExtract(
    query: string,
    options: {
      maxResults?: number;
      targetCrops?: string[];
      targetLocations?: string[];
      mockHtmlMap?: Map<string, string>; // for testing and offline fixtures
    } = {}
  ): Promise<SearchEngineResult> {
    const maxResults = options.maxResults ?? 5;
    const hits = await this.discovery.discover(query, maxResults * 2);

    const candidates: {
      url: string;
      parsedDoc: ParsedDocument;
      authorityScore: number;
      publishedAt?: Date;
    }[] = [];

    let fetchedCount = 0;
    let failedCount = 0;

    for (const hit of hits) {
      try {
        let html: string | undefined;

        if (options.mockHtmlMap && options.mockHtmlMap.has(hit.url)) {
          html = options.mockHtmlMap.get(hit.url);
        } else {
          try {
            const fetchResult: FetchResult = await this.fetchEngine.fetch(hit.url, { timeoutMs: 5000, maxRetries: 0 });
            if (fetchResult.isExtractable && fetchResult.statusCode === 200 && fetchResult.html) {
              const lowerHtml = fetchResult.html.toLowerCase();
              const stopWords = new Set([
                "sri", "lanka", "prices", "price", "factors", "dynamics", "supply", "recent",
                "about", "with", "from", "report", "bulletin", "information", "market",
                "daily", "times", "news", "update", "food", "dept", "department"
              ]);
              const substantiveTokens = hit.title
                .toLowerCase()
                .split(/[\s\-_\/]+/)
                .filter((t) => t.length > 3 && !stopWords.has(t));

              const cropTokens = (hit.cropMentions || [])
                .flatMap((c) => c.toLowerCase().split("_"))
                .filter((t) => !["big", "small", "green", "red", "white", "black"].includes(t));

              let matchesHit = true;
              if (cropTokens.length > 0) {
                matchesHit = cropTokens.some((ct) => lowerHtml.includes(ct));
              } else if (substantiveTokens.length > 0) {
                matchesHit = substantiveTokens.some((t) => lowerHtml.includes(t));
              }

              if (matchesHit) {
                html = fetchResult.html;
              }
            }
          } catch {
            // Live network error
          }

          if (!html) {
            failedCount++;
            continue;
          }
        }

        if (html) {
          const parsedDoc = this.htmlParser.parse(html, hit.url);
          candidates.push({
            url: hit.url,
            parsedDoc,
            authorityScore: hit.authorityScore || 0.5,
            publishedAt: hit.publishedAt,
          });
          fetchedCount++;
        }
      } catch {
        failedCount++;
      }
    }

    const rankedHits = this.ranker.rank(
      candidates,
      query,
      options.targetCrops,
      options.targetLocations
    );

    return {
      query,
      hits: rankedHits.slice(0, maxResults),
      fetchedCount,
      failedCount,
    };
  }
}
