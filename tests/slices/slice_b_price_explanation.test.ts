import { describe, it, expect } from "vitest";
import { rootGraph } from "../../src/graphs/root/index.js";

describe("Vertical Slice B: Price Explanation", () => {
  it("executes 'Why did tomato prices rise this month?' through DB, analytics, research, and verification", async () => {
    const userMessage = "Why did tomato prices rise this month in Dambulla?";
    const state = await rootGraph.execute(userMessage);

    // 1. Intent should be PRICE_EXPLANATION
    expect(state.intent).toBe("PRICE_EXPLANATION");

    // 2. Structured response should be 'trend'
    expect(state.response?.type).toBe("trend");
    if (state.response?.type === "trend") {
      expect(state.response.product.name).toContain("Tomato");
      expect(Number.isFinite(state.response.percentageChange)).toBe(true);
      expect(["up", "down", "stable"]).toContain(state.response.direction);
      expect(state.response.explanation).toBeDefined();
      expect(state.response.explanation).toContain("Dambulla");
    }

    // 3. Price evidence is real; unconfigured weather must not become evidence.
    const evidenceTypes = state.evidence.map((e) => e.type);
    expect(evidenceTypes).toContain("price_db");
    expect(evidenceTypes).not.toContain("weather");
    expect(state.toolResults.find((result) => result.toolName === "get_weather_data")?.success).toBe(false);

    // 4. Claims are verified
    expect(state.claims.length).toBeGreaterThan(0);
  }, 60_000);
});
