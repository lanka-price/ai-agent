import type { Claim } from "../../schemas/claim.js";
import type { ToolEnvelope, ToolExecutionRecord } from "./types.js";
import { isPriceFacts, officialPriceSentence, priceClaim, type PriceFacts } from "./price-answer.js";

const DOSE = /\d+(?:\.\d+)?\s*(?:ml|g|kg|l)\s*\/\s*(?:l|ha|acre|plant)/i;
const RAIN = /\d+(?:\.\d+)?\s*mm\b/i;
const RUPEE = /(?:Rs\.?|රු\.?|ரூ\.?)\s*(\d[\d,]*(?:\.\d+)?)/gi;
const ISO_DATE = /\d{4}-\d{2}-\d{2}/g;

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
    if (!record.name.startsWith("get_") && record.name !== "compare_markets" && record.name !== "compare_periods") continue;
    if (!record.name.includes("price") && record.name !== "compare_markets" && record.name !== "compare_periods" && record.name !== "get_market_statistics" && record.name !== "get_data_coverage") continue;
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

function note(language: "en" | "si" | "ta", kind: "price" | "dose" | "rain" | "budget"): string {
  const copy = {
    en: {
      price: "A rupee figure was removed because it was not in the official price record.",
      dose: "A chemical dose was removed because no official source returned that instruction.",
      rain: "A rainfall figure was removed because no weather observation returned it.",
      budget: "The assistant stopped because it reached its step limit. What follows uses only the records already retrieved.",
    },
    si: {
      price: "නිල මිල වාර්තාවේ නැති රුපියල් අගයක් ඉවත් කළා.",
      dose: "නිල මූලාශ්‍රයක් නැති ඖෂධ මාත්‍රාවක් ඉවත් කළා.",
      rain: "කාලගුණ නිරීක්ෂණයක නැති වර්ෂාපතන අගයක් ඉවත් කළා.",
      budget: "පියවර සීමාව නිසා නැවතුණා. දැනට ලැබුණු වාර්තා පමණයි.",
    },
    ta: {
      price: "அதிகாரப்பூர்வ பதிவில் இல்லாத ரூபாய் தொகை நீக்கப்பட்டது.",
      dose: "அதிகாரப்பூர்வ ஆதாரம் இல்லாத மருந்தளவு நீக்கப்பட்டது.",
      rain: "வானிலை பதிவில் இல்லாத மழை அளவு நீக்கப்பட்டது.",
      budget: "படி வரம்பை அடைந்ததால் நிறுத்தப்பட்டது. ஏற்கெனவே பெற்ற பதிவுகள் மட்டும்.",
    },
  } as const;
  return copy[language][kind];
}

export function groundAnswer(
  draft: string,
  records: ToolExecutionRecord[],
  language: "en" | "si" | "ta"
): { text: string; limitations: string[]; claims: Claim[]; evidence: Array<{ id: string; source?: string; note: string }> } {
  const allowedPrices = priceNumbers(records);
  const blob = evidenceBlob(records);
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
    kept.push(sentence);
  }

  const official = latestOfficialPrice(records);
  let text = kept.join(" ").trim();
  if (!text && official) text = officialPriceSentence(official, language);
  if (!text) {
    text = language === "si"
      ? "මේ ප්‍රශ්නයට තහවුරු වාර්තාවක් මෙතැනින් ලැබුණේ නැහැ."
      : language === "ta"
        ? "இந்தக் கேள்விக்கு உறுதிப்படுத்தப்பட்ட பதிவு இங்கிருந்து கிடைக்கவில்லை."
        : "There is no verified record here for that part of the question.";
  }

  const claims = official && text.includes(String(official.modalPrice)) ? [priceClaim(official)] : [];
  const evidence = records.flatMap((record) => (record.envelope.evidenceRefs ?? []).map((id) => ({
    id,
    source: record.name,
    note: record.envelope.status,
  })));
  return { text, limitations: [...new Set(limitations)], claims, evidence };
}

export function budgetLimitation(language: "en" | "si" | "ta"): string {
  return note(language, "budget");
}

export function envelopeEvidence(envelope: ToolEnvelope): string[] {
  return envelope.evidenceRefs ?? [];
}
