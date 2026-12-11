import { describe, it, expect, vi } from "vitest";
import { SearchAgriTool } from "../../src/tools/search/index.js";

describe("SearchAgriTool cache never poisons a later call with an empty result", () => {
  it("does not cache/serve an empty search result — a later identical query re-fetches", async () => {
    const tool = new SearchAgriTool();
    const engine = tool.getSearchEngine();

    let call = 0;
    const spy = vi.spyOn(engine, "searchAndExtract").mockImplementation(async () => {
      call++;
      // First call: a transient empty result (simulating a flaky/rate-limited real search).
      // Second call: a real, non-empty result.
      return call === 1
        ? { hits: [] as any[] }
        : ({ hits: [{ url: "https://harti.gov.lk/report", title: "Report" } as any] } as any);
    });

    const first = await tool.execute({ query: "identical research query", maxResults: 5, targetCrops: [], targetLocations: [] });
    expect(first).toHaveLength(0);

    const second = await tool.execute({ query: "identical research query", maxResults: 5, targetCrops: [], targetLocations: [] });
    expect(second).toHaveLength(1);
    // The critical assertion: the empty first result must NOT have been served from cache for the
    // second call — the engine must have been genuinely re-invoked, proving no negative caching.
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("does cache and serve a genuinely non-empty result for an identical later query", async () => {
    const tool = new SearchAgriTool();
    const engine = tool.getSearchEngine();
    const spy = vi.spyOn(engine, "searchAndExtract").mockResolvedValue({ hits: [{ url: "https://doa.gov.lk/x", title: "X" } as any] } as any);

    const first = await tool.execute({ query: "another unique cached query", maxResults: 5, targetCrops: [], targetLocations: [] });
    const second = await tool.execute({ query: "another unique cached query", maxResults: 5, targetCrops: [], targetLocations: [] });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(spy).toHaveBeenCalledTimes(1); // second call served from cache
  });
});
