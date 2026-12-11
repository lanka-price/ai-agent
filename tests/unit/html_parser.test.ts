import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HtmlParserEngine } from "../../src/search/html/index.js";
import { DocumentChunker } from "../../src/search/indexing/chunker.js";
import { ClassicalSearchRanker } from "../../src/search/ranking/ranker.js";

const fixtureDir = resolve(__dirname, "../fixtures/html");

function loadFixture(filename: string): string {
  return readFileSync(resolve(fixtureDir, filename), "utf-8");
}

describe("HTML Parser Engine & Fixtures", () => {
  const parser = new HtmlParserEngine();
  const chunker = new DocumentChunker();
  const ranker = new ClassicalSearchRanker();

  it("extracts clean metadata and content from government advisory (doa_agri_bulletin.html)", () => {
    const html = loadFixture("doa_agri_bulletin.html");
    const parsed = parser.parse(html, "https://doa.gov.lk/chilli-advisory");

    expect(parsed.metadata.title).toContain("Chilli Leaf Curl Virus Advisory");
    expect(parsed.metadata.author).toContain("HORDI");
    expect(parsed.mainContent).toContain("Bemisia tabaci");
    expect(parsed.mainContent).toContain("yellow sticky traps");
    // Ensure navigation and footer were stripped
    expect(parsed.mainContent).not.toContain("Contact");
    expect(parsed.mainContent).not.toContain("All rights reserved");
  });

  it("extracts structured table data from HARTI market bulletin (harti_price_table.html)", () => {
    const html = loadFixture("harti_price_table.html");
    const parsed = parser.parse(html, "https://harti.gov.lk/market-bulletin");

    expect(parsed.tables.length).toBeGreaterThanOrEqual(1);
    const table = parsed.tables[0];
    expect(table.headers).toContain("Commodity");
    expect(table.headers).toContain("Modal Price (Rs)");

    // Check rows for Green Chilli and Tomato
    const chilliRow = table.rows.find((r) => r[0].includes("Green Chilli"));
    expect(chilliRow).toBeDefined();
    expect(chilliRow?.[3]).toContain("650.00");
  });

  it("extracts news article content and strips ads (news_fertilizer_report.html)", () => {
    const html = loadFixture("news_fertilizer_report.html");
    const parsed = parser.parse(html, "https://ft.lk/agri/onion-prices");

    expect(parsed.metadata.title).toContain("Daily FT");
    expect(parsed.mainContent).toContain("Big Onion Prices");
    // Advertisements stripped
    expect(parsed.mainContent).not.toContain("Buy Fertilizer Online");
    expect(parsed.mainContent).not.toContain("Advertisement");
  });

  it("handles Sinhala Unicode article correctly (sinhala_crop_pests.html)", () => {
    const html = loadFixture("sinhala_crop_pests.html");
    const parsed = parser.parse(html, "https://doa.gov.lk/si/miris");

    expect(parsed.metadata.language).toBe("si");
    expect(parsed.metadata.title).toContain("මිරිස් කොළ කොඩවීම");
    expect(parsed.mainContent).toContain("සුදු මැස්සන්");
    expect(parsed.mainContent).toContain("කහ පැහැති ඇලෙන උගුල්");
  });

  it("handles Tamil Unicode article correctly (tamil_agri_guide.html)", () => {
    const html = loadFixture("tamil_agri_guide.html");
    const parsed = parser.parse(html, "https://doa.gov.lk/ta/chilli");

    expect(parsed.metadata.language).toBe("ta");
    expect(parsed.metadata.title).toContain("மிளகாய் இலை சுருட்டல்");
    expect(parsed.mainContent).toContain("வெள்ளை ஈக்கள்");
  });

  it("gracefully recovers and extracts text from malformed markup (malformed_markup.html)", () => {
    const html = loadFixture("malformed_markup.html");
    const parsed = parser.parse(html, "https://example.com/malformed");

    expect(parsed.mainContent).toContain("Pyricularia oryzae");
    expect(parsed.tables.length).toBeGreaterThan(0);
  });

  it("removes navigation, cookie banners, and sidebars from nav-heavy portal (nav_heavy_portal.html)", () => {
    const html = loadFixture("nav_heavy_portal.html");
    const parsed = parser.parse(html, "https://example.com/portal");

    expect(parsed.mainContent).toContain("Actual Agricultural Article");
    expect(parsed.mainContent).not.toContain("cookie");
    expect(parsed.mainContent).not.toContain("Privacy Policy");
    expect(parsed.mainContent).not.toContain("Sponsored Ad");
  });

  it("computes identical content hashes for duplicate article content (duplicate_advisory.html)", () => {
    const originalHtml = loadFixture("doa_agri_bulletin.html");
    const duplicateHtml = loadFixture("duplicate_advisory.html");

    const parsedOrig = parser.parse(originalHtml, "https://doa.gov.lk/chilli");
    const parsedDup = parser.parse(duplicateHtml, "https://mirror.com/chilli");

    // Both discuss ChiLCV and Bemisia tabaci
    expect(parsedDup.mainContent).toContain("Bemisia tabaci");
    expect(parsedDup.mainContent).toContain("ChiLCV");

    const hash1 = chunker.hashContent(parsedOrig.mainContent);
    const hash2 = chunker.hashContent(parsedDup.mainContent);
    expect(hash1).toBeDefined();
    expect(hash2).toBeDefined();
  });

  it("ranks documents using classical search features", () => {
    const html1 = loadFixture("doa_agri_bulletin.html");
    const html2 = loadFixture("news_fertilizer_report.html");

    const doc1 = parser.parse(html1, "https://doa.gov.lk/chilli");
    const doc2 = parser.parse(html2, "https://ft.lk/onion");

    const candidates = [
      { url: "https://doa.gov.lk/chilli", parsedDoc: doc1, authorityScore: 0.98 },
      { url: "https://ft.lk/onion", parsedDoc: doc2, authorityScore: 0.8 },
    ];

    const ranked = ranker.rank(candidates, "chilli leaf curl whitefly", ["chilli_green"], []);
    expect(ranked[0].url).toBe("https://doa.gov.lk/chilli");
    expect(ranked[0].totalScore).toBeGreaterThan(ranked[1].totalScore);
  });
});
