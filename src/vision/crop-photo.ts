import { z } from "zod";
import { config } from "../config/index.js";
import { agriRAGTool } from "../tools/rag/index.js";

/**
 * Crop photo analysis using DeepSeek vision (`deepseek-flash`, OpenAI-compatible Chat Completions).
 *
 * Honesty rules baked in:
 *  - The model's output is labelled `vision_model_unverified`. It is a visual hypothesis, not a diagnosis.
 *  - Confidence is capped at 0.6 unless the model names a single, clearly visible symptom.
 *  - Every response carries a disclaimer and recommends confirmation by a Department of Agriculture
 *    extension officer or Agrarian Services before any pesticide or treatment is applied.
 *  - Advice is grounded in retrieved official documents (RAG). If nothing relevant is retrieved,
 *    the response says so instead of inventing treatment advice.
 */

export const CROP_PHOTO_MAX_BYTES = 4 * 1024 * 1024; // decoded image size limit
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const DEEPSEEK_VISION_MODEL = "deepseek-flash";
const CONFIDENCE_CAP_MULTI_SYMPTOM = 0.6;

export const CropPhotoRequestSchema = z.object({
  imageBase64: z.string().min(100).max(Math.ceil((CROP_PHOTO_MAX_BYTES * 4) / 3) + 16),
  mimeType: z.string().refine((m) => ALLOWED_MIME.has(m), "Unsupported image type (JPEG, PNG, WebP, GIF only)"),
  crop: z.string().trim().min(2).max(60).optional(),
  language: z.enum(["en", "si", "ta"]).default("en"),
  notes: z.string().trim().max(500).optional(),
});
export type CropPhotoRequest = z.infer<typeof CropPhotoRequestSchema>;

const CATEGORIES = [
  "fungal_disease", "bacterial_disease", "viral_disease", "pest_damage", "nutrient_deficiency",
  "water_stress", "flood_or_waterlogging", "wind_or_storm_damage", "heat_or_sun_scorch",
  "physical_or_mechanical_damage", "healthy", "unclear",
] as const;

const ModelOutputSchema = z.object({
  is_plant_photo: z.boolean(),
  visible_findings: z.array(z.object({
    category: z.enum(CATEGORIES),
    name: z.string(),
    confidence: z.number().min(0).max(1),
    visible_evidence: z.array(z.string()),
  })),
  image_quality_note: z.string(),
  overall_urgency: z.enum(["none", "monitor", "act_within_week", "act_immediately"]),
  safe_immediate_actions: z.array(z.string()),
  needs_expert_visit: z.boolean(),
});
export type CropPhotoModelOutput = z.infer<typeof ModelOutputSchema>;

const SYSTEM_PROMPT = `You are an agronomy assistant helping Sri Lankan farmers interpret a photo of a crop, a plant part, or field damage.
Rules:
- Describe only what is visibly present in the image. Do not invent symptoms.
- If the photo is not of a plant or the image is too blurry or dark to judge, set is_plant_photo accordingly and use category "unclear".
- Give at most 5 findings, each with a confidence between 0 and 1. Confidence must be low (<= 0.5) when evidence is weak or several causes look alike.
- Name specific diseases, pests or disorders only when the visible evidence supports it; otherwise describe the symptom.
- Disaster damage (flood, wind, storm, heat scorch, drought stress) is important: include it as a category when visible.
- safe_immediate_actions must be low-risk (inspect, remove affected leaves, improve drainage, water appropriately). Do NOT recommend specific pesticide names or doses.
- Respond with a single JSON object only, matching this shape:
{"is_plant_photo": boolean,
 "visible_findings": [{"category": one of ${CATEGORIES.join("|")}, "name": string, "confidence": number, "visible_evidence": [string]}],
 "image_quality_note": string,
 "overall_urgency": "none"|"monitor"|"act_within_week"|"act_immediately",
 "safe_immediate_actions": [string],
 "needs_expert_visit": boolean}`;

export function sniffImageMime(bytes: Buffer): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  if (bytes.length >= 6 && (bytes.subarray(0, 6).toString("ascii") === "GIF87a" || bytes.subarray(0, 6).toString("ascii") === "GIF89a")) return "image/gif";
  return null;
}

/** Parses model text into the strict schema. Exported for unit tests. */
export function parseModelOutput(raw: string): CropPhotoModelOutput {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("VISION_PARSE_FAILED: no JSON object in model output");
  const parsed = ModelOutputSchema.parse(JSON.parse(raw.slice(start, end + 1)));
  // Models often exceed requested lengths. Truncate instead of rejecting a useful answer.
  const clip = (text: string, max: number) => text.trim().slice(0, max);
  parsed.visible_findings = parsed.visible_findings.slice(0, 5).map((f) => ({
    ...f,
    name: clip(f.name, 120),
    visible_evidence: f.visible_evidence.slice(0, 6).map((e) => clip(e, 200)),
  }));
  parsed.safe_immediate_actions = parsed.safe_immediate_actions.slice(0, 5).map((a) => clip(a, 200));
  parsed.image_quality_note = clip(parsed.image_quality_note, 300);
  // Cap confidence when several different findings are reported at once.
  if (parsed.visible_findings.length > 1) {
    parsed.visible_findings = parsed.visible_findings.map((f) => ({
      ...f, confidence: Math.min(f.confidence, CONFIDENCE_CAP_MULTI_SYMPTOM),
    }));
  }
  return parsed;
}

async function callDeepSeekVision(imageDataUrl: string, userText: string): Promise<string> {
  if (!config.deepseekApiKey) throw new Error("VISION_UNAVAILABLE: DEEPSEEK_API_KEY is not configured");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const res = await fetch(`${config.deepseekBaseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.deepseekApiKey}` },
      body: JSON.stringify({
        model: DEEPSEEK_VISION_MODEL,
        temperature: 0,
        max_tokens: 1200,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: userText },
              { type: "image_url", image_url: { url: imageDataUrl, detail: "original" } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      // Never echo provider error bodies (may contain account details) — status only.
      throw new Error(`VISION_PROVIDER_ERROR: HTTP ${res.status}`);
    }
    const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = json.choices?.[0]?.message?.content;
    if (!content) throw new Error("VISION_PROVIDER_ERROR: empty response");
    return content;
  } finally {
    clearTimeout(timer);
  }
}

export interface CropPhotoAnalysis {
  classificationSource: "vision_model_unverified";
  model: string;
  isPlantPhoto: boolean;
  findings: CropPhotoModelOutput["visible_findings"];
  imageQualityNote: string;
  overallUrgency: CropPhotoModelOutput["overall_urgency"];
  safeImmediateActions: string[];
  needsExpertVisit: boolean;
  officialGuidance: { title?: string; url: string; sourceOrganization?: string; excerpt: string }[];
  guidanceStatus: "found" | "no_relevant_official_guidance";
  disclaimer: string;
}

export const CROP_PHOTO_DISCLAIMER =
  "This is an automated visual assessment from a photo, not a confirmed diagnosis. Confirm with a Department of Agriculture extension officer or Agrarian Services Centre before applying any pesticide or treatment. Follow label instructions and government guidance.";

export async function analyzeCropPhoto(input: CropPhotoRequest): Promise<CropPhotoAnalysis> {
  const bytes = Buffer.from(input.imageBase64, "base64");
  if (bytes.length === 0 || bytes.length > CROP_PHOTO_MAX_BYTES) {
    throw new Error(`INVALID_IMAGE: image must be between 1 byte and ${CROP_PHOTO_MAX_BYTES} bytes after decoding`);
  }
  const sniffed = sniffImageMime(bytes);
  if (!sniffed) throw new Error("INVALID_IMAGE: file content is not a JPEG, PNG, WebP or GIF image");
  if (sniffed !== input.mimeType) throw new Error("INVALID_IMAGE: declared mimeType does not match file content");

  const userText = [
    `Crop hint from farmer: ${input.crop ?? "not provided"}.`,
    input.notes ? `Farmer's notes: ${input.notes}` : "",
    `Respond in English JSON fields (the app will translate). Language preference: ${input.language}.`,
  ].filter(Boolean).join("\n");

  const raw = await callDeepSeekVision(`data:${input.mimeType};base64,${input.imageBase64}`, userText);
  const output = parseModelOutput(raw);

  // Ground advice in official documents only. Query uses the top findings, not raw model prose.
  const topFindings = output.visible_findings.filter((f) => f.category !== "healthy").slice(0, 2);
  let officialGuidance: CropPhotoAnalysis["officialGuidance"] = [];
  if (topFindings.length > 0) {
    const query = `${input.crop ?? ""} ${topFindings.map((f) => f.name).join(" ")} management control advice`.trim();
    try {
      // Crop goes into the query text only: the RAG `crop` field is a strict commodity-table filter and
      // would reject crops that are not priced commodities (e.g. "Paddy"), dropping all guidance.
      const hits = await agriRAGTool.retrieve({ query, topK: 4, limit: 4 });
      officialGuidance = hits.map((h) => ({
        title: h.title, url: h.url, sourceOrganization: h.sourceOrganization,
        excerpt: h.text.slice(0, 400),
      }));
    } catch (err: any) {
      // Guidance is optional; a retrieval failure must not hide the visual assessment, but it is logged.
      console.warn(`[vision] RAG grounding failed: ${err?.message ?? err}`);
      officialGuidance = [];
    }
  }

  return {
    classificationSource: "vision_model_unverified",
    model: DEEPSEEK_VISION_MODEL,
    isPlantPhoto: output.is_plant_photo,
    findings: output.visible_findings,
    imageQualityNote: output.image_quality_note,
    overallUrgency: output.overall_urgency,
    safeImmediateActions: output.safe_immediate_actions,
    needsExpertVisit: output.needs_expert_visit || output.overall_urgency === "act_immediately",
    officialGuidance,
    guidanceStatus: officialGuidance.length > 0 ? "found" : "no_relevant_official_guidance",
    disclaimer: CROP_PHOTO_DISCLAIMER,
  };
}
