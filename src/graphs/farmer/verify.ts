import type { Claim } from "../../schemas/claim.js";
import type { ToolEnvelope, ToolExecutionRecord } from "./types.js";
import { unitsFromRecords } from "./evidence-scope.js";
import { verifyAtomicClaims } from "../../claims/atomic.js";
import { resetSemanticUsage, sameRecordEntailment, semanticEligible, semanticUsage } from "../../claims/semantic.js";
import { isPriceFacts, officialPriceSentence, priceClaim, type PriceFacts } from "./price-answer.js";

const DOSE = /\d+(?:\.\d+)?\s*(?:ml|g|kg|l)\s*\/\s*(?:l|ha|acre|plant)/i;
const RAIN = /\d+(?:\.\d+)?\s*mm\b/i;
const RUPEE = /(?:Rs\.?|රු\.?|ரூ\.?)\s*(\d[\d,]*(?:\.\d+)?)/gi;
const ISO_DATE = /\d{4}-\d{2}-\d{2}/g;
const ADVICE = /grow|plant|suited|recommend|harvest|maha|yala|මහ|යල/i;
const CROP_WORD = /beans|carrot|cabbage|leeks|potato|beet|chilli|chili|tomato|brinjal|onion|pumpkin|capsicum/i;

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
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

function note(language: "en" | "si" | "ta", kind: "price" | "dose" | "rain" | "budget" | "crop" | "relation"): string {
  const copy = {
    en: {
      price: "A rupee figure was removed because it was not in the official price record.",
      dose: "A chemical dose was removed because no official source returned that instruction.",
      rain: "A rainfall figure was removed because no weather observation returned it.",
      budget: "The assistant stopped because it reached its step limit. What follows uses only the records already retrieved.",
      crop: "A crop suggestion was removed because that crop was not in the retrieved records.",
      relation: "A relationship was removed because no single record states it. Separate records were not joined into a new fact.",
    },
    si: {
      price: "නිල මිල වාර්තාවේ නැති රුපියල් අගයක් ඉවත් කළා.",
      dose: "නිල මූලාශ්‍රයක් නැති ඖෂධ මාත්‍රාවක් ඉවත් කළා.",
      rain: "කාලගුණ නිරීක්ෂණයක නැති වර්ෂාපතන අගයක් ඉවත් කළා.",
      budget: "පියවර සීමාව නිසා නැවතුණා. දැනට ලැබුණු වාර්තා පමණයි.",
      crop: "ලැබුණු වාර්තාවල නැති බෝග යෝජනාවක් ඉවත් කළා.",
      relation: "එක් වාර්තාවක නැති සම්බන්ධයක් ඉවත් කළා. වෙන වෙනම වාර්තා එකට ගලපන්නේ නැහැ.",
    },
    ta: {
      price: "அதிகாரப்பூர்வ பதிவில் இல்லாத ரூபாய் தொகை நீக்கப்பட்டது.",
      dose: "அதிகாரப்பூர்வ ஆதாரம் இல்லாத மருந்தளவு நீக்கப்பட்டது.",
      rain: "வானிலை பதிவில் இல்லாத மழை அளவு நீக்கப்பட்டது.",
      budget: "படி வரம்பை அடைந்ததால் நிறுத்தப்பட்டது. ஏற்கெனவே பெற்ற பதிவுகள் மட்டும்.",
      crop: "பெற்ற பதிவுகளில் இல்லாத பயிர் பரிந்துரை நீக்கப்பட்டது.",
      relation: "ஒரு பதிவில் இல்லாத தொடர்பு நீக்கப்பட்டது. தனி பதிவுகள் இணைக்கப்படவில்லை.",
    },
  } as const;
  return copy[language][kind];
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

export async function groundAnswer(
  draft: string,
  records: ToolExecutionRecord[],
  language: "en" | "si" | "ta"
): Promise<{ text: string; limitations: string[]; claims: Claim[]; evidence: Array<{ id: string; source?: string; note: string }>; semantic: ReturnType<typeof semanticUsage> }> {
  const allowedPrices = priceNumbers(records);
  const blob = evidenceBlob(records);
  const units = unitsFromRecords(records);
  const weatherOk = records.some((record) => record.name === "get_weather_data" && record.envelope.status === "OK");
  const limitations: string[] = [];
  const kept: string[] = [];

  for (const sentence of sentences(draft)) {
    const rupees = [...sentence.matchAll(RUPEE)].map((match) => match[1].replace(/,/g, ""));
    const badPrice = rupees.some((value) => !allowedPrices.has(value) && !allowedPrices.has(String(Math.round(Number(value)))));
    const badDose = DOSE.test(sentence) && !blob.toLowerCase().includes(sentence.match(DOSE)?.[0]?.toLowerCase() ?? "\u0000");
    const badRain = RAIN.test(sentence) && !weatherOk;
    const dates = sentence.match(ISO_DATE) ?? [];
    const badDate = dates.some((date) => !blob.includes(date));
    const namedCrops = sentence.match(new RegExp(CROP_WORD, "gi")) ?? [];
    const missingCrop = ADVICE.test(sentence) && namedCrops.some((crop) => !blob.toLowerCase().includes(crop.toLowerCase()));
    const seasonAsWeather = !weatherOk && /\bmaha\b|\byala\b/i.test(sentence) && /rain|wet|monsoon|වැස්ස|மழை/i.test(sentence);
    if (badPrice) {
      limitations.push(note(language, "price"));
      continue;
    }
    if (badDose) {
      limitations.push(note(language, "dose"));
      continue;
    }
    if (badRain || badDate) {
      if (badRain) limitations.push(note(language, "rain"));
      if (badDate) limitations.push(note(language, "price"));
      continue;
    }
    if (missingCrop || seasonAsWeather) {
      limitations.push(note(language, missingCrop ? "crop" : "rain"));
      continue;
    }
    kept.push(sentence);
  }

  resetSemanticUsage();
  let modelBudget = records.some(({ name }) => name === "investigate_crop_problem") ? 2 : 4;
  const atomic = await verifyAtomicClaims(kept.join(" "), units, async (claim, allUnits, decision) => {
    if (!semanticEligible(claim) || modelBudget <= 0) return decision;
    const judged = await sameRecordEntailment(claim, allUnits, modelBudget);
    modelBudget -= judged.modelCalls;
    if (judged.verdict === "UNCHANGED") return decision;
    return {
      ...decision,
      verdict: judged.verdict === "SUPPORTED" ? "SUPPORTED" : "CONTRADICTED",
      tier: 3,
      evidenceIds: judged.evidenceId ? [judged.evidenceId] : [],
      reason: judged.reason,
    };
  });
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
    const weatherNote = language === "si"
      ? "කාලගුණ දත්ත නොමැත. අද වර්ෂාව මේ පිළිතුරට ඇතුළත් නැහැ."
      : language === "ta"
        ? "வானிலை தரவு கிடைக்கவில்லை. இன்றைய மழை இந்த பதிலில் இல்லை."
        : "Weather data is unavailable, so this does not use today's rainfall.";
    text = `${text} ${weatherNote}`.trim();
    limitations.push(weatherNote);
  }
  if (!text) {
    text = language === "si"
      ? "මේ ප්‍රශ්නයට තහවුරු වාර්තාවක් මෙතැනින් ලැබුණේ නැහැ."
      : language === "ta"
        ? "இந்தக் கேள்விக்கு உறுதிப்படுத்தப்பட்ட பதிவு இங்கிருந்து கிடைக்கவில்லை."
        : "There is no verified record here for that part of the question.";
  }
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

export function budgetLimitation(language: "en" | "si" | "ta"): string {
  return note(language, "budget");
}

export function envelopeEvidence(envelope: ToolEnvelope): string[] {
  return envelope.evidenceRefs ?? [];
}
