import { describe, expect, it } from "vitest";
import { DeterministicAgriModelProvider } from "../../src/models/provider.js";

describe("multi-crop differential safety", () => {
  const provider = new DeterministicAgriModelProvider();

  it("never defaults an unknown crop to chilli", async () => {
    const extraction = await provider.extractObservations("Leaves have yellow spots and the plant is wilting.", "en");
    expect(extraction.crop).toBeUndefined();
    expect(extraction.observations.map((item) => item.concept)).toEqual(expect.arrayContaining(["leaf_yellowing", "leaf_spots", "wilting"]));
  });

  for (const [cropText, cropId] of [
    ["tomato", "tomato"], ["brinjal", "brinjal"], ["cabbage", "cabbage"], ["beans", "beans_green"],
    ["rice", "rice"], ["onion", "onion_big"], ["potato", "potato"],
  ] as const) {
    it(`generates a crop-specific, non-chilli differential for ${cropText}`, async () => {
      const extraction = await provider.extractObservations(`My ${cropText} has yellow spotted leaves and wilting after heavy rain.`, "en");
      expect(extraction.crop).toBe(cropId);
      const hypotheses = await provider.generateHypotheses(cropId, extraction.observations);
      expect(hypotheses.length).toBeGreaterThan(0);
      expect(hypotheses.every((item) => !item.name.includes("Chilli"))).toBe(true);
      expect(hypotheses.every((item) => item.confidenceScore === undefined)).toBe(true);
    });
  }

  it("asks a field-distribution question when leaf curl direction is irrelevant", async () => {
    const extraction = await provider.extractObservations("My tomato has dark leaf spots after heavy rain.", "en");
    const hypotheses = await provider.generateHypotheses("tomato", extraction.observations);
    const questions = await provider.generateCandidateQuestions("tomato", hypotheses, extraction.observations, "en");
    expect(questions[0].id).toBe("q_field_distribution");
    expect(questions[0].text).not.toContain("curling");
  });
});
