import { describe, it, expect } from "vitest";
import { rootGraph } from "../../src/graphs/root/index.js";
import { PriceTools } from "../../src/tools/price/index.js";

describe("Strict Invariant: Zero Price Hallucination", () => {
  it("returns explicit unverified message when querying a nonexistent product", async () => {
    const res = await PriceTools.getCurrentPrice({
      productId: "dragon_fruit_xyz",
      marketId: "dambulla_dec",
    });

    expect(res.found).toBe(false);
    expect(res.message).toBe("Unknown commodity: dragon_fruit_xyz");
    expect(res.data).toBeUndefined();
  });

  it("returns explicit unverified message when querying a nonexistent market", async () => {
    const res = await PriceTools.getCurrentPrice({
      productId: "chilli_green",
      marketId: "mars_colony_market",
    });

    expect(res.found).toBe(false);
    expect(res.message).toBe("Unknown market: mars_colony_market");
    expect(res.data).toBeUndefined();
  });

  it("ensures end-to-end Root Graph execution never hallucinates numbers for unknown crops", async () => {
    const state = await rootGraph.execute("What is the price of dragonfruit in Hambantota?");
    expect(state.response?.type).toBe("answer");
    if (state.response?.type === "answer") {
      expect(state.response.content).toContain("Unknown commodity: dragonfruit");
      // Ensure no hallucinated price amounts (like Rs. 500) appear in response
      expect(state.response.content).not.toMatch(/Rs\.\s*\d+/);
    }
  });
});
