import { describe, expect, it } from "vitest";
import { LocalKnownDomainProvider } from "../../src/search/discovery/provider.js";
import { SearchEngine } from "../../src/search/index.js";
import { FetchEngine } from "../../src/search/fetch/engine.js";

describe("fetch evidence integrity", () => {
  it("does not turn a discovery snippet into fetched HTML", async () => {
    const provider = new LocalKnownDomainProvider([{
      url: "https://example.com/unavailable", title: "Tomato report", snippet: "A discovery-only claim",
      sourceDomain: "example.com", authorityScore: 0.5,
    }]);
    const failedFetcher = {
      fetch: async () => ({ url: "", finalUrl: "", statusCode: 0, contentType: "", isExtractable: false, statusTag: "fetch_error" as const, durationMs: 1 }),
    } as FetchEngine;
    const result = await new SearchEngine([provider], failedFetcher).searchAndExtract("tomato", { maxResults: 1 });
    expect(result.hits).toEqual([]);
    expect(result.fetchedCount).toBe(0);
    expect(result.failedCount).toBe(1);
  });
});
