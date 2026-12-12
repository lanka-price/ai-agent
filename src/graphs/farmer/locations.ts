/**
 * Administrative places only. A match locates a name. It does not name a crop,
 * a season, or an agro-ecological recommendation.
 *
 * District and province names follow the official list of Sri Lanka's 25 districts.
 * Coordinates are the main-town centroid, rounded to two decimals.
 * Source: Survey Department of Sri Lanka administrative districts. Town positions
 * are rounded from the public topographic series. Not a farm boundary.
 */

export interface PlaceRecord {
  name: string;
  district: string;
  province: string;
  latitude: number;
  longitude: number;
  aliases: string[];
  source: string;
}

const SOURCE = "Survey Department of Sri Lanka administrative districts. Town centroid rounded to two decimals. Not a crop recommendation.";

export const GAZETTEER: PlaceRecord[] = [
  { name: "Colombo", district: "Colombo", province: "Western", latitude: 6.93, longitude: 79.85, aliases: ["කොළඹ", "கொழும்பு"], source: SOURCE },
  { name: "Pettah", district: "Colombo", province: "Western", latitude: 6.94, longitude: 79.85, aliases: ["පිටකොටුව"], source: SOURCE },
  { name: "Gampaha", district: "Gampaha", province: "Western", latitude: 7.09, longitude: 79.99, aliases: ["ගම්පහ", "கம்பஹா"], source: SOURCE },
  { name: "Kalutara", district: "Kalutara", province: "Western", latitude: 6.59, longitude: 79.96, aliases: ["කළුතර", "களுத்துறை"], source: SOURCE },
  { name: "Kandy", district: "Kandy", province: "Central", latitude: 7.29, longitude: 80.63, aliases: ["මහනුවර", "கண்டி"], source: SOURCE },
  { name: "Matale", district: "Matale", province: "Central", latitude: 7.47, longitude: 80.62, aliases: ["මාතලේ", "மாத்தளை"], source: SOURCE },
  { name: "Dambulla", district: "Matale", province: "Central", latitude: 7.87, longitude: 80.65, aliases: ["දඹුල්ල", "தம்புள்ளை"], source: SOURCE },
  { name: "Nuwara Eliya", district: "Nuwara Eliya", province: "Central", latitude: 6.95, longitude: 80.79, aliases: ["නුවරඑළිය", "நுவரெலியா"], source: SOURCE },
  { name: "Galle", district: "Galle", province: "Southern", latitude: 6.03, longitude: 80.22, aliases: ["ගාල්ල", "காலி"], source: SOURCE },
  { name: "Matara", district: "Matara", province: "Southern", latitude: 5.95, longitude: 80.55, aliases: ["මාතර", "மாத்தறை"], source: SOURCE },
  { name: "Hambantota", district: "Hambantota", province: "Southern", latitude: 6.12, longitude: 81.12, aliases: ["හම්බන්තොට", "அம்பாந்தோட்டை"], source: SOURCE },
  { name: "Jaffna", district: "Jaffna", province: "Northern", latitude: 9.66, longitude: 80.03, aliases: ["යාපනය", "யாழ்ப்பாணம்"], source: SOURCE },
  { name: "Kilinochchi", district: "Kilinochchi", province: "Northern", latitude: 9.38, longitude: 80.40, aliases: ["කිලිනොච්චිය", "கிளிநொச்சி"], source: SOURCE },
  { name: "Mannar", district: "Mannar", province: "Northern", latitude: 8.98, longitude: 79.90, aliases: ["මන්නාරම", "மன்னார்"], source: SOURCE },
  { name: "Vavuniya", district: "Vavuniya", province: "Northern", latitude: 8.75, longitude: 80.50, aliases: ["වවුනියාව", "வவுனியா"], source: SOURCE },
  { name: "Mullaitivu", district: "Mullaitivu", province: "Northern", latitude: 9.27, longitude: 80.81, aliases: ["මුලතිව්", "முல்லைத்தீவு"], source: SOURCE },
  { name: "Batticaloa", district: "Batticaloa", province: "Eastern", latitude: 7.72, longitude: 81.70, aliases: ["මඩකලපුව", "மட்டக்களப்பு"], source: SOURCE },
  { name: "Ampara", district: "Ampara", province: "Eastern", latitude: 7.29, longitude: 81.67, aliases: ["අම්පාර", "அம்பாறை"], source: SOURCE },
  { name: "Trincomalee", district: "Trincomalee", province: "Eastern", latitude: 8.59, longitude: 81.22, aliases: ["ත්‍රිකුණාමලය", "திருகோணமலை"], source: SOURCE },
  { name: "Kurunegala", district: "Kurunegala", province: "North Western", latitude: 7.49, longitude: 80.36, aliases: ["කුරුණෑගල", "குருநாகல்"], source: SOURCE },
  { name: "Puttalam", district: "Puttalam", province: "North Western", latitude: 8.04, longitude: 79.84, aliases: ["පුත්තලම", "புத்தளம்"], source: SOURCE },
  { name: "Anuradhapura", district: "Anuradhapura", province: "North Central", latitude: 8.31, longitude: 80.40, aliases: ["අනුරාධපුර", "அனுராதபுரம்"], source: SOURCE },
  { name: "Polonnaruwa", district: "Polonnaruwa", province: "North Central", latitude: 7.94, longitude: 81.00, aliases: ["පොළොන්නරුව", "பொலன்னறுவை"], source: SOURCE },
  { name: "Badulla", district: "Badulla", province: "Uva", latitude: 6.99, longitude: 81.06, aliases: ["බදුල්ල", "பதுளை"], source: SOURCE },
  { name: "Bandarawela", district: "Badulla", province: "Uva", latitude: 6.83, longitude: 81.00, aliases: ["බණ්ඩාරවෙල"], source: SOURCE },
  { name: "Welimada", district: "Badulla", province: "Uva", latitude: 6.90, longitude: 80.91, aliases: ["වැලිමඩ"], source: SOURCE },
  { name: "Haputale", district: "Badulla", province: "Uva", latitude: 6.77, longitude: 80.96, aliases: ["හපුතලේ"], source: SOURCE },
  { name: "Monaragala", district: "Monaragala", province: "Uva", latitude: 6.87, longitude: 81.35, aliases: ["මොණරාගල", "மொணராகலை"], source: SOURCE },
  { name: "Ratnapura", district: "Ratnapura", province: "Sabaragamuwa", latitude: 6.68, longitude: 80.40, aliases: ["රත්නපුර", "இரத்தினபுரி"], source: SOURCE },
  { name: "Kegalle", district: "Kegalle", province: "Sabaragamuwa", latitude: 7.25, longitude: 80.35, aliases: ["කෑගල්ල", "கேகாலை"], source: SOURCE },
];

function labels(place: PlaceRecord): string[] {
  return [place.name, ...place.aliases].map((value) => value.toLocaleLowerCase("en"));
}

function editDistance(left: string, right: string): number {
  if (Math.abs(left.length - right.length) > 1) return 2;
  const rows = Array.from({ length: left.length + 1 }, (_, index) => index);
  for (let col = 1; col <= right.length; col += 1) {
    let previous = rows[0];
    rows[0] = col;
    for (let row = 1; row <= left.length; row += 1) {
      const current = rows[row];
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      rows[row] = Math.min(rows[row] + 1, rows[row - 1] + 1, previous + cost);
      previous = current;
    }
  }
  return rows[left.length];
}

/** Exact name or alias match. A single one-letter slip still matches a town. It does not infer a growing zone. */
export function resolvePlace(query: string): PlaceRecord | undefined {
  const tokens = query
    .toLocaleLowerCase("en")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 3);
  if (!tokens.length) return undefined;
  const ranked = GAZETTEER
    .map((place) => {
      const names = labels(place);
      const hit = names.find((name) => tokens.includes(name));
      return hit ? { place, length: hit.length } : undefined;
    })
    .filter((item): item is { place: PlaceRecord; length: number } => Boolean(item))
    .sort((a, b) => b.length - a.length);
  if (ranked[0]) return ranked[0].place;
  const close = GAZETTEER.filter((place) => tokens.some((token) => token.length >= 6 && labels(place).some((name) => editDistance(token, name) === 1)));
  const districts = new Set(close.map((place) => place.name));
  return districts.size === 1 ? close[0] : undefined;
}
