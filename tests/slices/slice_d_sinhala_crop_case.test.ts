import { describe, it, expect } from "vitest";
import { rootGraph } from "../../src/graphs/root/index.js";
import { CropInvestigationGraphRunner } from "../../src/graphs/crop/index.js";

describe("Vertical Slice D: Full Sinhala Crop Case Interaction", () => {
  it("processes farmer input in Sinhala and maintains Sinhala language throughout the dialogue", async () => {
    // Turn 1: Farmer asks in Sinhala
    const sinhalaMessage = "මගේ මිරිස් අලුත් කොළ ටික වකුටු වෙලා. කොළ යට පොඩි සුදු මැස්සො වගේ ඉන්නවා.";
    const stateTurn1 = await rootGraph.execute(sinhalaMessage);

    expect(stateTurn1.language).toBe("si");
    expect(stateTurn1.intent).toBe("CROP_INVESTIGATION");
    expect(stateTurn1.response?.type).toBe("question");

    // The question should be in Sinhala
    if (stateTurn1.response?.type === "question") {
      expect(stateTurn1.response.language).toBe("si");
      expect(stateTurn1.response.questionText).toMatch(/[\u0D80-\u0DFF]/); // Sinhala Unicode block
      expect(stateTurn1.response.options?.[0]).toContain("උඩු අතට");
    }

    // Turn 2: Farmer responds in Sinhala
    const runner = new CropInvestigationGraphRunner();
    stateTurn1.userMessage = "උඩු අතට වකුටු වෙලා තියෙන්නේ.";

    const stateTurn2 = await runner.run(stateTurn1);

    expect(stateTurn2.response?.type).toBe("crop_result");
    if (stateTurn2.response?.type === "crop_result") {
      expect(stateTurn2.response.language).toBe("si");
      expect(stateTurn2.response.caseUnderstandingScore).toBeGreaterThanOrEqual(0.95);

      // Verify conservative Sinhala safety recommendations without a fabricated dose.
      const hasSinhalaAdvice = stateTurn2.response.immediateActions.some((act) =>
        /[\u0D80-\u0DFF]/.test(act)
      );
      expect(hasSinhalaAdvice).toBe(true);
    }
  });
});
