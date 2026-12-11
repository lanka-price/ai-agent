import { describe, it, expect } from "vitest";
import { rootGraph } from "../../src/graphs/root/index.js";
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";

describe("Vertical Slice C: Interactive Crop Investigation with Interrupt/Resume", () => {
  it("investigates chilli leaf problem adaptively with human-in-the-loop clarification", async () => {
    // Turn 1: Farmer reports initial problem
    const messageTurn1 = "My chilli new leaves are curling and small white insects are underneath.";
    const stateTurn1 = await rootGraph.execute(messageTurn1);

    expect(stateTurn1.intent).toBe("CROP_INVESTIGATION");
    expect(stateTurn1.cropInvestigation).toBeDefined();

    // System should generate observations
    const obsConcepts = stateTurn1.cropInvestigation?.observations.map((o) => o.concept);
    expect(obsConcepts).toContain("leaf_curling");
    expect(obsConcepts).toContain("white_insects_underneath_leaf");

    // Case understanding is incomplete (< 0.95), so system interrupts with a single question
    expect(stateTurn1.cropInvestigation?.status).toBe("WAITING_FOR_USER");
    expect(stateTurn1.response?.type).toBe("question");

    if (stateTurn1.response?.type === "question") {
      expect(stateTurn1.response.turnIndex).toBe(1);
      expect(stateTurn1.response.questionText).toBeDefined();
      expect(stateTurn1.response.options?.length).toBeGreaterThan(0);
    }

    // Turn 2: Farmer answers the clarifying question (Resume flow)
    const runner = new CropInvestigationGraphRunner();
    stateTurn1.userMessage = "The leaves are curling upwards like a boat.";

    const stateTurn2 = await runner.run(stateTurn1);

    // After confirming upward curl direction + whiteflies + curling,
    // case understanding completeness genuinely reaches >= 0.95
    expect(stateTurn2.cropInvestigation?.caseUnderstanding).toBeGreaterThanOrEqual(0.95);
    expect(["RESOLVED", "PARTIALLY_RESOLVED"]).toContain(stateTurn2.cropInvestigation?.status);

    // Structured response should now be 'crop_result'
    expect(stateTurn2.response?.type).toBe("crop_result");
    if (stateTurn2.response?.type === "crop_result") {
      expect(stateTurn2.response.crop).toBe("chilli_green");
      expect(stateTurn2.response.caseUnderstandingScore).toBeGreaterThanOrEqual(0.95);
      expect(stateTurn2.response.immediateActions.length).toBeGreaterThan(0);
      expect(stateTurn2.response.preventionAdvice.length).toBeGreaterThan(0);

      // Verify ChiLCV (viral disease) is identified
      const viralHyp = stateTurn2.response.topHypotheses.find((h) => h.category === "viral disease");
      expect(viralHyp).toBeDefined();
      expect(viralHyp?.strength).toBe("strong");

      // Verify frontend actions affordances
      const actionTypes = stateTurn2.response.actions.map((a) => a.actionType);
      expect(actionTypes).toContain("show_sources");
      expect(actionTypes).toContain("upload_photo");
    }
  });
});
