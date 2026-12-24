import type { EventChunk } from "../types.js";

/** One warning event is one row; the cap keeps rows short enough to quote whole. */
export const EVENT_MAX_CHARS = 300;

const DISTRICTS = [
  "Colombo", "Gampaha", "Kalutara", "Kandy", "Matale", "Nuwara Eliya", "Galle", "Matara", "Hambantota", "Jaffna", "Kilinochchi",
  "Mannar", "Vavuniya", "Mullaitivu", "Batticaloa", "Ampara", "Trincomalee", "Kurunegala", "Puttalam", "Anuradhapura",
  "Polonnaruwa", "Badulla", "Monaragala", "Ratnapura", "Kegalle",
];
const DISTRICT_ALIASES: Record<string, string> = {
  killinochchi: "Kilinochchi", mulaitivu: "Mullaitivu", "nuwara-eliya": "Nuwara Eliya", nuwaraeliya: "Nuwara Eliya",
  moneragala: "Monaragala", rathnapura: "Ratnapura", kegalla: "Kegalle", trinco: "Trincomalee",
};

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

export function districtName(raw: string): string | undefined {
  const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
  const alias = DISTRICT_ALIASES[key.replace(/ /g, "")] ?? DISTRICT_ALIASES[key];
  if (alias) return alias;
  return DISTRICTS.find((name) => name.toLowerCase() === key);
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
}

/** Sri Lanka time (+05:30) to ISO UTC. */
export function slTime(year: number, month: number, day: number, hour = 0, minute = 0): string {
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - 330 * 60_000).toISOString();
}

function addHours(iso: string, hours: number): string {
  return new Date(Date.parse(iso) + hours * 3600_000).toISOString();
}

function clip(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= EVENT_MAX_CHARS) return clean;
  const cut = clean.lastIndexOf(" ", EVENT_MAX_CHARS - 1);
  return `${clean.slice(0, cut > 200 ? cut : EVENT_MAX_CHARS - 1)}…`;
}

function severityFrom(text: string): "low" | "moderate" | "high" | "critical" | null {
  if (/\b(?:level\s*3|red|critical|major flood|evacuat(?:e|ion)|extreme)\b/i.test(text)) return "critical";
  if (/\b(?:level\s*2|amber|moderate)\b/i.test(text)) return "moderate";
  if (/\b(?:high|minor flood|heavy rain|severe|alert)\b/i.test(text)) return "high";
  if (/\b(?:level\s*1|yellow|normal|low|watch|be watchful)\b/i.test(text)) return "low";
  return null;
}

function districtIn(text: string): string | null {
  const found = DISTRICTS.filter((district) => new RegExp(`\\b${district.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text));
  return found.length === 1 ? found[0] : null;
}

/** Packs whole sentences into parts of at most `max` characters after the prefix. */
function sentenceParts(prefix: string, text: string, max = EVENT_MAX_CHARS): string[] {
  const sentences = text.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z])/);
  const parts: string[] = [];
  let current = prefix;
  for (const sentence of sentences) {
    const joined = current === prefix ? `${prefix}${sentence}` : `${current} ${sentence}`;
    if (joined.length <= max) {
      current = joined;
      continue;
    }
    if (current !== prefix) parts.push(current);
    current = clip(`${prefix}${sentence}`);
  }
  if (current !== prefix) parts.push(current);
  return parts;
}

const ENGLISH_LINE = (line: string) => {
  const latin = line.match(/[A-Za-z]/g)?.length ?? 0;
  const other = line.match(/[\u0D80-\u0DFF\u0B80-\u0BFF]/g)?.length ?? 0;
  // Bamini-encoded Tamil shows up as Latin with ; $ ` inside words.
  const bamini = (line.match(/[a-z][;$`][a-z]/gi)?.length ?? 0) >= (line.length < 40 ? 1 : 2);
  return latin >= 6 && other === 0 && !bamini;
};

/** Landslide early warning (NBRO, mirrored by DMC): one event per district with its level and DS divisions. */
export function parseLandslideReport(text: string, sourceUrl: string): EventChunk[] {
  const id = text.match(/Message ID\s*:\s*(\S+)/i)?.[1];
  const validity = text.match(/From\s+(\d{1,2})[:.](\d{2})\s*hrs\s+on\s+(\d{1,2})\.(\d{1,2})\.(\d{4})\s+To\s+(\d{1,2})[:.](\d{2})\s*hrs\s+on\s+(\d{1,2})\.(\d{1,2})\.(\d{4})/i);
  if (!validity) return [];
  const [, fh, fm, fd, fmo, fy, th, tm, td, tmo, ty] = validity.map(Number) as number[];
  const issuedAt = slTime(fy, fmo, fd, fh, fm);
  const validUntil = slTime(ty, tmo, td, th, tm);
  const lines = text.split("\n");
  const header = lines.findIndex((line) => /Level 1/i.test(line) && /Level 2/i.test(line));
  if (header < 0) return [];
  const starts = [1, 2, 3].map((level) => lines[header].search(new RegExp(`Level ${level}`, "i")));
  // Division lists start left of their "Level 1" header, so the district column ends right after its own header.
  const districtEnd = lines[header].search(/District/i) + "District".length + 1;
  const bounds = [Math.min(districtEnd, starts[0] - 1), starts[1] - 4, starts[2] - 4];
  const blocks: Array<{ district?: string; levels: string[] }> = [];
  let current = { district: undefined as string | undefined, levels: ["", "", ""] };
  for (const line of lines.slice(header + 1)) {
    if (/^\s*Note\s*:/i.test(line)) break;
    const col0 = line.slice(0, Math.max(0, bounds[0])).trim();
    const cols = [line.slice(Math.max(0, bounds[0]), bounds[1]), line.slice(bounds[1], bounds[2]), line.slice(bounds[2])].map((part) => part.trim());
    const district = col0 ? districtName(col0.replace(/[^A-Za-z -]/g, "")) : undefined;
    if (district) current.district = district;
    cols.forEach((part, index) => { if (part) current.levels[index] += ` ${part}`; });
    if (cols.some((part) => /surrounding areas/i.test(part))) {
      blocks.push(current);
      current = { district: undefined, levels: ["", "", ""] };
    }
  }
  const names = ["Level 1 (Yellow) – be watchful", "Level 2 (Amber) – be alert", "Level 3 (Red) – evacuate"];
  const events: EventChunk[] = [];
  for (const block of blocks) {
    if (!block.district) continue;
    const level = [2, 1, 0].find((index) => block.levels[index].trim());
    if (level === undefined) continue;
    const dsds = block.levels[level]
      .replace(/Divisional Secretariat\s+Division\(s\)\s*\(DSD\)\s+and\s+surrounding areas\.?/i, "")
      .replace(/[*↑↓]/g, "").replace(/\s+and\s+/g, ", ").replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").replace(/^,\s*|,\s*$/g, "").trim();
    const content = clip(`NBRO landslide early warning ${names[level]} for ${block.district} district: ${dsds} DS divisions and surrounding areas. Valid ${fh}:${String(fm).padStart(2, "0")} ${fd}.${fmo}.${fy} to ${th}:${String(tm).padStart(2, "0")} ${td}.${tmo}.${ty}${id ? ` (${id})` : ""}.`);
    events.push({
      content,
      metadata: {
        event_key: `landslide:${slug(block.district)}`, event_type: "landslide_warning", issued_at: issuedAt, valid_until: validUntil,
        district: block.district, severity: severityFrom(names[level]), source_url: sourceUrl, doc_title: `NBRO landslide early warning ${id ?? ""}`.trim(),
      },
    });
  }
  return events;
}

/** DMC daily situation report: one event per affected district from its "District Total" row. */
export function parseSituationReport(text: string, sourceUrl: string, fallbackIssued: string): EventChunk[] {
  const dated = text.match(/Date\s+(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})\s+at\s+(\d{2})(\d{2})\s*hrs/i);
  const issuedAt = dated && MONTHS[dated[2].slice(0, 3).toLowerCase()]
    ? slTime(Number(dated[3]), MONTHS[dated[2].slice(0, 3).toLowerCase()], Number(dated[1]), Number(dated[4]), Number(dated[5]))
    : fallbackIssued;
  const lines = text.split("\n");
  const events: EventChunk[] = [];
  let block: string[] = [];
  for (const line of lines) {
    if (!/District Total/i.test(line)) {
      block.push(line);
      continue;
    }
    const numbers = (line.split(/District Total/i)[1] ?? "").match(/\d[\d,]*/g)?.map((value) => Number(value.replace(/,/g, ""))) ?? [];
    const blockText = block.join("\n");
    block = [];
    const district = blockText.split("\n").map((row) => row.trim().split(/\s{2,}/).pop() ?? "")
      .map((word) => districtName(word.replace(/[^A-Za-z -]/g, ""))).find(Boolean);
    if (!district || numbers.length < 2) continue;
    const disaster = [...new Set((blockText.match(/Heavy Rain|High Wind|Strong Wind|Flood|Landslide|Lightning|Drought|Cyclone|Tornado|Earth Slip|Rock Fall|Cutting Failure|Sea Erosion|Tsunami/gi) ?? []).map((word) => word.replace(/\b\w/g, (c) => c.toUpperCase())))].join(" / ");
    const since = blockText.match(/(\d{4})\.(\d{2})\.(\d{2})/);
    const divisions = blockText.match(/(\d{1,2})\s+DS Divisions?/i)?.[1];
    const [families, people, deaths = 0, injured = 0, missing = 0] = numbers;
    const day = issuedAt.slice(0, 10);
    const content = clip(`DMC situation report ${day}: ${district} district affected by ${disaster || "disaster"}${since ? ` since ${since[1]}-${since[2]}-${since[3]}` : ""}${divisions ? ` in ${divisions} DS divisions` : ""}. ${families} families (${people} people) affected; deaths ${deaths}, injured ${injured}, missing ${missing}.`);
    events.push({
      content,
      metadata: {
        event_key: `situation:${slug(district)}`, event_type: "disaster_situation", issued_at: issuedAt, valid_until: addHours(issuedAt, 36),
        district, severity: null, source_url: sourceUrl, doc_title: `DMC situation report ${day}`,
      },
    });
  }
  return events;
}

/** Irrigation Department gauging stations: one event per station so each bulletin replaces the last reading. */
export function parseWaterLevelReport(text: string, sourceUrl: string, fallbackIssued: string): EventChunk[] {
  const date = text.match(/DATE\s*:\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})/i);
  const time = text.match(/TIME\s*:\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  let issuedAt = fallbackIssued;
  if (date && MONTHS[date[2].toLowerCase()]) {
    const hour = time ? (Number(time[1]) % 12) + (/pm/i.test(time[3]) ? 12 : 0) : 0;
    issuedAt = slTime(Number(date[3]), MONTHS[date[2].toLowerCase()], Number(date[1]), hour, time ? Number(time[2]) : 0);
  }
  const row = /^\s*(?:\S.*?\s{2,})?([A-Z][A-Za-z ]+?(?:Ganga|Oya|Aru|Ela|River|Tank|Wewa)?)\s{2,}([A-Z][A-Za-z() .'-]+?)\s{2,}(ft|m)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+|-)\s+([\d.]+|-)\s+(Normal|Alert|Minor Flood|Major Flood|Critical|[A-Z][a-z]+(?: [A-Za-z]+)?)\b(?:\s+(Rising|Falling|Steady))?(?:\s+([\d.]+|-))?/;
  const events: EventChunk[] = [];
  const stamp = `${time ? `${time[1]}:${time[2]} ${time[3].toUpperCase()} ` : ""}${date ? `${date[1]}-${date[2]}-${date[3]}` : issuedAt.slice(0, 10)}`;
  for (const line of text.split("\n")) {
    const match = line.match(row);
    if (!match) continue;
    const [, river, station, unit, alert, minor, major, , level, remark, trend, rain] = match;
    if (level === "-") continue;
    const content = clip(`Water level ${stamp}: ${river.trim()} at ${station.trim()} gauging station ${level} ${unit} – ${remark}${trend ? `, ${trend.toLowerCase()}` : ""} (alert ${alert}, minor flood ${minor}, major flood ${major} ${unit})${rain && rain !== "-" ? `; 24 h rainfall ${rain} mm` : ""}. Irrigation Department via DMC.`);
    events.push({
      content,
      metadata: {
        event_key: `water:${slug(station)}`, event_type: remark === "Normal" ? "water_level" : "flood_warning", issued_at: issuedAt,
        valid_until: addHours(issuedAt, 24), severity: severityFrom(remark), source_url: sourceUrl, doc_title: `Water level and rainfall ${stamp}`,
      },
    });
  }
  return events;
}

/** Met Department forecasts and advisories: English paragraphs split into ≤300-character events. */
export function parseWeatherBulletin(text: string, sourceUrl: string, title: string, fallbackIssued: string): EventChunk[] {
  const lines = text.split("\n");
  const issuedMatch = text.match(/Issued at\s+(\d{1,2})[.:](\d{2})\s*([ap])\.?m\.?\s+on\s+(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/i);
  let issuedAt = fallbackIssued;
  if (issuedMatch && MONTHS[issuedMatch[5].slice(0, 3).toLowerCase()]) {
    const hour = (Number(issuedMatch[1]) % 12) + (issuedMatch[3].toLowerCase() === "p" ? 12 : 0);
    issuedAt = slTime(Number(issuedMatch[6]), MONTHS[issuedMatch[5].slice(0, 3).toLowerCase()], Number(issuedMatch[4]), hour, Number(issuedMatch[2]));
  }
  const until = text.match(/Valid Until[\s\S]{0,120}?(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/i);
  const validUntil = until && MONTHS[until[8].slice(0, 3).toLowerCase()]
    ? slTime(Number(until[9]), MONTHS[until[8].slice(0, 3).toLowerCase()], Number(until[7]), 23, 59)
    : addHours(issuedAt, 24);
  const advisory = !/weather report/i.test(title) && (/advisory|warning|bulletin/i.test(title) || /^\s*Advisory for|Bulletin No/im.test(text));
  const bulletin = text.match(/\b([A-Z]{2,4}\/\d{2}\/\d{2}\/\d{2}\/\d{2}(?:-EN)?)\b/)?.[1];
  const skip = /^(?:GENERAL WEATHER FORECAST|Issued by|Rainfall amount|Heavy rain:|www\.|https?:|Duty Meteorologist|Department of Meteorology|Natural Hazards|PLEASE BE PREPARED|Issued at|Next bulletin|hours|NIL|Based on today|Advisory for|the [A-Z][a-z-]+ Bay|\d{1,2}[:.]\d{2}\s*[ap]\.?m|\d{1,2} [A-Z][a-z]+ \d{4}\s)/i;
  const sections: Array<{ heading: string; text: string }> = [];
  let current = { heading: advisory ? title : "Weather forecast", text: "" };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || !ENGLISH_LINE(line) || skip.test(line)) continue;
    if (/^WEATHER FORECAST FOR/i.test(line) || /^For [A-Z][A-Za-z -]+:$/.test(line)) {
      if (current.text.trim()) sections.push(current);
      current = { heading: line.replace(/:$/, "").replace(/\s+/g, " "), text: "" };
      continue;
    }
    current.text += ` ${line}`;
  }
  if (current.text.trim()) sections.push(current);
  const seen = new Set<string>();
  const events: EventChunk[] = [];
  const kind = advisory ? `advisory:${slug(title)}` : "weather";
  sections.forEach((section) => {
    const sea = /sea areas|fishing|naval|boats/i.test(section.heading);
    const prefix = advisory
      ? `Met Department advisory${bulletin ? ` ${bulletin}` : ""} – ${title.slice(0, 60)}${sea ? " (sea areas)" : ""}: `
      : `Met Department forecast (${issuedAt.slice(0, 10)}${sea ? ", sea areas" : ""}): `;
    for (const part of sentenceParts(prefix, section.text)) {
      const body = part.slice(prefix.length);
      if (seen.has(body)) continue;
      seen.add(body);
      events.push({
        content: part,
        metadata: {
          event_key: `${kind}:${sea ? "sea" : "land"}:${events.length + 1}`, event_type: advisory ? "weather_advisory" : "weather_forecast",
          issued_at: issuedAt, valid_until: validUntil, severity: severityFrom(`${title} ${section.heading} ${body}`),
          district: districtIn(`${section.heading} ${body}`), source_url: sourceUrl, doc_title: title,
        },
      });
    }
  });
  return events.slice(0, 8);
}

export interface DmcListingRow { title: string; date: string; time: string; url: string }

/** Rows of a DMC report listing: title, date, time and the PDF link. */
export function parseDmcListing(html: string, base: string): DmcListingRow[] {
  const rows: DmcListingRow[] = [];
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const href = tr.match(/href="([^"]+\.pdf)"/i)?.[1];
    const cells = (tr.match(/<td[\s\S]*?<\/td>/gi) ?? []).map((cell) => cell.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim());
    const date = cells.find((cell) => /^\d{4}-\d{2}-\d{2}$/.test(cell));
    if (!href || !date) continue;
    const url = new URL(href.replace(/ /g, "%20"), base).toString();
    rows.push({ title: cells[0] || "DMC report", date, time: cells.find((cell) => /^\d{1,2}:\d{2}$/.test(cell)) ?? "00:00", url });
  }
  return rows;
}
