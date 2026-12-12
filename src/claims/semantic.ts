import { createHash } from "node:crypto";
import { config } from "../config/index.js";
import type { EvidenceUnit } from "../graphs/farmer/evidence-scope.js";
import { hasNegation, placesIn, type AtomicClaim } from "./atomic.js";

export const SEMANTIC_VERIFIER_VERSION = "same-record-v1";

export type SemanticVerdict = "ENTAILED" | "CONTRADICTED" | "NOT_ENTAILED";

export interface SemanticCheck {
  verdict: SemanticVerdict;
  qualifiersPreserved: boolean;
  modelCalled: boolean;
  cached: boolean;
}

export interface SemanticUsage {
  inputTokens: number;
  outputTokens: number;
  calls: number;
  cacheHits: number;
}

const CAUSAL = /caused|because|due to|resulted|led to|හේතු|නිසා|காரண/;
const CONFIRM = /confirm|diagnos|infected|tested positive|තහවුරු|உறுதி/;
const ZONE = /wet|dry|zone|up-country|upcountry|highland|belt|agro|තෙත්|වියළි|කලාප|ஈர|மண்டல/;
const BROAD = /\ball crops\b|\bevery crop\b|\bany crop\b|\bon crops\b/i;
const CONDITION = /\b(if|unless|only when|except|during)\b/i;
const DOSE = /\d+(?:\.\d+)?\s*(?:ml|g|kg|l)\s*\/\s*(?:l|ha|acre|plant)/i;
const CROP = /chilli|chili|tomato|carrot|beans|onion|potato|brinjal|cabbage|pumpkin|capsicum|තක්කාලි|මිරිස්|தக்காளி|மிளகாய்/;
const DISEASE = /blight|virus|curl|disease|rot|mildew|wilt|රෝග|நோய்/;

type Classifier = (claim: AtomicClaim, evidence: EvidenceUnit) => Promise<{ verdict: SemanticVerdict; qualifiersPreserved: boolean }>;

let classifier: Classifier | undefined;
const cache = new Map<string, { verdict: SemanticVerdict; qualifiersPreserved: boolean; inputTokens: number; outputTokens: number }>();
let usage: SemanticUsage = { inputTokens: 0, outputTokens: 0, calls: 0, cacheHits: 0 };

export function resetSemanticUsage(): void {
  usage = { inputTokens: 0, outputTokens: 0, calls: 0, cacheHits: 0 };
}

export function semanticUsage(): SemanticUsage {
  return { ...usage };
}

export function clearSemanticCacheForTests(): void {
  if (process.env.NODE_ENV !== "test") return;
  cache.clear();
}

export function setSemanticClassifierForTests(next: Classifier | undefined): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Semantic test classifier is only available in tests.");
  classifier = next;
}

function contentWords(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{M}\p{N}-]+/u).filter((word) => word.length >= 4);
}

function sharesContent(claim: string, evidence: string): boolean {
  const haystack = evidence.toLowerCase();
  return contentWords(claim).some((word) => haystack.includes(word));
}

/** Deterministic same-record guards. Returns undefined when a paraphrase still needs the model. */
export function qualifierVerdict(claim: AtomicClaim, evidence: EvidenceUnit): SemanticVerdict | undefined {
  const claimText = claim.text;
  const source = evidence.text;
  const numbers = claimText.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  if (numbers.some((value) => !source.includes(value.replace(/,/g, "")))) return "NOT_ENTAILED";
  if (DOSE.test(claimText) && !DOSE.test(source)) return "NOT_ENTAILED";
  if (CAUSAL.test(claimText) && !CAUSAL.test(source)) return "NOT_ENTAILED";
  if (/\b(virus|disease|blight|diagnos)\b/i.test(claimText) && /\b(has|have|diagnos|indicate|confirm)\b/i.test(claimText) && !CONFIRM.test(source)) {
    return "NOT_ENTAILED";
  }
  if (ZONE.test(claimText) && !ZONE.test(source)) return "NOT_ENTAILED";
  const instruction = /\b(use|spray|apply|recommend)\b/i.test(claimText);
  const sourceCrops = contentWords(source).filter((word) => CROP.test(word));
  const sourceDiseases = contentWords(source).filter((word) => DISEASE.test(word));
  if ((instruction || BROAD.test(claimText)) && (BROAD.test(claimText) || sourceCrops.some((word) => !claimText.toLowerCase().includes(word)) || sourceDiseases.some((word) => !claimText.toLowerCase().includes(word)))) {
    return "NOT_ENTAILED";
  }
  if (CONDITION.test(source) && !CONDITION.test(claimText) && instruction) return "NOT_ENTAILED";
  const extraPlace = placesIn(claimText).find((place) => !source.toLowerCase().includes(place.toLowerCase()));
  if (extraPlace) return "NOT_ENTAILED";
  if (sharesContent(claimText, source) && hasNegation(claimText) !== hasNegation(source)) return "CONTRADICTED";
  return undefined;
}

export function semanticEligible(claim: AtomicClaim): boolean {
  if (claim.type === "UNCERTAINTY_STATEMENT" || claim.type === "STRUCTURED_FACT" || claim.type === "CALCULATION") return false;
  if (claim.type === "OBSERVED_FACT" && /\d/.test(claim.text)) return false;
  if (/\d{4}-\d{2}-\d{2}/.test(claim.text)) return false;
  if (/(?:Rs\.?|රු\.?|ரூ\.?)\s*\d/.test(claim.text)) return false;
  return true;
}

function cacheKey(claim: string, evidence: string): string {
  return createHash("sha256").update(SEMANTIC_VERIFIER_VERSION).update("\0").update(claim.trim().toLowerCase()).update("\0").update(evidence).digest("hex");
}

function oneRecord(evidence: EvidenceUnit): EvidenceUnit {
  if (evidence == null || Array.isArray(evidence) || typeof evidence.text !== "string") {
    throw new Error("SEMANTIC_VERIFIER_ONE_RECORD");
  }
  return evidence;
}

async function askModel(claim: AtomicClaim, evidence: EvidenceUnit): Promise<{ verdict: SemanticVerdict; qualifiersPreserved: boolean; inputTokens: number; outputTokens: number }> {
  const endpoint = modelEndpoint();
  if (!endpoint) return { verdict: "NOT_ENTAILED", qualifiersPreserved: true, inputTokens: 0, outputTokens: 0 };
  const response = await fetch(endpoint.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${endpoint.key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: endpoint.model,
      temperature: 0,
      max_tokens: 80,
      thinking: { type: "disabled" },
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "Compare one claim with one evidence record. Use only that record. Reply JSON {\"verdict\":\"ENTAILED\"|\"CONTRADICTED\"|\"NOT_ENTAILED\",\"qualifiersPreserved\":true|false}. ENTAILED only when this record states the same fact, including negation. Different words are allowed. A missing crop, disease, place, date, dose, or condition is NOT_ENTAILED. The opposite polarity is CONTRADICTED. A cause is ENTAILED only if this record states the cause.",
        },
        { role: "user", content: `Claim: ${claim.text}\nEvidence: ${evidence.text}` },
      ],
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) return { verdict: "NOT_ENTAILED", qualifiersPreserved: true, inputTokens: 0, outputTokens: 0 };
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  const raw = body.choices?.[0]?.message?.content ?? "";
  const parsed = JSON.parse(raw.replace(/^```json\s*|```$/g, "").trim()) as { verdict?: string; qualifiersPreserved?: boolean };
  const verdict: SemanticVerdict = parsed.verdict === "ENTAILED" || parsed.verdict === "CONTRADICTED" || parsed.verdict === "NOT_ENTAILED"
    ? parsed.verdict
    : "NOT_ENTAILED";
  const qualifiersPreserved = parsed.qualifiersPreserved !== false;
  return {
    verdict: verdict === "ENTAILED" && !qualifiersPreserved ? "NOT_ENTAILED" : verdict,
    qualifiersPreserved,
    inputTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
  };
}

function modelEndpoint(): { url: string; key: string; model: string } | undefined {
  const chosen = config.modelProvider ?? (config.deepseekApiKey ? "deepseek" : undefined);
  if (chosen === "deepseek" && config.deepseekApiKey) {
    return { url: `${config.deepseekBaseUrl}/chat/completions`, key: config.deepseekApiKey, model: config.fastModel ?? "deepseek-flash" };
  }
  if (chosen === "openai" && config.openaiApiKey) {
    return { url: "https://api.openai.com/v1/chat/completions", key: config.openaiApiKey, model: config.fastModel ?? "gpt-4.1-mini" };
  }
  return undefined;
}

/**
 * One claim, one evidence record. An array is rejected here so a paraphrase
 * check cannot see two sources at once.
 */
export async function verifySemanticClaim(claim: AtomicClaim, evidence: EvidenceUnit): Promise<SemanticCheck> {
  const record = oneRecord(evidence);
  const blocked = qualifierVerdict(claim, record);
  if (blocked) return { verdict: blocked, qualifiersPreserved: true, modelCalled: false, cached: false };
  if (!sharesContent(claim.text, record.text)) return { verdict: "NOT_ENTAILED", qualifiersPreserved: true, modelCalled: false, cached: false };
  const key = cacheKey(claim.text, record.text);
  const hit = cache.get(key);
  if (hit) {
    usage.cacheHits += 1;
    return { verdict: hit.verdict, qualifiersPreserved: hit.qualifiersPreserved, modelCalled: false, cached: true };
  }
  if (classifier) {
    const judged = await classifier(claim, record);
    cache.set(key, { ...judged, inputTokens: 0, outputTokens: 0 });
    return { ...judged, modelCalled: false, cached: false };
  }
  if (process.env.NODE_ENV === "test") return { verdict: "NOT_ENTAILED", qualifiersPreserved: true, modelCalled: false, cached: false };
  usage.calls += 1;
  try {
    const judged = await askModel(claim, record);
    usage.inputTokens += judged.inputTokens;
    usage.outputTokens += judged.outputTokens;
    cache.set(key, judged);
    return { verdict: judged.verdict, qualifiersPreserved: judged.qualifiersPreserved, modelCalled: true, cached: false };
  } catch {
    return { verdict: "NOT_ENTAILED", qualifiersPreserved: true, modelCalled: true, cached: false };
  }
}

export async function sameRecordEntailment(
  claim: AtomicClaim,
  units: EvidenceUnit[],
  budget: number,
): Promise<{ verdict: "SUPPORTED" | "CONTRADICTED" | "UNCHANGED"; evidenceId?: string; reason: string; modelCalls: number }> {
  let modelCalls = 0;
  let contradicted: EvidenceUnit | undefined;
  for (const unit of units) {
    if (modelCalls >= budget) {
      if (qualifierVerdict(claim, unit) === "CONTRADICTED") contradicted = unit;
      continue;
    }
    const result = await verifySemanticClaim(claim, unit);
    if (result.modelCalled) modelCalls += 1;
    if (result.verdict === "ENTAILED") {
      return { verdict: "SUPPORTED", evidenceId: unit.id, reason: "One record entails this wording.", modelCalls };
    }
    if (result.verdict === "CONTRADICTED") contradicted = unit;
  }
  if (contradicted) return { verdict: "CONTRADICTED", evidenceId: contradicted.id, reason: "One record contradicts this wording.", modelCalls };
  return { verdict: "UNCHANGED", reason: "No single record entails this wording.", modelCalls };
}
