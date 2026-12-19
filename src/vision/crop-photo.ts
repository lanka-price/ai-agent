import { z } from "zod";
import { config } from "../config/index.js";
import { agriRAGTool } from "../tools/rag/index.js";
import { classifySourceUrl } from "../ingestion/source-policy.js";
import { HtmlCleaner } from "../search/html/cleaner.js";
import { isFixtureReference } from "../ingestion/fixture-guard.js";
import { FetchEngine } from "../search/fetch/engine.js";
import { cropByName, DOA_NAME, matchingSections, readCropGuide, tellingWords } from "../graphs/farmer/official-guides.js";
import type { PhotoObservation } from "../graphs/farmer/types.js";

/**
 * Crop photo analysis using DeepSeek vision (`deepseek-flash`, OpenAI-compatible Chat Completions).
 *
 * Honesty rules baked in:
 *  - The model's output is labelled `vision_model_unverified`. It is a visual hypothesis, not a diagnosis.
 *  - Confidence is capped at 0.6 unless the model names a single, clearly visible symptom.
 *  - Every response carries a disclaimer and recommends confirmation by a Department of Agriculture
 *    extension officer or Agrarian Services before any pesticide or treatment is applied.
 *  - Guidance comes from the crop's official Department of Agriculture guide when the crop has one and an
 *    entry matches what the photo shows; otherwise from retrieved official documents (RAG). Documents that
 *    do not concern the observed problem are dropped. If nothing relevant is left, the response says so
 *    instead of inventing treatment advice.
 */

export const CROP_PHOTO_MAX_BYTES = 4 * 1024 * 1024; // decoded image size limit
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const DEEPSEEK_VISION_MODEL = "deepseek-flash";
const CONFIDENCE_CAP_MULTI_SYMPTOM = 0.6;
/** A document that mentions agriculture without being about a crop problem: course outlines, data standards. */
const OFF_TOPIC_DOCUMENT = /Microsoft Word|\.docx?\b|benchmark|syllab|curricul|interoperability|data dictionary|data framework|thesis|proceedings|\bSection: Table \d+\b|faculty of agriculture|department of crop science|centre of excellence|teaching and research|undergraduate|postgraduate|\| home \|/i;
const TREATMENT_INSTRUCTION = /pesticid|fungicid|insecticid|herbicid|\b(?:spray|drench|dose)\b|\d+\s*(?:ml|mg|g)\s*\/|පළිබෝධනාශක|දිලීරනාශක|ඉසින්න|பூச்சிக்கொல்லி|தெளிக்க/i;

export const CropPhotoRequestSchema = z.object({
  imageBase64: z.string().min(100).max(Math.ceil((CROP_PHOTO_MAX_BYTES * 4) / 3) + 16),
  mimeType: z.string().refine((m) => ALLOWED_MIME.has(m), "Unsupported image type (JPEG, PNG, WebP, GIF only)"),
  crop: z.string().trim().min(2).max(60).optional(),
  language: z.enum(["en", "si", "ta"]).default("en"),
  notes: z.string().trim().max(500).optional(),
  /** Continue from the photo check into the research agent, so the farmer gets the guide-based answer. */
  research: z.boolean().default(false),
  /** Identifies the progress stream the phone is already watching. */
  runId: z.string().regex(/^run_[A-Za-z0-9_-]{4,80}$/).optional(),
  sessionId: z.string().min(8).max(120).optional(),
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
  let parsed: CropPhotoModelOutput;
  try {
    parsed = ModelOutputSchema.parse(JSON.parse(raw.slice(start, end + 1)));
  } catch {
    throw new Error("VISION_PARSE_FAILED: malformed or incomplete JSON");
  }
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
  const timer = setTimeout(() => controller.abort(), 22_000);
  try {
    const res = await fetch(`${config.deepseekBaseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.deepseekApiKey}` },
      body: JSON.stringify({
        model: DEEPSEEK_VISION_MODEL,
        temperature: 0,
        max_tokens: 2048,
        thinking: { type: "disabled" },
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
    if (!content?.trim()) throw new Error("VISION_PARSE_FAILED: empty response");
    return content;
  } catch (error) {
    if (controller.signal.aborted) throw new Error("VISION_PROVIDER_ERROR: timed out");
    throw error;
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
  clarificationQuestions: string[];
}

/** What the farmer is taken to have asked when a photo is sent with no words. */
export const PHOTO_QUESTION = {
  en: "I sent a photo of my crop. What is wrong with it and what should I do?",
  si: "මගේ බෝගයේ ඡායාරූපයක් එව්වා. මොකද්ද වෙලා තියෙන්නේ? මට මොකද කරන්න ඕන?",
  ta: "என் பயிரின் படத்தை அனுப்பினேன். என்ன பிரச்சனை? நான் என்ன செய்ய வேண்டும்?",
} as const;

/** Said when the fuller answer after a photo check could not be prepared; the photo check itself is shown. */
export const RESEARCH_UNAVAILABLE_NOTE = {
  en: "The fuller answer could not be prepared right now. The photo check above is all that is available; try again in a moment.",
  si: "සම්පූර්ණ උපදෙස් දැනට සූදානම් කළ නොහැකි වුණා. ඉහත ඡායාරූප පරීක්ෂාව පමණයි ලැබෙන්නේ. ටික වෙලාවකින් නැවත උත්සාහ කරන්න.",
  ta: "முழு ஆலோசனையை இப்போது தயார் செய்ய முடியவில்லை. மேலே உள்ள படப் பரிசீலனை மட்டுமே கிடைக்கிறது. சிறிது நேரத்தில் மீண்டும் முயற்சிக்கவும்.",
} as const;

export const CROP_PHOTO_DISCLAIMER =
  "This is an automated visual assessment from a photo, not a confirmed diagnosis. Confirm with a Department of Agriculture extension officer or Agrarian Services Centre before applying any pesticide or treatment. Follow label instructions and government guidance.";

const photoCopy = {
  en: {
    retake: "Can you send a clear close-up and a second photo showing the whole plant or field?",
    crop: "What crop is this, and where is the field?",
    damage: "When did the damage start, and is it affecting a few plants or most of the field?",
    flood: "Is the water still rising, and did it touch the part of the crop people eat?",
    safe: "Stay out of floodwater and follow local safety instructions. Keep produce touched by floodwater separate and ask your agriculture officer before selling or eating it.",
    disclaimer: CROP_PHOTO_DISCLAIMER,
  },
  si: {
    retake: "හානිය සමීපයෙන් පෙනෙන පැහැදිලි ඡායාරූපයක් සහ මුළු පැළය හෝ වගාව පෙනෙන ඡායාරූපයක් එවන්න පුළුවන්ද?",
    crop: "මේ කුමන බෝගයක්ද? වගාව තිබෙන්නේ කොහේද?",
    damage: "හානිය පටන් ගත්තේ කවදාද? පැළ කිහිපයකටද, වැටියේ වැඩි කොටසකටද බලපෑවේ?",
    flood: "වතුර තවමත් ඉහළ යනවාද? කෑමට ගන්නා කොටස්වලට වතුර වැදුණාද?",
    safe: "ගංවතුරට බහින්න එපා. ප්‍රදේශයේ ආරක්ෂක උපදෙස් පිළිපදින්න. ගංවතුර වැදුණු අස්වැන්න වෙන් කර තබා විකිණීමට හෝ කෑමට පෙර කෘෂිකර්ම උපදේශකගෙන් අහන්න.",
    disclaimer: "ඡායාරූපයෙන් පෙනෙන ලක්ෂණ අනුව කළ තක්සේරුවකි. ප්‍රතිකාර කිරීමට පෙර ප්‍රදේශයේ කෘෂිකර්ම උපදේශකගෙන් තහවුරු කරගන්න.",
  },
  ta: {
    retake: "பாதிப்பை நெருக்கமாகவும் முழுச் செடி அல்லது வயலையும் காட்டும் தெளிவான படங்களை அனுப்ப முடியுமா?",
    crop: "இது என்ன பயிர்? வயல் எங்கே உள்ளது?",
    damage: "பாதிப்பு எப்போது தொடங்கியது? சில செடிகளிலா அல்லது வயலின் பெரும்பகுதியிலா உள்ளது?",
    flood: "நீர் இன்னும் உயர்கிறதா? உண்ணும் பயிர்ப் பகுதியை வெள்ளநீர் தொட்டதா?",
    safe: "வெள்ளநீரில் இறங்காதீர்கள். உள்ளூர் பாதுகாப்பு அறிவுறுத்தல்களைப் பின்பற்றுங்கள். வெள்ளநீர் தொட்ட விளைபொருளைப் பிரித்து வைத்து, விற்கவோ உண்ணவோ முன் வேளாண்மை அதிகாரியிடம் கேளுங்கள்.",
    disclaimer: "இது படத்தில் தெரியும் அறிகுறிகளின் மதிப்பீடு. சிகிச்சைக்கு முன் உள்ளூர் வேளாண்மை அதிகாரியிடம் உறுதி செய்யுங்கள்.",
  },
} as const;

export interface CropPhotoDeps {
  /** Reads the official crop guide. Created on first use when not supplied. */
  fetcher?: Pick<FetchEngine, "fetch">;
}

/** What the photo check saw, in the form the research agent receives it. */
export function photoObservation(analysis: CropPhotoAnalysis): PhotoObservation {
  return {
    findings: analysis.findings.map((finding) => ({
      category: finding.category, name: finding.name, confidence: finding.confidence, visible_evidence: [...finding.visible_evidence],
    })),
    imageQualityNote: analysis.imageQualityNote,
  };
}

/**
 * The entries of the crop's official guide that describe what the photo shows. A photo is not a diagnosis,
 * so the excerpt leaves out spray and dose lines; the research agent quotes them under its own checks.
 */
async function guideEntries(
  input: CropPhotoRequest, observed: string[], fetcher: Pick<FetchEngine, "fetch">,
): Promise<CropPhotoAnalysis["officialGuidance"]> {
  const crop = cropByName(input.crop);
  if (!crop) return [];
  const guide = await readCropGuide(crop, input.language, fetcher);
  if (!guide) return [];
  return matchingSections(guide, observed).flatMap((section) => {
    const lines = section.lines.filter((line) => !TREATMENT_INSTRUCTION.test(line) && !HtmlCleaner.hasPromptInjection(line)).slice(0, 4);
    return lines.length ? [{
      title: section.title, url: guide.url, sourceOrganization: DOA_NAME,
      excerpt: lines.join(" ").slice(0, 400),
    }] : [];
  });
}

export async function analyzeCropPhoto(input: CropPhotoRequest, deps: CropPhotoDeps = {}): Promise<CropPhotoAnalysis> {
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
    `Keep the JSON keys and enum values unchanged. Write every human-readable value in ${{ en: "English", si: "Sinhala", ta: "Tamil" }[input.language]}.`,
  ].filter(Boolean).join("\n");

  const image = `data:${input.mimeType};base64,${input.imageBase64}`;
  let output: CropPhotoModelOutput;
  try {
    output = parseModelOutput(await callDeepSeekVision(image, userText));
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("VISION_PARSE_FAILED")) throw error;
    output = parseModelOutput(await callDeepSeekVision(image, `${userText}\nReturn compact JSON with at most two findings and one short action.`));
  }

  // Ground advice in official documents only. Query uses the top findings, not raw model prose.
  const topFindings = output.visible_findings.filter((f) => f.category !== "healthy" && f.category !== "unclear").slice(0, 2);
  const wording = photoCopy[input.language];
  const flood = topFindings.some((f) => f.category === "flood_or_waterlogging");
  const clarificationQuestions = [
    ...(!output.is_plant_photo || !topFindings.length && !output.visible_findings.some((item) => item.category === "healthy") ? [wording.retake] : []),
    ...(!input.crop ? [wording.crop] : []),
    flood ? wording.flood : wording.damage,
  ];
  let officialGuidance: CropPhotoAnalysis["officialGuidance"] = [];
  if (flood) {
    officialGuidance = [{
      title: "Food safety after natural disasters",
      url: "https://www.fao.org/food-safety/emergencies/food-safety-in-natural-disasters/en",
      sourceOrganization: "FAO",
      excerpt: wording.safe,
    }];
  } else if (topFindings.length > 0) {
    const observed = topFindings.flatMap((f) => [f.name, ...f.visible_evidence]);
    try {
      officialGuidance = await guideEntries(input, observed, deps.fetcher ?? new FetchEngine());
    } catch (err: any) {
      console.warn(`[vision] guide lookup failed: ${err?.message ?? err}`);
    }
    try {
      if (officialGuidance.length === 0) {
        const query = `${input.crop ?? ""} ${topFindings.map((f) => f.name).join(" ")} management control advice`.trim();
        const wanted = tellingWords(observed.join(" "));
        const hitsOf = (text: string) => wanted.filter((word) => text.toLowerCase().includes(word)).length;
        // A page must say something specific to what was seen: one telling word is a coincidence, two are a match.
        const aboutTheProblem = (text: string) => hitsOf(text) >= Math.min(2, wanted.length);
        // Crop goes into the query text only: the RAG `crop` field is a strict commodity-table filter and
        // would reject crops that are not priced commodities (e.g. "Paddy"), dropping all guidance.
        const hits = await agriRAGTool.retrieve({ query, topK: 6, limit: 6 });
        officialGuidance = hits.filter((h) => classifySourceUrl(h.url).decision === "TRUSTED" &&
          !isFixtureReference(h) && !HtmlCleaner.hasPromptInjection(h.text) && !TREATMENT_INSTRUCTION.test(h.text) &&
          !OFF_TOPIC_DOCUMENT.test(`${h.title ?? ""} ${h.text.slice(0, 300)}`) && aboutTheProblem(h.text))
          .sort((a, b) => hitsOf(b.text) - hitsOf(a.text)).map((h) => ({
            title: h.title, url: h.url, sourceOrganization: h.sourceOrganization,
            excerpt: h.text.slice(0, 400),
          }));
      }
    } catch (err: any) {
      // Guidance is optional; a retrieval failure must not hide the visual assessment, but it is logged.
      console.warn(`[vision] document search failed: ${err?.message ?? err}`);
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
    safeImmediateActions: flood ? [wording.safe] : output.is_plant_photo ? output.safe_immediate_actions.filter((step) =>
      !TREATMENT_INSTRUCTION.test(step) && !HtmlCleaner.hasPromptInjection(step)) : [],
    needsExpertVisit: output.needs_expert_visit || output.overall_urgency === "act_immediately",
    officialGuidance,
    guidanceStatus: officialGuidance.length > 0 ? "found" : "no_relevant_official_guidance",
    disclaimer: wording.disclaimer,
    clarificationQuestions,
  };
}
