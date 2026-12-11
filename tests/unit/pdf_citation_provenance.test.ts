import { describe, expect, it } from "vitest";
import { EvidenceEvaluator } from "../../src/graphs/research/evidence.js";

describe("PDF citation-ready source cards", () => {
  it("keeps publication, page, organization, URL, and private object reference", () => {
    const cards = EvidenceEvaluator.generateSourceCards([{
      id: "doc_harti_week32", organization: "HARTI", title: "Weekly Food Commodities Bulletin",
      publishedAt: new Date("2026-08-06T00:00:00Z"), sourceType: "market_board",
      url: "https://www.harti.gov.lk/bulletin.pdf", authorityScore: 0.95,
      pageNumbers: [4, 9], storageObjectPath: "harti.gov.lk/2026/doc/revision/original.pdf",
    }], "tomato prices");
    expect(cards[0]).toMatchObject({ organization: "HARTI", publishedDate: "2026-08-06",
      pageNumbers: [4, 9], storageObjectPath: "harti.gov.lk/2026/doc/revision/original.pdf" });
  });
});
