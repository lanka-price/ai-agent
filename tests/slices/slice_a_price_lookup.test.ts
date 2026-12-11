import { describe, it, expect } from "vitest";
import { rootGraph } from "../../src/graphs/root/index.js";

describe("Vertical Slice A: Direct Price Lookup", () => {
  it("executes 'What is today's chilli price in Dambulla?' via DB tool without invoking research agent", async () => {
    const userMessage = "What is today's chilli price in Dambulla?";
    const state = await rootGraph.execute(userMessage);

    // 1. Intent should be PRICE_LOOKUP
    expect(state.intent).toBe("PRICE_LOOKUP");

    // 2. Structured response should be of type 'price'
    expect(state.response?.type).toBe("price");
    if (state.response?.type === "price") {
      expect(state.response.product.name).toContain("Chilli");
      expect(state.response.market.name).toContain("Dambulla");
      expect(state.response.modalPrice).toBeGreaterThan(0);
      expect(state.response.unit).toBe("Rs/kg");
      expect(state.response.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(state.response.isAvailable).toBe(true);
    }

    // 3. Provenance evidence originates from price_db, NOT web search
    expect(state.evidence.length).toBeGreaterThan(0);
    expect(state.evidence[0].type).toBe("price_db");
    expect(state.sources.length).toBe(0); // No research agent or web search required
  });
});
