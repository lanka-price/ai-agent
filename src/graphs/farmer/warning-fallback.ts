import type { z } from "zod";
import { logger } from "../../observability/logger.js";
import type { AnswerResponseSchema } from "../../schemas/response.js";
import { agriRepository } from "../../repositories/supabase_agri_repository.js";
import type { AgriChunkMetadata } from "../../ingestion/types.js";
import { warningIsActive } from "./agri-search.js";
import { GAZETTEER, resolvePlace } from "./locations.js";
import type { ReportBlock } from "./report.js";
import type { ToolExecutionRecord } from "./types.js";

export type WarningKind = "landslide" | "flood";
type Answer = z.infer<typeof AnswerResponseSchema>;

export interface SituationFallback {
  district: string;
  noActiveWarnings: WarningKind[];
  note: string;
  id: string;
  title: string;
  date: string;
  text: string;
  source: string;
  url: string;
}

interface DisasterEvent { id: number; content: string; metadata: AgriChunkMetadata }

const KINDS: Record<WarningKind, RegExp> = {
  landslide: /land\s?slides?|නාය\s?යෑ|නායයෑ|නායයා|மண்சரிவு/iu,
  flood: /\bflood(?:s|ing)?\b|ගංවතුර|வெள்ள/iu,
};
const WARNING_WORDS = /\b(?:warnings?|alerts?|advis(?:ory|ories)|risks?)\b|අනතුරු|අවදානම|எச்சரிக்கை|அபாய/iu;

/** The warning kinds a farmer asks about specifically. */
export function askedWarnings(message: string): WarningKind[] {
  if (!WARNING_WORDS.test(message)) return [];
  return (Object.keys(KINDS) as WarningKind[]).filter((kind) => KINDS[kind].test(message));
}

/** District named in free text, including Sinhala and Tamil spellings. */
export function districtInText(text: string): string | undefined {
  const lower = text.toLocaleLowerCase("en");
  let best: { district: string; length: number } | undefined;
  for (const place of GAZETTEER) {
    for (const label of [place.name, ...place.aliases]) {
      const name = label.toLocaleLowerCase("en");
      // Sinhala and Tamil case endings replace the final vowel sign: பதுளை → பதுளையில், යාපනය → යාපනයේ.
      const stem = /[\u0B80-\u0DFF]$/.test(name) ? name.replace(/[\u0BBE-\u0BCD\u0DCA-\u0DDF]$/, "") : name;
      if (lower.includes(stem) && name.length > (best?.length ?? 0)) best = { district: place.district, length: name.length };
    }
  }
  return best?.district ?? resolvePlace(text)?.district;
}

const same = (a: string | null | undefined, b: string) => (a ?? "").trim().toLocaleLowerCase("en") === b.trim().toLocaleLowerCase("en");

function warnsOf(event: DisasterEvent, kind: WarningKind, district: string): boolean {
  const { event_type: type, district: where, doc_title: title } = event.metadata;
  // Station-based flood warnings carry no district, so any active one may cover this district.
  if (where && !same(where, district)) return false;
  if (type === `${kind}_warning`) return true;
  return type === "weather_advisory" && KINDS[kind].test(title ?? "") && !/withdraw/i.test(title ?? "");
}

export function situationFallbackFor(events: DisasterEvent[], district: string, asked: WarningKind[], now: number): SituationFallback | undefined {
  if (!asked.length) return undefined;
  const active = events.filter((event) => warningIsActive({ ...event.metadata, doc_type: event.metadata.doc_type ?? "disaster_warning" }, now));
  if (asked.some((kind) => active.some((event) => warnsOf(event, kind, district)))) return undefined;
  const report = active
    .filter((event) => event.metadata.event_type === "disaster_situation" && same(event.metadata.district, district))
    .sort((a, b) => (b.metadata.issued_at ?? "").localeCompare(a.metadata.issued_at ?? ""))[0];
  const date = (report?.metadata.published_date || report?.metadata.issued_at || "").slice(0, 10);
  if (!report || !date) return undefined;
  return {
    district,
    noActiveWarnings: asked,
    note: `No active ${asked.join(" or ")} warning is on record for ${district} district. This is the general DMC situation report for the district.`,
    id: `agri:${report.id}`,
    title: report.metadata.doc_title,
    date,
    text: report.content.replace(/\s+/g, " ").trim().slice(0, 480),
    source: report.metadata.source_name || "Disaster Management Centre",
    url: report.metadata.source_url,
  };
}

export async function findSituationFallback(
  message: string,
  district: string | undefined,
  load: (types: string[]) => Promise<DisasterEvent[]> = (types) => agriRepository.disasterEvents(types),
  now = Date.now(),
): Promise<SituationFallback | undefined> {
  const asked = askedWarnings(message);
  if (!asked.length || !district) return undefined;
  try {
    const events = await load(["landslide_warning", "flood_warning", "weather_advisory", "disaster_situation"]);
    return situationFallbackFor(events, district, asked, now);
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "Situation report lookup failed");
    return undefined;
  }
}

const KIND_LABEL: Record<"en" | "si" | "ta", Record<WarningKind, string>> = {
  en: { landslide: "landslide", flood: "flood" },
  si: { landslide: "නායයෑම්", flood: "ගංවතුර" },
  ta: { landslide: "மண்சரிவு", flood: "வெள்ள" },
};

function localDistrict(district: string, language: "en" | "si" | "ta"): string {
  if (language === "en") return district;
  const script = language === "si" ? /[\u0D80-\u0DFF]/ : /[\u0B80-\u0BFF]/;
  return GAZETTEER.find((place) => place.name === district)?.aliases.find((alias) => script.test(alias)) ?? district;
}

const MONTHS: Record<"en" | "si" | "ta", string[]> = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  si: ["ජනවාරි", "පෙබරවාරි", "මාර්තු", "අප්‍රේල්", "මැයි", "ජූනි", "ජූලි", "අගෝස්තු", "සැප්තැම්බර්", "ඔක්තෝබර්", "නොවැම්බර්", "දෙසැම්බර්"],
  ta: ["ஜனவரி", "பெப்ரவரி", "மார்ச்", "ஏப்ரல்", "மே", "ஜூன்", "ஜூலை", "ஆகஸ்ட்", "செப்டம்பர்", "அக்டோபர்", "நவம்பர்", "டிசம்பர்"],
};

function localDate(date: string, language: "en" | "si" | "ta"): string {
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const month = match && MONTHS[language][Number(match[2]) - 1];
  if (!match || !month) return date;
  const day = Number(match[3]);
  return language === "si" ? `${match[1]} ${month} ${day}` : `${day} ${month} ${match[1]}`;
}

const HAZARDS: Record<string, [string, string]> = {
  "heavy rain": ["තද වැසි", "கனமழை"], "high wind": ["තද සුළඟ", "பலத்த காற்று"], "strong wind": ["තද සුළඟ", "பலத்த காற்று"],
  flood: ["ගංවතුර", "வெள்ளம்"], landslide: ["නායයෑම", "மண்சரிவு"], lightning: ["අකුණු", "மின்னல்"], drought: ["නියඟය", "வறட்சி"],
  cyclone: ["සුළි කුණාටුව", "சூறாவளி"], tornado: ["සුළි සුළඟ", "சுழல்காற்று"], "earth slip": ["පස් කඩා වැටීම", "மண் சரிதல்"],
  "rock fall": ["ගල් කඩා වැටීම", "பாறை வீழ்ச்சி"], "cutting failure": ["කැපුම් කඩා වැටීම", "வெட்டுச் சரிவு"],
  "sea erosion": ["මුහුදු ඛාදනය", "கடலரிப்பு"], tsunami: ["සුනාමි", "சுனாமி"], disaster: ["ආපදාව", "அனர்த்தம்"],
};

const REPORT = /^DMC situation report \d{4}-\d{2}-\d{2}: (.+?) district affected by (.+?)(?: since (\d{4}-\d{2}-\d{2}))?(?: in (\d+) DS divisions)?\. (\d+) families \((\d+) people\) affected; deaths (\d+), injured (\d+), missing (\d+)\.$/;

/** The stored report is English; its fixed shape is restated in the farmer's language. */
function reportDetail(fallback: SituationFallback, language: "en" | "si" | "ta"): string {
  const plain = fallback.text.replace(/^DMC situation report \d{4}-\d{2}-\d{2}:\s*/i, "");
  const match = fallback.text.match(REPORT);
  if (language === "en" || !match) return plain;
  const [, , hazards, since, divisions, families, people, deaths, injured, missing] = match;
  const names = hazards.split(" / ").map((hazard) => HAZARDS[hazard.toLowerCase()]?.[language === "si" ? 0 : 1]);
  if (names.some((name) => !name)) return plain;
  const hazard = [...new Set(names)].join(", ");
  const place = localDistrict(fallback.district, language);
  const from = since ? localDate(since, language) : "";
  const ds = divisions ? Number(divisions) : 0;
  if (language === "si") {
    return `${place} දිස්ත්‍රික්කය${from ? ` ${from} සිට` : ""} ${hazard} හේතුවෙන් බලපෑමට ලක්ව ඇත${ds ? ` (ප්‍රාදේශීය ලේකම් කොට්ඨාස ${ds})` : ""}. පවුල් ${families}ක් (පුද්ගලයන් ${people}ක්) බලපෑමට ලක්ව ඇත; මරණ ${deaths}, තුවාල ${injured}, අතුරුදන් ${missing}.`;
  }
  return `${place} மாவட்டம்${from ? ` ${from} முதல்` : ""} ${hazard} காரணமாக பாதிக்கப்பட்டுள்ளது${ds ? ` (${ds} பிரதேச செயலாளர் பிரிவுகள்)` : ""}. ${families} குடும்பங்கள் (${people} பேர்) பாதிக்கப்பட்டுள்ளனர்; இறப்பு ${deaths}, காயம் ${injured}, காணாமல் போனோர் ${missing}.`;
}

export function situationFallbackText(fallback: SituationFallback, language: "en" | "si" | "ta"): string {
  const place = localDistrict(fallback.district, language);
  const date = localDate(fallback.date, language);
  const labels = fallback.noActiveWarnings.map((kind) => KIND_LABEL[language][kind]);
  const detail = reportDetail(fallback, language);
  if (language === "si") {
    return `${place} දිස්ත්‍රික්කයට දැනට ක්‍රියාත්මක ${labels.join(" හෝ ")} අනතුරු ඇඟවීමක් අප සතු වාර්තාවල නැත. ආපදා කළමනාකරණ මධ්‍යස්ථානයේ (DMC) ${date} දිනැති සාමාන්‍ය තත්ත්ව වාර්තාව මෙන්න:\n${detail}`;
  }
  if (language === "ta") {
    return `${place} மாவட்டத்திற்கு தற்போது நடைமுறையில் உள்ள ${labels.join(" அல்லது ")} எச்சரிக்கை எங்கள் பதிவுகளில் இல்லை. அனர்த்த முகாமைத்துவ நிலையத்தின் (DMC) ${date} தேதியிட்ட பொது நிலைமை அறிக்கை இதோ:\n${detail}`;
  }
  return `No active ${labels.join(" or ")} warning is on record for ${place} district. Here is the general DMC situation report dated ${date}:\n${detail}`;
}

export function situationFallbackIn(records: ToolExecutionRecord[]): SituationFallback | undefined {
  for (const record of [...records].reverse()) {
    if (record.name !== "get_weather_data") continue;
    const found = (record.envelope.data as { situationFallback?: SituationFallback } | undefined)?.situationFallback;
    if (found?.text && found.date && found.noActiveWarnings?.length) return found;
  }
  return undefined;
}

/** Leads the answer with the notice and adds the report as a source card. */
export function withSituationFallback(response: Answer, fallback: SituationFallback, language: "en" | "si" | "ta"): Answer {
  const card: ReportBlock = { type: "evidence", id: fallback.id, summary: reportDetail(fallback, language), source: fallback.source, url: fallback.url };
  const report = (response.report ?? []).filter((block) => !(block.type === "evidence" && block.url === fallback.url));
  // The notice takes the place of the opening paragraph, which answers the same question.
  const [lead, ...rest] = response.content.trim().split(/\n\s*\n/);
  const replacesLead = rest.length > 0 && !lead.includes("\n") && (WARNING_WORDS.test(lead) || fallback.noActiveWarnings.some((kind) => KINDS[kind].test(lead)));
  const body = replacesLead ? rest : [lead, ...rest];
  return { ...response, content: [situationFallbackText(fallback, language), ...body].filter(Boolean).join("\n\n"), report: [card, ...report] };
}
