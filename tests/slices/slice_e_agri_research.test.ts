import { describe, it, expect } from "vitest";
import { rootGraph } from "../../src/graphs/root/index.js";

describe("Vertical Slice E: Agriculture Deep Research", () => {
  it("executes 'Research recent Sri Lankan factors affecting onion prices' end-to-end", async () => {
    const userMessage = "Research recent Sri Lankan factors affecting onion prices.";
    const state = await rootGraph.execute(userMessage);

    // 1. Intent should be DEEP_RESEARCH
    expect(state.intent).toBe("DEEP_RESEARCH");

    // 2. Structured response should be 'research'
    expect(state.response?.type).toBe("research");
    if (state.response?.type === "research") {
      expect(state.response.topic).toBe(userMessage);
      expect(state.response.summary).toBeDefined();
      expect(state.response.keyFindings.length).toBeGreaterThan(0);
      // A failed/unavailable discovery must not be promoted into claims or sources.
      expect(state.response.sources.every((source) => source.url.startsWith("https://") && source.extractedText.length > 0)).toBe(true);

      // Verify actions affordances
      const actions = state.response.actions.map((a) => a.actionType);
      expect(actions).toContain("show_sources");
    }
  });
});
