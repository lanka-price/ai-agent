import { describe, it, expect } from "vitest";
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";
import { DeterministicAgriModelProvider } from "../../src/models/provider.js";

describe("Crop Investigation Question Scoring & Invariants", () => {
  const runner = new CropInvestigationGraphRunner();
  const provider = new DeterministicAgriModelProvider();

  it("scores candidate questions prioritizing high information gain and diagnostic importance", () => {
    const candidates = [
      {
        id: "q_minor",
        text: "What color was your fertilizer bag?",
        expectedInformationGain: 0.1,
        diagnosticImportance: 0.1,
        safetyImportance: 0.1,
        userEffort: 0.8,
      },
      {
        id: "q_curl_direction",
        text: "Are leaves curling upwards (boat shape) or downwards?",
        expectedInformationGain: 0.95,
        diagnosticImportance: 0.95,
        safetyImportance: 0.8,
        userEffort: 0.1,
      },
    ];

    const scored = runner.scoreQuestions(candidates, []);
    expect(scored[0].id).toBe("q_curl_direction");
    expect(scored[0].totalScore).toBeGreaterThan(scored[1].totalScore);
  });

  it("penalizes duplicate or already-asked questions with severe repetition penalty", () => {
    const candidates = [
      {
        id: "q_curl_direction",
        text: "Are leaves curling upwards (boat shape) or downwards?",
        expectedInformationGain: 0.95,
        diagnosticImportance: 0.95,
        safetyImportance: 0.8,
        userEffort: 0.1,
      },
      {
        id: "q_stunting",
        text: "Is plant stunting observed?",
        expectedInformationGain: 0.7,
        diagnosticImportance: 0.7,
        safetyImportance: 0.5,
        userEffort: 0.1,
      },
    ];

    // Mark q_curl_direction as already asked
    const alreadyAsked = ["Are leaves curling upwards (boat shape) or downwards?"];
    const scored = runner.scoreQuestions(candidates, alreadyAsked);

    // Now q_stunting should win and q_curl_direction is excluded to enforce duplicate target = 0
    expect(scored[0].id).toBe("q_stunting");
    expect(scored.find((s) => s.id === "q_curl_direction")).toBeUndefined();
  });

  it("calculates genuine case understanding >= 0.95 when all discriminators are confirmed", async () => {
    const observations = [
      { concept: "leaf_curling", value: true },
      { concept: "white_insects_underneath_leaf", value: true },
      { concept: "curl_direction", value: "upward" },
    ];

    const score = await provider.evaluateCaseUnderstanding(observations, []);
    expect(score).toBeGreaterThanOrEqual(0.95);
  });

  it("returns < 0.95 when key discriminators are missing (never fake 0.95)", async () => {
    const incompleteObservations = [
      { concept: "leaf_curling", value: true },
    ];

    const score = await provider.evaluateCaseUnderstanding(incompleteObservations, []);
    expect(score).toBeLessThan(0.95);
  });
});
