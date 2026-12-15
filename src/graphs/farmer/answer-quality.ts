import type { FarmerUnderstanding } from "./understanding.js";
import type { ToolExecutionRecord } from "./types.js";

export function observedWeatherReply(records: ToolExecutionRecord[], language: "en" | "si" | "ta"): string | undefined {
  const data = [...records].reverse().find((record) => record.name === "get_weather_data" && record.envelope.status === "OK")?.envelope.data;
  if (!data || typeof data !== "object") return undefined;
  const { location, source, observedAt, temperatureC, humidityPct } = data as Record<string, unknown>;
  if (typeof location !== "string" || typeof source !== "string" || typeof observedAt !== "string") return undefined;
  const temperature = typeof temperatureC === "number" && Number.isFinite(temperatureC) ? `${temperatureC}°C` : undefined;
  const humidity = typeof humidityPct === "number" && Number.isFinite(humidityPct) ? `${humidityPct}%` : undefined;
  if (!temperature && !humidity) return undefined;
  const locale = language === "si" ? "si-LK" : language === "ta" ? "ta-LK" : "en-LK";
  const date = new Date(observedAt);
  if (Number.isNaN(date.getTime())) return undefined;
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Colombo" }).format(date);
  const labels = language === "si" ? ["උෂ්ණත්වය", "ආර්ද්‍රතාව"] : language === "ta" ? ["வெப்பநிலை", "ஈரப்பதம்"] : ["Temperature", "Humidity"];
  const measurements = [temperature && `${labels[0]} ${temperature}`, humidity && `${labels[1]} ${humidity}`].filter(Boolean).join(" · ");
  return `${location} · ${time}\n${measurements}\n${source}`;
}

export function stripUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, "").replace(/\s{2,}/g, " ").trim();
}

export function dedupeSentences(text: string): string {
  const parts = stripUrls(text).split(/(?<=[.!?。])\s+/);
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of parts) {
    const key = part.toLocaleLowerCase("en").replace(/\s+/g, " ").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kept.push(part.trim());
  }
  return kept.join(" ");
}

export function usesAnswerScript(text: string, language: "en" | "si" | "ta"): boolean {
  if (language === "si") return (text.match(/[\u0D80-\u0DFF]/g) ?? []).length >= 12;
  if (language === "ta") return (text.match(/[\u0B80-\u0BFF]/g) ?? []).length >= 12;
  return true;
}

function clip(text: string): string {
  const clean = stripUrls(text)
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g, "")
    .replace(/\bP\.?\s*O\.?\s*Box\b[^.]{0,60}/gi, "")
    .replace(/\bAddress\s*:\s*/gi, "")
    .replace(/\bE-?\s*Mail\s*:\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > 160 ? `${clean.slice(0, 157)}...` : clean;
}

export function cultivationReply(
  language: "en" | "si" | "ta",
  location: string,
  evidence: Array<{ source?: string; text: string }>,
  weatherMissing: boolean,
  crop?: string,
): string {
  const place = location || (language === "si" ? "ඒ ප්‍රදේශය" : language === "ta" ? "அந்த இடம்" : "that place");
  const weather = weatherMissing
    ? language === "si"
      ? " කාලගුණ වාර්තාව දැනට නැත. වැස්ස හෝ උෂ්ණත්වය මම අනුමාන නොකරමි."
      : language === "ta"
        ? " வானிலைப் பதிவு இப்போது இல்லை. மழை அல்லது வெப்பநிலையை நான் ஊகிக்கமாட்டேன்."
        : " Weather data is unavailable, so this does not use rainfall or temperature."
    : "";
  const subject = crop ? `${place} හි ${crop}` : place;
  if (!evidence.length) {
    if (language === "si") return crop
      ? `${place} හි ${crop} වවන්න හොඳද කියා කියන්න පුළුවන් නිල සටහනක් මෙහි නැත.${weather}`
      : `${subject} සඳහා මේ කාලේ වවන්න හොඳ බෝග මොනවාද කියා කියන්න පුළුවන්, ඒ ස්ථානයට හෝ ඒ දිස්ත්‍රික්කයට අදාළ නිල වගා මාර්ගෝපදේශයක් මෙහි නැත.${weather}`;
    if (language === "ta") return `${place} இடத்தில் இப்போது எதைப் பயிரிடலாம் என்று சொல்ல, அந்த இடம் அல்லது மாவட்டத்துக்கான அதிகாரப்பூர்வ வழிகாட்டுதல் இங்கே இல்லை.${weather}`;
    return `There is no official cultivation guide here for ${place} or its district, so I cannot name crops to grow there now.${weather}`;
  }
  const top = evidence[0];
  const point = clip(top.text);
  const source = top.source ? `${top.source}: ` : "";
  if (language === "si") return `${place} ගැන හමු වූ සටහන මෙයයි. ${source}${point} මෙය සම්පූර්ණ බෝග ලැයිස්තුවක් නොවේ. මෙහි නැති බෝගයක් මම නිර්දේශ නොකරමි.${weather}`;
  if (language === "ta") return `${place} பற்றி கிடைத்த குறிப்பு இது. ${source}${point} இது முழு பயிர் பட்டியல் அல்ல. இல்லாத பயிரை நான் பரிந்துரைக்கமாட்டேன்.${weather}`;
  return `This is the note that matches ${place}. ${source}${point} It is not a complete crop list, and I will not add crops that are absent from it.${weather}`;
}

export function weatherReply(language: "en" | "si" | "ta", location: string): string {
  const place = location || (language === "si" ? "ඒ ප්‍රදේශය" : language === "ta" ? "அந்த இடம்" : "that place");
  if (language === "si") return `${place} සඳහා කාලගුණ වාර්තාව දැනට නැත. වැස්ස හෝ උෂ්ණත්වය මම අනුමාන නොකරමි.`;
  if (language === "ta") return `${place}க்கான வானிலைப் பதிவு இப்போது இல்லை. மழை அல்லது வெப்பநிலையை நான் ஊகிக்கமாட்டேன்.`;
  return `Weather for ${place} is unavailable. I will not guess rainfall or temperature.`;
}

function englishLead(text: string, language: "en" | "si" | "ta"): boolean {
  if (language === "en") return false;
  const first = text.split(/(?<=[.!?])\s+/)[0] ?? text;
  const letters = (first.match(/[A-Za-z]/g) ?? []).length;
  const script = language === "ta" ? /[\u0B80-\u0BFF]/g : /[\u0D80-\u0DFF]/g;
  return letters > 20 && (first.match(script) ?? []).length < 8;
}

export function shouldReplaceCultivation(understanding: FarmerUnderstanding | undefined, text: string, language: "en" | "si" | "ta"): boolean {
  if (!understanding || understanding.task !== "cultivation_recommendation") return false;
  return !usesAnswerScript(text, language) || text.length > 900 || englishLead(text, language);
}
