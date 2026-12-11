import { describe, expect, it } from "vitest";
import { parseDuckDuckGoHtml } from "../../src/search/discovery/web-search-provider.js";

describe("DuckDuckGoWebSearchProvider HTML parser & trust policy", () => {
  it("keeps trusted domains unlabelled with high authority, labels open-web sources as unverified, and drops rejected domains", () => {
    const html = `
      <div class="result">
        <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fdoa.gov.lk%2Fcrop-guide">DoA Paddy Cultivation Guide</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexampleblog.com%2Fchili-tips">Chili Farming Tips</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Ffake.invalid%2Fbad">Rejected Test Domain</a>
      </div>
    `;

    const hits = parseDuckDuckGoHtml(html, 10);
    expect(hits).toHaveLength(2);

    const trusted = hits.find((h) => h.sourceDomain === "doa.gov.lk");
    expect(trusted).toBeDefined();
    expect(trusted?.title).toBe("DoA Paddy Cultivation Guide");
    expect(trusted?.authorityScore).toBeGreaterThanOrEqual(0.9);

    const unverified = hits.find((h) => h.sourceDomain === "exampleblog.com");
    expect(unverified).toBeDefined();
    expect(unverified?.title).toBe("[Unverified Web Source] Chili Farming Tips");
    expect(unverified?.authorityScore).toBeLessThanOrEqual(0.35);
  });
});
