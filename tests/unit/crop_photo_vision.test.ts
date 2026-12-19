import { describe, expect, it } from "vitest";
import { CropPhotoRequestSchema, parseModelOutput, photoObservation, sniffImageMime, type CropPhotoAnalysis } from "../../src/vision/crop-photo.js";

const validOutput = {
  is_plant_photo: true,
  visible_findings: [
    { category: "fungal_disease", name: "Leaf blight-like lesions", confidence: 0.8, visible_evidence: ["brown lesions on leaf margin"] },
    { category: "water_stress", name: "Wilting", confidence: 0.7, visible_evidence: ["drooping leaves"] },
  ],
  image_quality_note: "Clear, well lit.",
  overall_urgency: "act_within_week",
  safe_immediate_actions: ["Remove heavily affected leaves", "Check field drainage"],
  needs_expert_visit: true,
};

describe("crop photo vision: image validation", () => {
  it("detects JPEG, PNG, WebP and GIF by file content", () => {
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe("image/jpeg");
    expect(sniffImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffImageMime(Buffer.from("RIFF0000WEBPVP8 ", "ascii"))).toBe("image/webp");
    expect(sniffImageMime(Buffer.from("GIF89a....", "ascii"))).toBe("image/gif");
  });

  it("rejects non-image content even if the declared type is an image", () => {
    expect(sniffImageMime(Buffer.from("<html>not an image</html>", "ascii"))).toBeNull();
  });

  it("keeps the photo check alone unless the app asks for research, and takes the session and stream to continue it", () => {
    const photo = { imageBase64: "A".repeat(200), mimeType: "image/jpeg" };
    expect(CropPhotoRequestSchema.parse(photo)).toMatchObject({ research: false, language: "en" });
    expect(CropPhotoRequestSchema.safeParse({ ...photo, runId: "run_abc123", sessionId: "sess_12345678", research: true }).success).toBe(true);
    expect(CropPhotoRequestSchema.safeParse({ ...photo, runId: "../../etc" }).success).toBe(false);
    expect(CropPhotoRequestSchema.safeParse({ ...photo, sessionId: "x" }).success).toBe(false);
  });

  it("rejects unsupported declared MIME types at the request schema", () => {
    const parsed = CropPhotoRequestSchema.safeParse({ imageBase64: "A".repeat(200), mimeType: "application/pdf" });
    expect(parsed.success).toBe(false);
  });
});

describe("crop photo vision: research agent handover", () => {
  it("passes what the photo check saw to the research agent without the advice it wrote", () => {
    const analysis: CropPhotoAnalysis = {
      classificationSource: "vision_model_unverified", model: "deepseek-flash", isPlantPhoto: true,
      findings: [{ category: "fungal_disease", name: "Stem lesion", confidence: 0.55, visible_evidence: ["Dark brown lesion on the main stem"] }],
      imageQualityNote: "Blurry.", overallUrgency: "act_within_week", safeImmediateActions: ["Inspect the stem."], needsExpertVisit: true,
      officialGuidance: [], guidanceStatus: "no_relevant_official_guidance", disclaimer: "Not a diagnosis.", clarificationQuestions: [],
    };
    const observation = photoObservation(analysis);
    expect(observation).toEqual({
      findings: [{ category: "fungal_disease", name: "Stem lesion", confidence: 0.55, visible_evidence: ["Dark brown lesion on the main stem"] }],
      imageQualityNote: "Blurry.",
    });
    // The agent's copy is its own: a later change to the analysis does not change what the case remembers.
    analysis.findings[0].visible_evidence.push("changed later");
    expect(observation.findings[0].visible_evidence).toEqual(["Dark brown lesion on the main stem"]);
  });
});

describe("crop photo vision: model output contract", () => {
  it("parses a valid model JSON response wrapped in prose", () => {
    const parsed = parseModelOutput(`Here is the result: ${JSON.stringify(validOutput)} Thanks.`);
    expect(parsed.visible_findings).toHaveLength(2);
    expect(parsed.overall_urgency).toBe("act_within_week");
  });

  it("caps confidence when several findings are reported at once", () => {
    const parsed = parseModelOutput(JSON.stringify(validOutput));
    for (const f of parsed.visible_findings) expect(f.confidence).toBeLessThanOrEqual(0.6);
  });

  it("keeps confidence for a single clearly visible finding", () => {
    const single = { ...validOutput, visible_findings: [validOutput.visible_findings[0]] };
    const parsed = parseModelOutput(JSON.stringify(single));
    expect(parsed.visible_findings[0].confidence).toBe(0.8);
  });

  it("truncates over-long model text and list items instead of rejecting the answer", () => {
    const long = { ...validOutput, safe_immediate_actions: Array.from({ length: 7 }, (_, i) => `action ${i} ` + "x".repeat(300)),
      visible_findings: [{ ...validOutput.visible_findings[0], name: "n".repeat(400) }] };
    const parsed = parseModelOutput(JSON.stringify(long));
    expect(parsed.visible_findings[0].name.length).toBe(120);
    expect(parsed.safe_immediate_actions).toHaveLength(5);
    expect(parsed.safe_immediate_actions[0].length).toBeLessThanOrEqual(200);
  });

  it("rejects output without JSON or with unknown categories", () => {
    expect(() => parseModelOutput("no json here")).toThrow(/VISION_PARSE_FAILED/);
    const bad = { ...validOutput, visible_findings: [{ ...validOutput.visible_findings[0], category: "magic_cure" }] };
    expect(() => parseModelOutput(JSON.stringify(bad))).toThrow();
  });

  it("marks malformed localized JSON as a model response failure", () => {
    expect(() => parseModelOutput('{"visible_findings":["ගංවතුර" "unclear"]}')).toThrow(/VISION_PARSE_FAILED/);
  });
});
