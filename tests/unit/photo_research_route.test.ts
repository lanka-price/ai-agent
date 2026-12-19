import { describe, expect, it, vi, beforeEach } from "vitest";
import { once } from "node:events";
import { ModelProviderUnavailableError } from "../../src/models/runtime-provider.js";

const analysis = {
  classificationSource: "vision_model_unverified", model: "deepseek-flash", isPlantPhoto: true,
  findings: [{ category: "fungal_disease", name: "Stem lesion", confidence: 0.55, visible_evidence: ["Dark brown lesion on the main stem"] }],
  imageQualityNote: "Blurry.", overallUrgency: "act_within_week", safeImmediateActions: ["Inspect the stem."], needsExpertVisit: true,
  officialGuidance: [{ title: "Bacterial wilt", url: "https://doa.gov.lk/hordi-crop-tomato/", sourceOrganization: "Department of Agriculture, Sri Lanka", excerpt: "Dark streaks inside the stem." }],
  guidanceStatus: "found", disclaimer: "This is an automated visual assessment from a photo, not a confirmed diagnosis.",
  clarificationQuestions: ["What crop is this, and where is the field?"],
};
const researched = {
  requestId: "req_photo", sessionId: "sess_photo_1", intent: "CROP_INVESTIGATION", language: "en",
  response: { type: "answer" as const, language: "en", content: "Remove the affected leaves.", limitations: ["The cause is not confirmed by a test."] },
  claims: [], evidenceCount: 2, sourceCount: 2, toolTrace: ["read_crop_guide"], decideToolCounts: [1, 2],
  execution: { nodes: ["prepare_request"], edges: [], stopReason: "answer_presented" }, usage: { inputTokens: 1, outputTokens: 1, estimated: false },
};

vi.mock("../../src/vision/crop-photo.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/vision/crop-photo.js")>(),
  analyzeCropPhoto: vi.fn(),
}));
vi.mock("../../src/models/runtime-provider.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/models/runtime-provider.js")>(),
  createModelProvider: vi.fn(() => { throw new Error("the research agent is replaced in this test"); }),
}));
vi.mock("../../src/graphs/farmer/runtime.js", () => ({ handleFarmerQuery: vi.fn() }));

import { analyzeCropPhoto, PHOTO_QUESTION } from "../../src/vision/crop-photo.js";
import { handleFarmerQuery } from "../../src/graphs/farmer/runtime.js";

const photo = { imageBase64: "A".repeat(200), mimeType: "image/jpeg" };

async function post(body: Record<string, unknown>) {
  const { app } = await import("../../src/api/server.js");
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected an HTTP listener");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/ai/vision/crop`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8_000),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

beforeEach(() => {
  vi.mocked(analyzeCropPhoto).mockReset().mockResolvedValue(analysis);
  vi.mocked(handleFarmerQuery).mockReset().mockResolvedValue(researched as never);
});

describe("photo check endpoint with the research agent", () => {
  it("returns the photo check alone to an app that did not ask for research", async () => {
    const { status, body } = await post({ ...photo, language: "si", crop: "Tomato" });

    expect(status).toBe(200);
    expect(body).toMatchObject({ isPlantPhoto: true, findings: analysis.findings, disclaimer: analysis.disclaimer, guidanceStatus: "found" });
    expect(body).not.toHaveProperty("response");
    expect(body).not.toHaveProperty("researchNote");
    expect(handleFarmerQuery).not.toHaveBeenCalled();
  });

  it("continues a plant photo into the research agent and returns its answer; the answer's own caveat is not duplicated", async () => {
    const { status, body } = await post({ ...photo, language: "en", crop: "Tomato", research: true, runId: "run_abc123", sessionId: "sess_12345678" });

    expect(status).toBe(200);
    expect(handleFarmerQuery).toHaveBeenCalledWith({
      message: PHOTO_QUESTION.en, sessionId: "sess_12345678", language: "en", runId: "run_abc123",
      photo: {
        crop: "Tomato", imageQualityNote: "Blurry.",
        findings: [{ category: "fungal_disease", name: "Stem lesion", confidence: 0.55, visible_evidence: ["Dark brown lesion on the main stem"] }],
      },
    });
    expect(body).toMatchObject({
      requestId: "req_photo", isPlantPhoto: true, sessionId: "sess_photo_1", intent: "CROP_INVESTIGATION", evidenceCount: 2,
      response: { type: "answer", content: "Remove the affected leaves.", limitations: ["The cause is not confirmed by a test."] },
    });
    expect(body).not.toHaveProperty("researchNote");
  });

  it("adds the standing photo disclaimer when the answer does not say the cause is unconfirmed", async () => {
    vi.mocked(handleFarmerQuery).mockResolvedValue({ ...researched, response: { type: "answer", language: "en", content: "Remove the affected leaves.", limitations: [] } } as never);

    const { body } = await post({ ...photo, research: true });

    expect(body.response).toMatchObject({ limitations: [analysis.disclaimer] });
  });

  it("opens a session for the case when the app has none yet", async () => {
    await post({ ...photo, research: true });

    expect(handleFarmerQuery).toHaveBeenCalledWith(expect.objectContaining({ sessionId: expect.stringMatching(/^sess_[0-9a-f-]{36}$/) }));
  });

  it("sends the farmer's words with the photo instead of the standing question", async () => {
    await post({ ...photo, language: "ta", research: true, notes: "  இலைகள் மஞ்சளாகுகின்றன  " });

    expect(handleFarmerQuery).toHaveBeenCalledWith(expect.objectContaining({ message: "இலைகள் மஞ்சளாகுகின்றன", language: "ta" }));
  });

  it("does not start research for a photo that is not a plant or is too unclear", async () => {
    vi.mocked(analyzeCropPhoto).mockResolvedValue({ ...analysis, isPlantPhoto: false, findings: [] });

    const { body } = await post({ ...photo, research: true, runId: "run_abc123" });

    expect(body.isPlantPhoto).toBe(false);
    expect(body).not.toHaveProperty("response");
    expect(handleFarmerQuery).not.toHaveBeenCalled();
  });

  it("shows the photo check alone, with a note, when the fuller answer fails for another reason", async () => {
    vi.mocked(handleFarmerQuery).mockRejectedValue(new Error("structured output failed"));

    const { status, body } = await post({ ...photo, language: "si", research: true });

    expect(status).toBe(200);
    expect(body.isPlantPhoto).toBe(true);
    expect(body).not.toHaveProperty("response");
    expect(String(body.researchNote)).toMatch(/මුළු|උපදෙස්/);
  });

  it("answers a model outage after a photo with the same typed error as the Ask endpoint", async () => {
    vi.mocked(handleFarmerQuery).mockRejectedValue(new ModelProviderUnavailableError("Provider unavailable"));

    const { status, body } = await post({ ...photo, research: true });

    expect(status).toBe(503);
    expect(body).toEqual({ error: "MODEL_PROVIDER_UNAVAILABLE", requestId: expect.any(String) });
  });
});
