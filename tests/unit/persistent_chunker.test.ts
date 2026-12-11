import { describe, expect, it } from "vitest";
import { DocumentChunker } from "../../src/search/indexing/chunker.js";

describe("Persistent document chunking", () => {
  it("preserves table headers and rows while discarding empty presentation tables", () => {
    const chunks = new DocumentChunker().chunkDocument({
      metadata: { title: "Tomato market bulletin", language: "en", openGraph: {}, jsonLd: [] },
      mainContent: "Tomato prices and arrivals are reported for the selected wholesale markets. ".repeat(8),
      links: [],
      tables: [
        { caption: "Wholesale prices", headers: ["Market", "Price", "Unit"], rows: [["Dambulla", "235", "Rs/kg"]], rowCount: 1 },
        { headers: [], rows: [["", ""]], rowCount: 1 },
      ],
    });
    const tableRows = chunks.filter((chunk) => chunk.metadata.contentKind === "table_row");
    expect(tableRows).toHaveLength(1);
    expect(tableRows[0].content).toContain("Market: Dambulla");
    expect(tableRows[0].content).toContain("Price: 235");
    expect(tableRows[0].content).toContain("Unit: Rs/kg");
  });

  it("keeps Sinhala and Tamil Unicode intact across bounded chunks", () => {
    const text = `${"තක්කාලි මිල සහ සැපයුම පිළිබඳ නිල වාර්තාව. ".repeat(80)}\n\n${"தக்காளி விலை மற்றும் வழங்கல் அறிக்கை. ".repeat(80)}`;
    const chunks = new DocumentChunker().chunkText(text, 500, 50);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.map((chunk) => chunk.content).join(" ")).toContain("තක්කාලි");
    expect(chunks.map((chunk) => chunk.content).join(" ")).toContain("தக்காளி");
  });
});
