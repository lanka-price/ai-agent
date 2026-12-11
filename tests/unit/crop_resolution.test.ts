import { describe, it, expect } from "vitest";
import { determineCropResolution, normalizeHypotheses } from "../../src/application/services/crop/reasoning.js";

describe("Crop Investigation Resolution Separation", () => {
  it("caseUnderstanding >= 0.95 remains partially resolved when causes compete", () => {
    const hypotheses = normalizeHypotheses("chilli_green", [
      {
        id: "hyp_chilcv",
        name: "Chilli Leaf Curl Virus (ChiLCV) via Whitefly",
        category: "viral disease",
        strength: "strong",
        confidenceScore: 0.92,
        evidenceFor: ["leaf_curl_upward", "vein_clearing", "pest_whitefly"],
        evidenceAgainst: [],
        missingEvidence: [],
      },
      {
        id: "hyp_thrips",
        name: "Chilli Thrips Damage (Scirtothrips dorsalis)",
        category: "pest",
        strength: "strong", // Competing strong hypothesis!
        confidenceScore: 0.85,
        evidenceFor: ["leaf_curl_upward", "stunting"],
        evidenceAgainst: [],
        missingEvidence: [],
      },
    ]);

    expect(hypotheses).toHaveLength(2);
    expect(hypotheses.every((item) => item.status === "supported")).toBe(true);
    expect(determineCropResolution("chilli_green", 0.96, hypotheses, 2)).toBe("PARTIALLY_RESOLVED");
  });
});
