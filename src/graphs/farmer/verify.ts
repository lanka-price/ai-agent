import type { Claim } from "../../schemas/claim.js";
import type { ToolEnvelope, ToolExecutionRecord } from "./types.js";
import { unitsFromRecords, type EvidenceUnit } from "./evidence-scope.js";
import { verifyAtomicClaims, type AtomicClaim, type ClaimDecision } from "../../claims/atomic.js";
import { answerText, imageUrlsIn, presentedReport, videoMetadataIn, type CheckedAnswer } from "./presentation.js";
import { reportFromRecords } from "./report.js";
import { resetSemanticUsage, sameRecordEntailment, semanticEligible, semanticUsage } from "../../claims/semantic.js";
import { isPriceFacts, officialPriceSentence, priceClaim, type PriceFacts } from "./price-answer.js";
import { pestTopics } from "../../ingestion/pest-topics.js";

const DOSE = /\d+(?:\.\d+)?\s*(?:ml|g|kg|l)\s*(?:\/|per)\s*(?:1\s*)?(?:l\b|litre|liter|ha\b|hectare|acre|plant)/i;
const RAIN = /\d+(?:\.\d+)?\s*mm\b/i;
const RUPEE = /(?:Rs\.?|රු\.?|ரூ\.?)\s*(\d[\d,]*(?:\.\d+)?)/gi;
const ISO_DATE = /\d{4}-\d{2}-\d{2}/g;
/** A sentence that puts a crop forward as the one to grow. */
const RECOMMENDS_A_CROP = /\b(?:grow|growing|plant|planting|planted|recommend|recommended|recommendation|suited|suitable)\b|වවන්න|අගය කරයි|நடவு|பரிந்துரைக்க/i;
/** "Do not grow X next to Y" is avoidance advice, not a crop suggestion. */
const NEGATED = /\b(?:not|no|never|avoid|without|except|neither|nor)\b|නො|නැත|வேண்டாம்|கூடாது/i;
const CROP_WORD = /beans|carrot|cabbage|leeks|potato|beet|chilli|chili|tomato|brinjal|onion|pumpkin|capsicum/i;

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
}

function missingMediaPatterns(english: string, sinhala: string, tamil: string): RegExp[] {
  const absence = "(?=$|[.!?,;:]|\\s+(?:available|found|was found|were found|is available|are available|could be found|for|of|in|on|to show|to share)\\b)";
  return [
    new RegExp(`\\b(?:no\\s+(?:usable |relevant |related |matching )?${english}${absence}|${english}\\s+(?:(?:is|are|was|were)\\s+)?(?:not\\s+(?:found|available)|(?:could|can)\\s*not\\s+be\\s+found)|(?:couldn['’]t|can['’]t|could not|cannot|didn['’]t|did not|unable to)\\s+(?:find|locate|retrieve)\\s+(?:(?:a|an|any|the|relevant|related|matching)\\s+)*${english})\\b`, "i"),
    new RegExp(`(?:${sinhala})(?:\\s+|[,:—]\\s*)[^.!?]{0,85}?(?:හමු\\s+(?:නොව(?:ීය|ුනා|ුණා)|වූයේ\\s+නැත|වුණේ\\s+නැහැ)|(?:සොයා\\s*ගත|ලබා\\s*ගත)\\s+(?:නොහැකි|හැකි\\s+වූයේ\\s+නැත)|(?:නොලැබුණි|නොමැත|නැත|නැහැ)(?=[\\s.!?,]|$))`, "u"),
    new RegExp(`(?:${tamil})[^.!?]{0,85}?(?:கிடைக்கவில்லை|காணப்படவில்லை|கிடையாது|(?:கண்டுபிடிக்க|தேடிக்\\s*கண்டறிய|காண)\\s+முடியவில்லை|எதுவும்\\s+இல்லை|(?:ஆதாரங்களில்|மூலங்களில்)\\s+இல்லை|\\s+இல்லை(?=[\\s.!?,]|$))`, "u"),
  ];
}

const MISSING_VIDEO = [
  ...missingMediaPatterns(
    "(?:videos?(?:\\s+(?:source|link)s?)?|sources?)",
    "(?:වීඩියෝ(?:වක්වත්|වක්|වක|වේ|වල|ව)?(?:\\s+මූලාශ්‍ර(?:යක්|ය)?)?|මූලාශ්‍ර(?:යක්|ය)?)",
    "(?:வீடியோ|காணொளி|காணொலி|ஆதாரம்|ஆதாரங்கள்|மூலங்கள்)",
  ),
  /වීඩියෝ(?:වේ|වක)\s+(?:නම|සබැඳිය)[^.!?]{0,75}?\s+දිය\s+නොහැක(?=[\s.!?,]|$)/u,
];
const MISSING_IMAGE = missingMediaPatterns(
  "(?:images?|pictures?|photos?|photographs?)",
  "(?:පින්තූර|ඡායාරූප|රූප)(?:යක්|ය|වක්|වත්)?",
  "(?:படங்கள்|படம்|படத்தை|புகைப்படம்|புகைப்படங்கள்|புகைப்படத்தைக்)",
);

function withoutMediaDenials(line: string, patterns: RegExp[]): string {
  if (!patterns.length) return line;
  const parts = sentences(line);
  const kept = parts.filter((part) => part.endsWith("?") || !patterns.some((pattern) => pattern.test(part)));
  return kept.length === parts.length ? line : kept.join(" ");
}

function removeMediaDenials(answer: CheckedAnswer, records: ToolExecutionRecord[]): CheckedAnswer {
  const report = presentedReport(answer, records, []);
  const patterns = [
    ...(report.some((block) => block.type === "video") ? MISSING_VIDEO : []),
    ...(report.some((block) => block.type === "image") ? MISSING_IMAGE : []),
  ];
  if (!patterns.length) return answer;
  const clean = (line: string): string => withoutMediaDenials(line, patterns);
  return {
    ...answer,
    summary: answer.summary.map(clean).filter(Boolean),
    sections: answer.sections.map((section) => ({
      ...section, title: clean(section.title), lines: section.lines.map(clean).filter(Boolean),
    })).filter((section) => section.lines.length > 0),
    limitations: answer.limitations.map(clean).filter(Boolean),
    followUp: answer.followUp ? clean(answer.followUp) || undefined : undefined,
  };
}

/** Crops named in a text, lowercased. A crop the farmer named is not a suggestion the model added. */
export function cropsIn(text: string): string[] {
  return [...new Set((text.match(new RegExp(CROP_WORD, "gi")) ?? []).map((crop) => crop.toLowerCase()))];
}

/** Pests, diseases and other creatures named in a text. One the farmer named may appear in the answer. */
export function pestsIn(text: string): string[] {
  return pestTopics(text);
}

type Unsupported = "price" | "dose" | "rain" | "date" | "crop" | "season" | "diagnosis" | "official" | "pest";

interface FactContext {
  allowedPrices: Set<string>;
  blob: string;
  weatherOk: boolean;
  /** Crops the farmer named. Advice about them is not a crop suggestion. */
  mentioned: string[];
  /** Pests and creatures the farmer named. */
  mentionedPests: string[];
  /** An official guide entry or an agri corpus block was retrieved for this answer. */
  officialFound: boolean;
}

/**
 * "No official guide was found". "The guide gives no specific treatment" is a different statement and
 * does not match: only an official guide or source as a whole being absent does.
 */
const NO_OFFICIAL_SOURCE = /\bno official (?:guide|guidance|source|record|document)s?\b[^.]{0,40}\b(?:found|available)\b|\b(?:could not|couldn't|did not|didn't) find (?:an?|any) official (?:guide|source|record)|නිල\s*(?:මාර්ගෝපදේශයක්|මූලාශ්‍රයක්|සටහනක්|ලේඛනයක්|(?:වගා\s*)?උපදෙස්)[^.\n]{0,40}(?:හමු\s*නොවු|හමු\s*නොවී|හමු\s*වුණේ\s*නැ|නැත|නොමැත|නැහැ)|அதிகாரப்பூர்வ\s*(?:வழிகாட்டி|ஆதாரம்|குறிப்பு)[^.\n]{0,40}(?:கிடைக்கவில்லை|இல்லை)/iu;

function officialFound(records: ToolExecutionRecord[]): boolean {
  return records.some((record) => {
    if (record.envelope.status !== "OK") return false;
    if (record.name === "read_crop_guide") return true;
    const blocks = (record.envelope.data as { blocks?: Array<{ id?: unknown }> } | undefined)?.blocks;
    return record.name === "search_rag" && Array.isArray(blocks) && blocks.some((block) => String(block.id ?? "").startsWith("agri:"));
  });
}

function factContext(records: ToolExecutionRecord[], mentioned: string[] = [], mentionedPests: string[] = []): FactContext {
  return {
    allowedPrices: priceNumbers(records),
    blob: evidenceBlob(records),
    weatherOk: records.some((record) => record.name === "get_weather_data" && record.envelope.status === "OK"),
    mentioned,
    mentionedPests,
    officialFound: officialFound(records),
  };
}

/** What a sentence states that no tool result supports. Empty when the sentence adds nothing unverified. */
function unsupportedIn(sentence: string, ctx: FactContext): Unsupported[] {
  const rupees = [...sentence.matchAll(RUPEE)].map((match) => match[1].replace(/,/g, ""));
  if (rupees.some((value) => !ctx.allowedPrices.has(value) && !ctx.allowedPrices.has(String(Math.round(Number(value)))))) return ["price"];
  if (DOSE.test(sentence) && !ctx.blob.toLowerCase().includes(sentence.match(DOSE)?.[0]?.toLowerCase() ?? "\u0000")) return ["dose"];
  if (ctx.officialFound && NO_OFFICIAL_SOURCE.test(sentence)) return ["official"];
  const problems: Unsupported[] = [];
  if (RAIN.test(sentence) && !ctx.weatherOk) problems.push("rain");
  if ((sentence.match(ISO_DATE) ?? []).some((date) => !ctx.blob.includes(date))) problems.push("date");
  const missingCrop = !NEGATED.test(sentence) && RECOMMENDS_A_CROP.test(sentence) && cropsIn(sentence).some((crop) => !ctx.mentioned.includes(crop) && !ctx.blob.toLowerCase().includes(crop));
  const seasonAsWeather = !ctx.weatherOk && /\bmaha\b|\byala\b/i.test(sentence) && /rain|wet|monsoon|වැස්ස|மழை/i.test(sentence);
  if (missingCrop) problems.push("crop");
  if (seasonAsWeather) problems.push("season");
  return problems;
}

const NOTE_FOR: Record<Unsupported, Parameters<typeof note>[1]> = {
  price: "price", dose: "dose", rain: "rain", date: "price", crop: "crop", season: "rain", diagnosis: "diagnosis", official: "official", pest: "pest",
};

export const NO_RECORD = {
  en: "There is no verified record here for that part of the question.",
  si: "මේ ප්‍රශ්නයට තහවුරු වාර්තාවක් මෙතැනින් ලැබුණේ නැහැ.",
  ta: "இந்தக் கேள்விக்கு உறுதிப்படுத்தப்பட்ட பதிவு இங்கிருந்து கிடைக்கவில்லை.",
} as const;

function weatherNote(language: "en" | "si" | "ta"): string {
  return language === "si"
    ? "කාලගුණ දත්ත නොමැත. අද වර්ෂාව මේ පිළිතුරට ඇතුළත් නැහැ."
    : language === "ta"
      ? "வானிலை தரவு கிடைக்கவில்லை. இன்றைய மழை இந்த பதிலில் இல்லை."
      : "Weather data is unavailable, so this does not use today's rainfall.";
}

/** A sentence that states a disease as established instead of as one possible cause. */
// Only an assertion of certainty matches. "Spray only once the disease is confirmed" is advice and stays.
const DIAGNOSIS_AS_FACT = /\bdefinitely\b|\bcertainly\b|\bundoubtedly\b|\bwithout (?:a )?doubt\b|\btested positive\b|\bconfirms? (?:the diagnosis|that)\b|\b(?:has|have) been diagnosed\b|\bis infected with\b|\bdiagnosis is confirmed\b|නිශ්චිතවම|නිසැකවම|ම තහවුරු වී ඇත|ඇති බව තහවුරු (?:වී|කර) ඇත|நிச்சயமாக|உறுதியாகவே|உறுதிப்படுத்தப்பட்டுள்ளது|நிச்சயம்/iu;
const DISEASE_WORD = /\b(?:disease|blight|virus|mildew|mosaic|leaf curl|canker)\b|රෝග|වෛරස|நோய்|வைரஸ்/iu;
/** "Spray Daconil", "apply NPK". The product must appear in a tool result. */
const NAMED_PRODUCT = /\b(?:[Uu]se|[Ss]pray|[Aa]pply|[Dd]rench)\s+([A-Z][\w-]*)/g;
/** A sentence that puts a statement on a source. Only these must match what a retrieved record says. */
const ATTRIBUTED = /\b(?:according to|recommended by|the (?:guide|source|records?|reports?|bulletins?|department|data|archive|advisory)|(?:guide|bulletin|report|department|harti|records?|sources?|data) (?:says|said|states?|stated|reported|reports?|recommends?|recommended|lists?|listed|shows?|showed|advises?|advised|found|found))\b/i;
/**
 * A statement offered as a possibility rather than a fact ("one possible cause", "may", "if"). It is held to
 * the measured-fact checks only: no record can be expected to state a possibility in the same words.
 */
const SOFT_HEDGE = /\b(?:possible|possibly|likely|unlikely|may|might|could|often|usually|sometimes|generally|typically|tends?|appears?|seems?|suggests?|one of|several|not confirmed|cannot confirm|whether|if)\b|විය හැක|ඇති|බොහෝ විට|සාමාන්‍යයෙන්|පෙනී|පෙන්වයි|හේතු කිහිපයක්|வாய்ப்பு|முடியும்|பெரும்பாலும்|பொதுவாக|தெரிகிறது|பல காரணங்கள்|என்றால்/iu;

/** Written in Sinhala or Tamil. The claim checks read English wording, so these sentences get the fact checks only. */
const LOCAL_SCRIPT = /[\u0D80-\u0DFF\u0B80-\u0BFF]{2,}/u;
/** A place put in a zone, or one thing said to cause another. Two records never add up to this. */
const STATES_A_RELATION = /\b(?:because|caused|cause of|due to|led to|resulted in|results in|so that|zone|up-country|upcountry|wet zone|dry zone|highland)\b/i;
/** "Spray Daconil", "Use Product X", or a chemical by class. "Use your phone light" is not a treatment. */
const NAMES_A_PRODUCT = /\b(?:[Uu]se|[Ss]pray|[Aa]pply|[Dd]rench)\s+[A-Z]\w*|\b(?:pesticid|insecticid|fungicid|herbicid|acaricid)\w*/;

/**
 * True for a sentence that must match a retrieved record: an English sentence that puts a statement on a
 * source, places something in a zone, states a cause, or names a product, and does not already offer it as
 * a possibility. Advice, a restatement of the farmer's situation and a hedged diagnosis are held to the
 * measured-fact checks only.
 */
const mustMatchRecord = (sentence: string): boolean =>
  !SOFT_HEDGE.test(sentence) && !LOCAL_SCRIPT.test(sentence) && (ATTRIBUTED.test(sentence) || STATES_A_RELATION.test(sentence) || NAMES_A_PRODUCT.test(sentence));

/**
 * Writes the direct answer back from the kept sentences. A sentence that must match a record and does not
 * is dropped whole: keeping only its supported fragments leaves the farmer with a broken sentence.
 * `checked` gives the position a sentence had among the sentences that were verified, which is not its own
 * when the answer repeats a sentence: a repeated sentence is verified once and every copy gets that verdict.
 */
function keptSummary(sentences: string[], decisions: ClaimDecision[], checked: (index: number) => number = (index) => index): string {
  return sentences.filter((sentence, index) => {
    const related = decisions.filter((decision) => decision.claim.sentenceIndex === checked(index));
    return !related.length || related.every((decision) => decision.verdict === "SUPPORTED") || !mustMatchRecord(sentence);
  }).join(" ").trim();
}

function numbersIn(value: unknown, into: Set<string>, key?: string): void {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (!key || /price|modal|min|max|mean|value|percent|change/i.test(key)) {
      into.add(String(value));
      into.add(String(Math.round(value)));
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => numbersIn(item, into, key));
    return;
  }
  if (value && typeof value === "object") {
    for (const [childKey, child] of Object.entries(value)) numbersIn(child, into, childKey);
  }
}

function priceNumbers(records: ToolExecutionRecord[]): Set<string> {
  const allowed = new Set<string>();
  for (const record of records) {
    if (record.envelope.status !== "OK") continue;
    if (!record.name.startsWith("get_") && record.name !== "compare_markets" && record.name !== "compare_commodities" && record.name !== "compare_periods") continue;
    if (!record.name.includes("price") && record.name !== "compare_markets" && record.name !== "compare_commodities" && record.name !== "compare_periods" && record.name !== "get_market_statistics" && record.name !== "get_data_coverage") continue;
    numbersIn(record.envelope.data, allowed);
  }
  return allowed;
}

function evidenceBlob(records: ToolExecutionRecord[]): string {
  return records.map((record) => JSON.stringify(record.envelope.data ?? {})).join("\n");
}

function latestOfficialPrice(records: ToolExecutionRecord[]): PriceFacts | undefined {
  for (const record of records) {
    if (record.name === "get_current_price" && record.envelope.status === "OK" && isPriceFacts(record.envelope.data)) {
      return record.envelope.data;
    }
  }
  return undefined;
}

function note(language: "en" | "si" | "ta", kind: "price" | "dose" | "rain" | "budget" | "crop" | "relation" | "diagnosis" | "official" | "pest"): string {
  const copy = {
    en: {
      price: "A rupee figure was removed because it was not in the official price record.",
      dose: "A chemical dose was removed because no official source returned that instruction.",
      rain: "A rainfall figure was removed because no weather observation returned it.",
      budget: "The assistant stopped because it reached its step limit. What follows uses only the records already retrieved.",
      crop: "A crop suggestion was removed because that crop was not in the retrieved records.",
      relation: "A relationship was removed because no single record states it. Separate records were not joined into a new fact.",
      diagnosis: "A sentence that stated a diagnosis as certain was removed. Symptoms alone cannot confirm it.",
      official: "A sentence saying no official source was found was removed, because an official source was retrieved.",
      pest: "A sentence naming a pest or creature was removed because no retrieved record names it.",
    },
    si: {
      price: "නිල මිල වාර්තාවේ නැති රුපියල් අගයක් ඉවත් කළා.",
      dose: "නිල මූලාශ්‍රයක් නැති ඖෂධ මාත්‍රාවක් ඉවත් කළා.",
      rain: "කාලගුණ නිරීක්ෂණයක නැති වර්ෂාපතන අගයක් ඉවත් කළා.",
      budget: "පියවර සීමාව නිසා නැවතුණා. දැනට ලැබුණු වාර්තා පමණයි.",
      crop: "ලැබුණු වාර්තාවල නැති බෝග යෝජනාවක් ඉවත් කළා.",
      relation: "එක් වාර්තාවක නැති සම්බන්ධයක් ඉවත් කළා. වෙන වෙනම වාර්තා එකට ගලපන්නේ නැහැ.",
      diagnosis: "රෝගය නිශ්චිතව ඇතැයි කී වාක්‍යයක් ඉවත් කළා. ලක්ෂණ පමණක් රෝගය තහවුරු කරන්නේ නැහැ.",
      official: "නිල මූලාශ්‍රයක් ලැබී තිබියදී නිල මූලාශ්‍රයක් හමු නොවූ බව කී වාක්‍යයක් ඉවත් කළා.",
      pest: "ලැබුණු වාර්තාවල නැති පළිබෝධකයෙකු හෝ සතෙකු නම් කළ වාක්‍යයක් ඉවත් කළා.",
    },
    ta: {
      price: "அதிகாரப்பூர்வ பதிவில் இல்லாத ரூபாய் தொகை நீக்கப்பட்டது.",
      dose: "அதிகாரப்பூர்வ ஆதாரம் இல்லாத மருந்தளவு நீக்கப்பட்டது.",
      rain: "வானிலை பதிவில் இல்லாத மழை அளவு நீக்கப்பட்டது.",
      budget: "படி வரம்பை அடைந்ததால் நிறுத்தப்பட்டது. ஏற்கெனவே பெற்ற பதிவுகள் மட்டும்.",
      crop: "பெற்ற பதிவுகளில் இல்லாத பயிர் பரிந்துரை நீக்கப்பட்டது.",
      relation: "ஒரு பதிவில் இல்லாத தொடர்பு நீக்கப்பட்டது. தனி பதிவுகள் இணைக்கப்படவில்லை.",
      diagnosis: "நோய் உறுதியாக உள்ளது என்று கூறிய வாக்கியம் நீக்கப்பட்டது. அறிகுறிகள் மட்டும் நோயை உறுதிப்படுத்தாது.",
      official: "அதிகாரப்பூர்வ ஆதாரம் கிடைத்திருந்தும், அது கிடைக்கவில்லை என்று கூறிய வாக்கியம் நீக்கப்பட்டது.",
      pest: "பெற்ற பதிவுகளில் இல்லாத பூச்சி அல்லது உயிரினத்தைக் குறிப்பிட்ட வாக்கியம் நீக்கப்பட்டது.",
    },
  } as const;
  return copy[language][kind];
}

const REMOVAL_KINDS = ["price", "dose", "rain", "crop", "relation", "diagnosis", "official", "pest"] as const;
const REMOVAL_NOTES = new Set((["en", "si", "ta"] as const).flatMap((language) => REMOVAL_KINDS.map((kind) => note(language, kind))));

/** A check's own note that it removed something. A presented answer shows one line for all of them. */
export function isRemovalNote(text: string): boolean {
  return REMOVAL_NOTES.has(text);
}

function documentLimitations(records: ToolExecutionRecord[], language: "en" | "si" | "ta"): string[] {
  let ocr = false;
  let low = false;
  let uncertain = false;
  for (const record of records) {
    for (const warning of record.envelope.warnings ?? []) {
      if (/TABLE_EXTRACTION_UNCERTAIN/.test(warning)) uncertain = true;
      if (/OCR confidence/i.test(warning)) low = true;
    }
    const data = record.envelope.data;
    if (!data || typeof data !== "object" || !Array.isArray((data as { pages?: unknown[] }).pages)) continue;
    for (const page of (data as { pages: Array<{ extractionMethod?: string; ocrConfidence?: number }> }).pages) {
      if (page.extractionMethod !== "ocr") continue;
      ocr = true;
      if ((page.ocrConfidence ?? 100) < 60) low = true;
    }
  }
  const notes: string[] = [];
  if (low) {
    notes.push(language === "si"
      ? "PDF පෙළෙන් කොටසක් අඩු විශ්වාසයකින් යුත් OCR කියවීමකි. ඒක නිවැරදි උපුටා දැක්වීමක් නොවේ."
      : language === "ta"
        ? "PDF உரையின் ஒரு பகுதி குறைந்த நம்பிக்கை OCR வாசிப்பு. அது சரியான மேற்கோள் அல்ல."
        : "Some PDF text came from low-confidence OCR and is not an exact reading.");
  } else if (ocr) {
    notes.push(language === "si"
      ? "PDF පෙළෙන් කොටසක් අකුරු හඳුනාගැනීමෙන් කියවා ඇත."
      : language === "ta"
        ? "PDF உரையின் ஒரு பகுதி எழுத்துணர்வியால் வாசிக்கப்பட்டது."
        : "Some PDF text was read by optical character recognition.");
  }
  if (uncertain) {
    notes.push(language === "si"
      ? "ස්කෑන් කළ වගුවක් නිවැරදිව ගොඩනගන්න බැරි නිසා ඒ කොටු භාවිතා කළේ නැහැ."
      : language === "ta"
        ? "ஸ்கேன் செய்யப்பட்ட அட்டவணை அமைக்க முடியவில்லை, அதன் கட்டங்கள் பயன்படுத்தப்படவில்லை."
        : "A scanned table could not be reconstructed, so its cells were not used.");
  }
  return notes;
}

type Grounding = {
  text: string;
  limitations: string[];
  claims: Claim[];
  evidence: Array<{ id: string; source?: string; note: string }>;
  semantic: ReturnType<typeof semanticUsage>;
};

/** Lets the entailment check confirm a claim the record matching could not. Shared by both grounding paths. */
function entailmentUpgrade(records: ToolExecutionRecord[]) {
  let modelBudget = records.some(({ name }) => name === "investigate_crop_problem") ? 2 : 4;
  return async (claim: AtomicClaim, allUnits: EvidenceUnit[], decision: ClaimDecision): Promise<ClaimDecision> => {
    if (!semanticEligible(claim) || modelBudget <= 0) return decision;
    const judged = await sameRecordEntailment(claim, allUnits, modelBudget);
    modelBudget -= judged.modelCalls;
    if (judged.verdict === "UNCHANGED") return decision;
    return {
      ...decision,
      verdict: judged.verdict === "SUPPORTED" ? ("SUPPORTED" as const) : ("CONTRADICTED" as const),
      tier: 3 as const,
      evidenceIds: judged.evidenceId ? [judged.evidenceId] : [],
      reason: judged.reason,
    };
  };
}

export async function groundAnswer(
  draft: string,
  records: ToolExecutionRecord[],
  language: "en" | "si" | "ta",
  options: { mentionedCrops?: string[]; mentionedPests?: string[] } = {}
): Promise<Grounding> {
  const ctx = factContext(records, options.mentionedCrops, options.mentionedPests);
  const units = unitsFromRecords(records);
  const weatherOk = ctx.weatherOk;
  const limitations: string[] = [];
  const kept: string[] = [];

  for (const sentence of sentences(draft)) {
    const problems = unsupportedIn(sentence, ctx);
    if (problems.length) {
      problems.forEach((problem) => limitations.push(note(language, NOTE_FOR[problem])));
      continue;
    }
    kept.push(sentence);
  }

  resetSemanticUsage();
  const atomic = await verifyAtomicClaims(kept.join(" "), units, entailmentUpgrade(records));
  if (atomic.dropped) limitations.push(note(language, "relation"));
  const official = latestOfficialPrice(records);
  let text = atomic.text.trim();
  const located = records.find((record) => record.name === "resolve_location" && record.envelope.status === "OK");
  const locatedData = located && located.envelope.data && typeof located.envelope.data === "object" ? located.envelope.data as Record<string, unknown> : undefined;
  const province = typeof locatedData?.province === "string" ? locatedData.province : "";
  const district = typeof locatedData?.district === "string" ? locatedData.district : "";
  const place = typeof locatedData?.name === "string" ? locatedData.name : "";
  if (place && province && !text.toLowerCase().includes(province.toLowerCase())) {
    text = `${place} is in ${district} District, ${province} Province. ${text}`.trim();
  }
  if (!text && official) text = officialPriceSentence(official, language);
  const weatherMissing = records.some((record) => record.name === "get_weather_data" && record.envelope.status === "UNAVAILABLE");
  if (weatherMissing && !/unavailable|නොමැත|கிடைக்கவில்லை/i.test(text)) {
    text = `${text} ${weatherNote(language)}`.trim();
    limitations.push(weatherNote(language));
  }
  if (!text) text = NO_RECORD[language];
  for (const line of documentLimitations(records, language)) {
    limitations.push(line);
    if (!text.includes(line)) text = `${text} ${line}`.trim();
  }

  const claims = official && text.includes(String(official.modalPrice)) ? [priceClaim(official)] : [];
  const evidence = records.flatMap((record) => (record.envelope.evidenceRefs ?? []).map((id) => ({
    id,
    source: record.name,
    note: record.envelope.status,
  })));
  return { text, limitations: [...new Set(limitations)], claims, evidence, semantic: semanticUsage() };
}

/**
 * The checks every line of advice gets: a measured value no tool returned, a product no source named, a
 * diagnosis stated as certain. Advice, a restatement of the farmer's situation and a hedged diagnosis pass.
 */
export function adviceChecker(records: ToolExecutionRecord[], mentioned: string[] = [], mentionedPests: string[] = []): (sentence: string) => Unsupported[] {
  return adviceProblemsIn(factContext(records, mentioned, mentionedPests));
}

function adviceProblemsIn(ctx: FactContext): (sentence: string) => Unsupported[] {
  const blob = ctx.blob.toLowerCase();
  const namedByRecords = new Set([...pestTopics(ctx.blob), ...ctx.mentionedPests]);
  return (sentence) => {
    const problems = unsupportedIn(sentence, ctx);
    if (DIAGNOSIS_AS_FACT.test(sentence) && DISEASE_WORD.test(sentence)) problems.push("diagnosis");
    // A capitalised word after "spray", "use" or "apply" reads as a product name.
    for (const [, product] of sentence.matchAll(NAMED_PRODUCT)) {
      if (!blob.includes(product.toLowerCase())) {
        problems.push("dose");
        break;
      }
    }
    // A pest or creature only a model's memory supplied can be the wrong one, like leeches for ants.
    if (pestTopics(sentence).some((topic) => !namedByRecords.has(topic))) problems.push("pest");
    return problems;
  };
}

const LIST_LINE = /^\s*(?:[•\-\*·▪]|(\d{1,2})[.)])\s+(.+)$/u;
const isLabel = (line: string): boolean => [...line].length <= 80 && !/[.!?…।।]\s*$/u.test(line);

/** A plain-text answer as it was written, in order: paragraphs, and lists under the heading they follow. */
type PlainLine = { text: string; /** The model numbered this line itself: the order matters and the number is kept. */ numbered: boolean };
type PlainBlock = { kind: "paragraph"; line: string } | { kind: "list"; title: string; lines: PlainLine[] };
function plainBlocks(draft: string): PlainBlock[] {
  const lines = draft.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const blocks: PlainBlock[] = [];
  lines.forEach((line, index) => {
    const item = LIST_LINE.exec(line);
    if (item) {
      const line = { text: item[2].trim(), numbered: item[1] !== undefined };
      const last = blocks.at(-1);
      if (last?.kind === "list") last.lines.push(line);
      else blocks.push({ kind: "list", title: "", lines: [line] });
      return;
    }
    if (lines[index + 1] && LIST_LINE.test(lines[index + 1]) && isLabel(line)) {
      blocks.push({ kind: "list", title: line, lines: [] });
      return;
    }
    blocks.push({ kind: "paragraph", line });
  });
  return blocks;
}

/** A list as the model marked it: numbered lines in order, the rest with a bullet. */
function plainList(list: { lines: PlainLine[] }): string[] {
  let step = 0;
  return list.lines.map((line) => (line.numbered ? `${(step += 1)}. ${line.text}` : `• ${line.text}`));
}

const UNWRITTEN = {
  en: "I found official notes on this, but I could not confirm the wording of the advice, so I have not written it out. Try asking again, or take the official notes to your Agriculture Instructor.",
  si: "මේ ගැන නිල සටහන් හම්බ වුණා, නමුත් උපදෙස් හරියටම තහවුරු කරගන්න නොහැකි වුණා. ඒ නිසා උපදෙස් ලියලා නැහැ. නැවත අහලා බලන්න, නැත්නම් නිල සටහන් ගෙන කෘෂිකර්ම උපදේශක හම්බවෙන්න.",
  ta: "இதைப் பற்றிய அதிகாரப்பூர்வ குறிப்புகள் கிடைத்தன, ஆனால் ஆலோசனையின் வார்த்தைகளை உறுதிப்படுத்த முடியவில்லை. எனவே ஆலோசனை எழுதவில்லை. மீண்டும் கேளுங்கள், அல்லது அதிகாரப்பூர்வ குறிப்புகளுடன் உங்கள் வேளாண்மை ஆலோசகரைச் சந்திக்கவும்.",
} as const;

/**
 * What the farmer reads when the checks removed the whole answer. It says plainly that official notes
 * exist when they do; saying "no record" next to two source cards would not be true.
 */
export function unwrittenAnswer(language: "en" | "si" | "ta", records: ToolExecutionRecord[]): string {
  const found = records.some((record) => record.envelope.status === "OK" && record.name !== "analyze_photo");
  return found ? UNWRITTEN[language] : NO_RECORD[language];
}

/**
 * Checks a presented answer line by line so its layout survives. A measured value no tool returned, a
 * product no source named, or a diagnosis stated as certain is removed everywhere. In addition, a sentence
 * that puts a statement on a source is removed when no retrieved record states it. Advice, a restatement of
 * the farmer's situation and a hedged diagnosis stay.
 */
export async function groundPresentation(
  answer: CheckedAnswer,
  records: ToolExecutionRecord[],
  language: "en" | "si" | "ta",
  options: { mentionedCrops?: string[]; mentionedPests?: string[]; plainText?: boolean } = {}
): Promise<{ answer: CheckedAnswer; limitations: string[]; claims: Claim[]; evidence: Grounding["evidence"]; semantic: Grounding["semantic"] }> {
  const limitations: string[] = [];
  const ctx = factContext(records, options.mentionedCrops, options.mentionedPests);
  const adviceProblem = adviceProblemsIn(ctx);

  // The same report builder selects the media cards the API will return, including retrieved fallback cards.
  const fromTools = imageUrlsIn(records.map((record) => record.envelope.data));
  const videoMetadata = videoMetadataIn(records.map((record) => record.envelope.data));
  answer = {
    ...answer,
    images: answer.images.filter((image) => fromTools.has(image.url)),
    videos: (answer.videos ?? []).flatMap((video) => {
      const source = videoMetadata.get(video.url);
      return source ? [{ url: video.url, ...source }] : [];
    }).slice(0, 2),
  };
  if (!options.plainText) answer = removeMediaDenials(answer, records);

  // The direct answer gets every check a step gets; a sentence that puts something on a source must also match it.
  const asked = answer.summary.flatMap((line) => sentences(line)).filter((sentence) => {
    const problems = adviceProblem(sentence);
    problems.forEach((problem) => limitations.push(note(language, NOTE_FOR[problem])));
    return problems.length === 0;
  });
  // Each different sentence is verified once however often the answer repeats it.
  const distinct = [...new Set(asked)];
  const positionOf = (index: number): number => distinct.indexOf(asked[index]);
  const strict = entailmentUpgrade(records);
  const upgrade = async (claim: AtomicClaim, allUnits: EvidenceUnit[], decision: ClaimDecision): Promise<ClaimDecision> =>
    mustMatchRecord(distinct[claim.sentenceIndex] ?? "") ? strict(claim, allUnits, decision) : decision;
  resetSemanticUsage();
  const atomic = distinct.length ? await verifyAtomicClaims(distinct.join(" "), unitsFromRecords(records), upgrade) : { decisions: [], dropped: 0 };
  if (atomic.decisions.some((decision) => decision.verdict !== "SUPPORTED" && mustMatchRecord(distinct[decision.claim.sentenceIndex] ?? ""))) {
    limitations.push(note(language, "relation"));
  }
  const direct = keptSummary(asked, atomic.decisions, positionOf);
  const summary = direct ? [direct] : [];

  const sections = answer.sections.map((section) => ({
    title: section.title,
    kind: section.kind,
    lines: section.lines.flatMap((line) => {
      const kept = sentences(line).filter((sentence) => {
        const problems = adviceProblem(sentence);
        problems.forEach((problem) => limitations.push(note(language, NOTE_FOR[problem])));
        return problems.length === 0;
      });
      return kept.length ? [kept.join(" ")] : [];
    }),
  })).filter((section) => section.lines.length);

  const checked: CheckedAnswer = {
    ...answer,
    summary,
    sections,
    limitations: answer.limitations.filter((line) => sentences(line).every((sentence) => unsupportedIn(sentence, ctx).length === 0)),
  };
  const text = answerText(checked);
  const official = latestOfficialPrice(records);
  if (records.some((record) => record.name === "get_weather_data" && record.envelope.status === "UNAVAILABLE") && !/unavailable|නොමැත|கிடைக்கவில்லை/i.test(text)) {
    limitations.push(weatherNote(language));
  }
  for (const line of documentLimitations(records, language)) limitations.push(line);
  // An empty answer is replaced by one sentence in the response; it is not repeated as a note.
  const claims = official && text.includes(String(official.modalPrice)) ? [priceClaim(official)] : [];
  const evidence = records.flatMap((record) => (record.envelope.evidenceRefs ?? []).map((id) => ({
    id,
    source: record.name,
    note: record.envelope.status,
  })));
  return { answer: checked, limitations: [...new Set(limitations)], claims, evidence, semantic: semanticUsage() };
}

/**
 * A plain-text answer to a research question, checked like a presented one and kept in the order it was
 * written. A paragraph is held to what a retrieved record states: a sentence about a source, a place and a
 * zone, a cause, or a named product is removed when no record states it. A line of a list gets the advice
 * checks alone, the same as under a heading in a structured answer, so a list of steps survives.
 */
export async function groundResearchText(
  draft: string,
  records: ToolExecutionRecord[],
  language: "en" | "si" | "ta",
  options: { mentionedCrops?: string[]; mentionedPests?: string[] } = {}
): Promise<Grounding> {
  const imagePatterns = reportFromRecords(records, []).some((block) => block.type === "image") ? MISSING_IMAGE : [];
  const blocks = plainBlocks(draft).map((block) => block.kind === "paragraph"
    ? { ...block, line: withoutMediaDenials(block.line, imagePatterns) }
    : {
      ...block,
      title: block.title ? withoutMediaDenials(block.title, imagePatterns) : block.title,
      lines: block.lines.map((line) => ({ ...line, text: withoutMediaDenials(line.text, imagePatterns) })),
    });
  const limitations: string[] = [];
  const adviceProblem = adviceChecker(records, options.mentionedCrops, options.mentionedPests);
  const lists = blocks.map((block) => {
    if (block.kind !== "list") return undefined;
    const lines = block.lines.flatMap((line) => {
      const kept = sentences(line.text).filter((sentence) => {
        const problems = adviceProblem(sentence);
        problems.forEach((problem) => limitations.push(note(language, NOTE_FOR[problem])));
        return problems.length === 0;
      });
      // When a line loses a sentence, what is left is still the same step or point.
      return kept.length ? [{ text: kept.join(" "), numbered: line.numbered }] : [];
    });
    return lines.length ? { title: block.title, lines } : undefined;
  });
  const result = await groundPresentation(
    {
      summary: blocks.flatMap((block) => (block.kind === "paragraph" ? [block.line] : [])),
      sections: [], metrics: [], images: [], limitations: [],
    },
    records, language, { ...options, plainText: true },
  );
  // The kept sentences of the paragraphs go back where they were written.
  const kept = sentences(result.answer.summary[0] ?? "");
  let at = 0;
  const out: string[] = [];
  blocks.forEach((block, index) => {
    if (block.kind === "paragraph") {
      const mine = sentences(block.line).filter((sentence) => {
        if (kept[at] !== sentence) return false;
        at += 1;
        return true;
      });
      if (mine.length) out.push(...(blocks[index - 1]?.kind === "list" ? [""] : []), mine.join(" "));
      return;
    }
    const list = lists[index];
    if (list) out.push("", ...(list.title ? [list.title] : []), ...plainList(list));
  });
  let text = out.join("\n").trim();
  const weatherMissing = records.some((record) => record.name === "get_weather_data" && record.envelope.status === "UNAVAILABLE");
  if (weatherMissing && !/unavailable|නොමැත|கிடைக்கவில்லை/i.test(text)) {
    text = `${text} ${weatherNote(language)}`.trim();
  }
  for (const line of documentLimitations(records, language)) {
    if (!text.includes(line)) text = `${text} ${line}`.trim();
  }
  return {
    text: text || unwrittenAnswer(language, records),
    limitations: [...new Set([...result.limitations, ...limitations])],
    claims: result.claims,
    evidence: result.evidence,
    semantic: result.semantic,
  };
}

export function budgetLimitation(language: "en" | "si" | "ta"): string {
  return note(language, "budget");
}

export function envelopeEvidence(envelope: ToolEnvelope): string[] {
  return envelope.evidenceRefs ?? [];
}
