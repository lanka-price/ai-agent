import { getSupabasePublicClient } from "../../infrastructure/database/supabase/client.js";
import { commodityRepository, marketRepository } from "../../infrastructure/database/repositories.js";
import { recallFocus } from "./conversation.js";
import { shiftDay } from "./price-movement.js";
import { formatRupees } from "./price-format.js";
import { isShortMessage } from "./research-case.js";
import type { FarmerInput, ToolEnvelope } from "./types.js";

type Language = "en" | "si" | "ta";

/** One fact the model used. `effect` is how many percent it moved the forecast. Written by backend/ml/forecasting/explain.py. */
interface Reason { code: string; effect: number; value?: number; days?: number; place?: string }
interface Explanation {
  today: number; change: number; advice: "sell" | "wait" | "none"; rose: number; fell: number; cases: number; error: number | null; reasons: Reason[];
}
export interface ForecastRow {
  forecast_id: string; market_id: number; forecast_date: string; target_date: string;
  predicted_price_avg: number; predicted_low_avg: number; predicted_high_avg: number; explanation: Explanation | null;
}
export interface PriceForecast {
  commodity: string; market: string; forecastDate: string; targetDate: string; unit: string;
  price: number; low: number; high: number; explanation: Explanation;
  others: Array<{ market: string; today: number; price: number }>;
}

const MAX_AGE_DAYS = 8;

const DIRECT = /\b(?:forecasts?|predict(?:ed|ion|ions)?)\b|අනාවැකි|ඇස්තමේන්තු|கணிப்பு|முன்னறிவிப்பு/iu;
const SELL_TIMING = /\bshould i (?:sell|wait|hold|keep)\b|\bsell\b.{0,30}\b(?:now|today|tomorrow|wait|later|week)\b|\b(?:when|best time)\b.{0,20}\bsell\b|\bwikun\w*da\b|\bwikun\w*\b.{0,30}\b(?:da|heta|ada|inna)\b|විකුණන්නද|විකුණමුද|(?:අද|දැන්|හෙට|කවදා|කවදාද).{0,30}විකුණ|விற்கலாமா|விற்கவா|விற்க வேண்டுமா|(?:இப்போது|இன்று|நாளை|எப்போது).{0,30}விற்/iu;
const FUTURE = /\b(?:tomorrow|next (?:few days|week|month)|coming (?:days?|week)|will|going to|heta|ilanga|labana)\b|හෙට|ඊළඟ|ලබන|ඉදිරි|වෙයිද|වේවිද|நாளை|அடுத்த|வரும்|உயருமா|குறையுமா|ஏறுமா/iu;
const PRICE = /\b(?:prices?|mila|expensive|cheaper)\b|මිල|විකුණ|விலை/iu;
const MOVE = /\b(?:go(?:es)? (?:up|down)|rise|increase|drop|fall|wadi|wedi|adu)\b|වැඩි|අඩු|உயரு|குறையு|ஏறு/iu;
const OTHER_TOPIC = /\b(?:weather|rain(?:fall)?|storm|flood|disease|pest|spray|plant|grow)\b|කාලගුණ|වැස්ස|රෝග|වගා|வானிலை|மழை|நோய்|பயிரிட/iu;

/**
 * Names a farmer uses, matched from the start of a word so "අලෙවි" (sale) is not read as "අල" (potato). A crop without a
 * forecast is listed too: naming leeks must never be answered with the crop that happens to be open on the screen.
 */
const CROPS: Array<[string, RegExp]> = ([
  ["Long Beans", "long beans?|මෑ කරල්|பயத்தங்காய்"], ["Beans", "beans?|bonchi|බෝංචි|போஞ்சி|பீன்ஸ்"], ["Beetroot", "beet ?root|බීට්|பீட்ரூட்"],
  ["Bitter Gourd", "bitter ?gourd|karawila|කරවිල|பாகற்"], ["Brinjal", "brinjals?|egg ?plants?|wambatu|වම්බටු|கத்தரி"],
  ["Cabbage", "cabbages?|gowa|ගෝවා|முட்டைகோ|கோவா"], ["Capsicum", "capsicum|malu miris|මාළු මිරිස්|සිම් මිරිස්|குடைமிளகாய்|கறிமிளகாய்"],
  ["Carrot", "carrots?|කැරට්|கேரட்|கரட்"], ["Cucumber", "cucumbers?|pipinna|පිපිඤ්ඤා|வெள்ளரி"],
  ["Dried Chilli", "dried chill?i(?:es)?|වියළි මිරිස්|காய்ந்த மிளகாய்|செத்தல்"], ["Green Chilli", "(?:green )?chill?i(?:es)?|amu miris|miris|(?:අමු )?මිරිස්|(?:பச்சை )?மிளகாய்"],
  ["Knolkhol", "knol ?khol|නෝකෝල්|நோக்கோல்"], ["Ladies Fingers", "okra|lad(?:y|ies|y's) ?fingers?|bandakka|බණ්ඩක්කා|வெண்டி|வெண்டை"], ["Leeks", "leeks?|ලීක්ස්|லீக்ஸ்"],
  ["Lime", "limes?|dehi|දෙහි|எலுமிச்சை|தேசிக்காய்"], ["Manioc", "manioc|cassava|මඤ්ඤොක්කා|மரவள்ளி"], ["Sweet Potatoes", "sweet potato(?:es)?|බතල|வற்றாளை"],
  ["Potato (Local)", "potato(?:es)?|අර්තාපල්|අල(?![\\p{L}\\p{M}])|உருளைக்கிழங்கு"], ["Pumpkin", "pumpkins?|wattakka|වට්ටක්කා|පුහුල්|பூசணி"], ["Radish", "radish|rabu|රාබු|முள்ளங்கி"],
  ["Snake Gourd", "snake ?gourd|pathola|පතෝල|புடலங்"], ["Tomato", "tomato(?:es)?|thakkali|තක්කාලි|தக்காளி"],
  ["Local Red Onion", "(?:local )?red onions?|shallots?|rathu lunu|රතු [ලළ][ූු][නණ]ු|சின்ன வெங்காயம்"], ["Big Onion", "(?:big )?onions?|loku lunu|(?:ලොකු )?[ලළ]ූ[නණ]ු|(?:பெரிய )?வெங்காயம்"],
  ["Banana (Embul)", "bananas?|kesel|embul|කෙසෙල්|ඇඹුල්|வாழை"], ["Papaw", "papaws?|papayas?|gaslabu|ගස්ලබු|පැපොල්|பப்பாளி"], ["Pineapple", "pineapples?|annasi|අන්නාසි|அன்னாசி"],
  ["Mango", "mango(?:es)?|අඹ(?![\\p{L}\\p{M}])|மாம்பழ|மாங்காய்"], ["Avocado", "avocados?|අලිගැට|அவகாடோ"], ["Samba Rice", "samba|සම්බා|சம்பா"], ["Nadu Rice", "nadu|නාඩු|நாட்டரிசி"],
  ["Kekulu Red Rice", "red kekulu|kekulu red|රතු කැකුළු"], ["Kekulu White Rice", "(?:white )?kekulu|(?:සුදු )?කැකුළු"], ["Coconut", "coconuts?|පොල්|தேங்காய்"],
] as Array<[string, string]>).map(([name, words]) => [name, new RegExp(`(?<![\\p{L}\\p{M}])(?:${words})`, "iu")]);
const MARKETS: Array<[string, RegExp]> = ([
  ["Dambulla", "dambulla|දඹුල්ල|தம்புள்ளை"], ["Pettah", "pettah|colombo|පිටකොටුව|කොළඹ|புறக்கோட்டை|கொழும்பு"], ["Peliyagoda", "peliyagoda|පෑලියගොඩ|පේලියගොඩ|பேலியகொட"],
  ["Negombo", "negombo|මීගමුව|நீர்கொழும்பு"], ["Marandagahamula", "marandagahamula|මරඳගහමුල|மரந்தகஹமுல"], ["Narahenpita", "narahenpita|නාරාහේන්පිට|நாரஹேன்பிட்ட"],
  ["Kandy", "kandy|මහනුවර|நுவர(?!ெ)|கண்டி"], ["Meegoda", "meegoda|මීගොඩ|மீகொட"], ["Keppetipola", "keppetipola|කැප්පෙටිපොල|கெப்பட்டிபொல"], ["Thambuththegama", "thambutt?h?egama|තඹුත්තේගම|தம்புத்தேகம"],
  ["Nuwaraeliya", "nuwara ?eliya|නුවර ?එළිය|நுவரெலியா"], ["Bandarawela", "bandarawela|බණ්ඩාරවෙල|பண்டாரவளை"], ["Jaffna", "jaffna|යාපන|யாழ்ப்பாண"], ["Embilipitiya", "embilipitiya|ඇඹිලිපිටි|எம்பிலிப்பிட்டி"],
] as Array<[string, string]>).map(([name, words]) => [name, new RegExp(`(?<![\\p{L}\\p{M}])(?:${words})`, "iu")]);

const named = (list: Array<[string, RegExp]>, message: string) => list.find(([, words]) => words.test(message))?.[0];

/** "What will the price be?", "should I sell now or wait?", or a crop or market name that continues such a question. */
export function isForecastQuestion(input: Pick<FarmerInput, "message" | "sessionId">): boolean {
  const { message } = input;
  if (OTHER_TOPIC.test(message)) return false;
  if (SELL_TIMING.test(message) || (PRICE.test(message) && FUTURE.test(message))) return true;
  const subject = Boolean(named(CROPS, message) || named(MARKETS, message));
  if (subject && FUTURE.test(message) && MOVE.test(message)) return true;
  if (DIRECT.test(message)) return PRICE.test(message) || subject;
  return subject && recallFocus(input.sessionId).task === "price_forecast" && isShortMessage(message) && !PRICE.test(message) &&
    !/\b(?:why|how|last|compare)\b|ඇයි|ஏன்/iu.test(message);
}

/** The farmer's words first, then the previous forecast question, then the open price card. */
export function forecastTarget(input: FarmerInput): { commodity?: string; market?: string } {
  const remembered = recallFocus(input.sessionId);
  const before = remembered.task === "price_forecast" ? remembered : {};
  return {
    commodity: named(CROPS, input.message) ?? before.commodity ?? input.screen?.commodityName ?? remembered.commodity,
    market: named(MARKETS, input.message) ?? before.market ?? input.screen?.marketName ?? remembered.market,
  };
}

async function activeRows(commodityId: number, today: string): Promise<ForecastRow[]> {
  const { data, error } = await getSupabasePublicClient().from("forecast_predictions")
    .select("forecast_id,market_id,forecast_date,target_date,predicted_price_avg,predicted_low_avg,predicted_high_avg,explanation")
    .eq("commodity_id", commodityId).eq("status", "ACTIVE").gte("target_date", today).gte("forecast_date", shiftDay(today, -MAX_AGE_DAYS)).order("forecast_date").limit(200);
  if (error) throw new Error(`Forecast lookup failed: ${error.message}`);
  return (data ?? []) as ForecastRow[];
}

export interface ForecastDeps {
  rows: typeof activeRows;
  commodity: (name: string) => Promise<{ id: number; name: string }>;
  market: (name: string) => Promise<{ id: number; name: string }>;
  now?: Date;
}
const production: ForecastDeps = {
  rows: activeRows,
  commodity: (name) => commodityRepository.resolve(name),
  market: (name) => marketRepository.resolve(name),
};

export async function readPriceForecast(args: { commodity: string; market?: string }, deps: ForecastDeps = production): Promise<ToolEnvelope> {
  const meta = { tool: "get_price_forecast", latencyMs: 0 };
  const commodity = await deps.commodity(args.commodity);
  const wanted = await deps.market(args.market ?? "Dambulla");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo", year: "numeric", month: "2-digit", day: "2-digit" }).format(deps.now ?? new Date());
  // Each market has one row: the average, lowest and highest price expected over the next five market days.
  const byMarket = new Map((await deps.rows(commodity.id, today)).filter((item) => item.explanation).map((item) => [item.market_id, item]));
  // A farmer who named no market still gets an answer from a market that has one. A named market is never swapped.
  const row = byMarket.get(wanted.id) ?? (args.market ? undefined : [...byMarket.values()][0]);
  if (!row?.explanation) {
    return { status: "NO_DATA", data: { commodity: commodity.name, market: args.market ? wanted.name : undefined }, warnings: ["No current forecast for this crop and market."], meta };
  }
  const names = new Map(await Promise.all([...byMarket.keys()].map(async (id) =>
    [id, id === wanted.id ? wanted.name : (await deps.market(String(id))).name] as const)));
  const data: PriceForecast = {
    commodity: commodity.name, market: names.get(row.market_id)!, forecastDate: row.forecast_date, targetDate: row.target_date, unit: "Rs/kg",
    price: row.predicted_price_avg, low: row.predicted_low_avg, high: row.predicted_high_avg, explanation: row.explanation,
    others: [...byMarket.values()].filter((item) => item !== row && item.explanation && item.target_date === row.target_date)
      .map((item) => ({ market: names.get(item.market_id)!, today: item.explanation!.today, price: item.predicted_price_avg }))
      .sort((a, b) => b.price - a.price).slice(0, 3),
  };
  return { status: "OK", data, evidenceRefs: [`forecast:${row.forecast_id}`], meta };
}

const PLACES: Record<string, Record<Language, string>> = {
  nuwara_eliya: { en: "Nuwara Eliya", si: "නුවරඑළිය", ta: "நுவரெலியா" },
  dambulla: { en: "Dambulla", si: "දඹුල්ල", ta: "தம்புள்ளை" },
  anuradhapura: { en: "Anuradhapura", si: "අනුරාධපුරය", ta: "அனுராதபுரம்" },
  colombo: { en: "Colombo", si: "කොළඹ", ta: "கொழும்பு" },
  welimada: { en: "Welimada", si: "වැලිමඩ", ta: "வெலிமடை" },
  jaffna: { en: "Jaffna", si: "යාපනය", ta: "யாழ்ப்பாணம்" },
  puttalam: { en: "Puttalam", si: "පුත්තලම", ta: "புத்தளம்" },
  hambantota: { en: "Hambantota", si: "හම්බන්තොට", ta: "அம்பாந்தோட்டை" },
};

/** The same sentences are in the app: frontend/mobile/src/forecast/story.ts. Change both. */
export function reasonSentence(reason: Reason, language: Language): string {
  const value = reason.value ?? 0;
  const v = `${Math.abs(Math.round(value))}%`;
  const up = value > 0;
  const place = PLACES[reason.place ?? ""]?.[language] ?? "";
  const amount = Math.abs(Math.round(value));
  const pick = (en: string, si: string, ta: string) => ({ en, si, ta })[language];
  switch (reason.code) {
    case "settle": return up
      ? pick(`Today's price is ${v} above its two-week average. After a jump like this, prices often come back down.`, `අද මිල සති දෙකේ සාමාන්‍යයට වඩා ${v}ක් වැඩියි. මෙහෙම නැග්ගම මිල බොහෝ විට ආපහු බහිනවා.`, `இன்றைய விலை இரண்டு வார சராசரியை விட ${v} அதிகம். இப்படி உயர்ந்த பிறகு விலை பெரும்பாலும் மீண்டும் குறையும்.`)
      : pick(`Today's price is ${v} below its two-week average. After a drop like this, prices often recover.`, `අද මිල සති දෙකේ සාමාන්‍යයට වඩා ${v}ක් අඩුයි. මෙහෙම බැස්සම මිල බොහෝ විට ආපහු නගිනවා.`, `இன்றைய விலை இரண்டு வார சராசரியை விட ${v} குறைவு. இப்படி குறைந்த பிறகு விலை பெரும்பாலும் மீண்டும் உயரும்.`);
    case "trend": return up
      ? pick(`The price is ${v} above its two-week average, and the rise may go on.`, `මිල සති දෙකේ සාමාන්‍යයට වඩා ${v}ක් වැඩියි. ඒ නැගීම තව ටිකක් යන්න පුළුවන්.`, `விலை இரண்டு வார சராசரியை விட ${v} அதிகம்; இந்த உயர்வு தொடரலாம்.`)
      : pick(`The price is ${v} below its two-week average, and the fall may go on.`, `මිල සති දෙකේ සාමාන්‍යයට වඩා ${v}ක් අඩුයි. ඒ බැසීම තව ටිකක් යන්න පුළුවන්.`, `விலை இரண்டு வார சராசரியை விட ${v} குறைவு; இந்த வீழ்ச்சி தொடரலாம்.`);
    case "steady": return pick("The price is close to its two-week average.", "මිල සති දෙකේ සාමාන්‍යයට ආසන්නයි.", "விலை இரண்டு வார சராசரிக்கு அருகில் உள்ளது.");
    case "other_markets": return up
      ? pick(`Compared with other markets, the price here is ${v} higher than usual.`, `අනිත් වෙළඳපොළවල් එක්ක බලද්දී මෙහි මිල වෙනදාට වඩා ${v}ක් වැඩියි.`, `மற்ற சந்தைகளுடன் ஒப்பிடும்போது இங்கு விலை வழக்கத்தை விட ${v} அதிகம்.`)
      : pick(`Compared with other markets, the price here is ${v} lower than usual.`, `අනිත් වෙළඳපොළවල් එක්ක බලද්දී මෙහි මිල වෙනදාට වඩා ${v}ක් අඩුයි.`, `மற்ற சந்தைகளுடன் ஒப்பிடும்போது இங்கு விலை வழக்கத்தை விட ${v} குறைவு.`);
    case "shop": return up
      ? pick(`Next to the wholesale price, the shop price is ${v} higher than usual.`, `තොග මිල එක්ක බලද්දී කඩේ මිල වෙනදාට වඩා ${v}ක් වැඩියි.`, `மொத்த விலையுடன் ஒப்பிடும்போது கடை விலை வழக்கத்தை விட ${v} அதிகம்.`)
      : pick(`Next to the wholesale price, the shop price is ${v} lower than usual.`, `තොග මිල එක්ක බලද්දී කඩේ මිල වෙනදාට වඩා ${v}ක් අඩුයි.`, `மொத்த விலையுடன் ஒப்பிடும்போது கடை விலை வழக்கத்தை விட ${v} குறைவு.`);
    case "market": return up
      ? pick(`Prices of all crops in this market rose about ${v} this week.`, `මේ සතියේ මේ වෙළඳපොළේ සියලු බෝගවල මිල ${v}ක් විතර නැග්ගා.`, `இந்த வாரம் இந்தச் சந்தையில் எல்லாப் பயிர்களின் விலையும் சுமார் ${v} உயர்ந்தது.`)
      : pick(`Prices of all crops in this market fell about ${v} this week.`, `මේ සතියේ මේ වෙළඳපොළේ සියලු බෝගවල මිල ${v}ක් විතර බැස්සා.`, `இந்த வாரம் இந்தச் சந்தையில் எல்லாப் பயிர்களின் விலையும் சுமார் ${v} குறைந்தது.`);
    case "season":
      if (Math.abs(value) < 1) return pick("The time of year.", "අවුරුද්දේ මේ කාලය.", "ஆண்டின் இந்தக் காலம்.");
      return up
        ? pick(`In past years the price usually rose about ${v} at this time.`, `ගිය අවුරුදුවල මේ කාලේ මිල සාමාන්‍යයෙන් ${v}ක් විතර නැග්ගා.`, `கடந்த ஆண்டுகளில் இந்தக் காலத்தில் விலை வழக்கமாக சுமார் ${v} உயர்ந்தது.`)
        : pick(`In past years the price usually fell about ${v} at this time.`, `ගිය අවුරුදුවල මේ කාලේ මිල සාමාන්‍යයෙන් ${v}ක් විතර බැස්සා.`, `கடந்த ஆண்டுகளில் இந்தக் காலத்தில் விலை வழக்கமாக சுமார் ${v} குறைந்தது.`);
    case "rain": return pick(`Rain in ${place} over the last ${reason.days} days was ${amount} mm.`, `පසුගිය දින ${reason.days} තුළ ${place} වැස්ස මි.මී. ${amount}යි.`, `கடந்த ${reason.days} நாட்களில் ${place} மழை ${amount} மி.மீ.`);
    case "growing_rain": {
      const [en, si, ta] = reason.days === 60 ? ["two to three months ago", "මාස දෙකකට තුනකට කලින්", "இரண்டு முதல் மூன்று மாதங்களுக்கு முன்"] : ["one to two months ago", "මාසෙකට දෙකකට කලින්", "ஒன்று முதல் இரண்டு மாதங்களுக்கு முன்"];
      return pick(`Rain in ${place} ${en} was ${amount} mm in 30 days.`, `${si} ${place} දින 30ක වැස්ස මි.මී. ${amount}යි.`, `${ta} ${place} 30 நாட்களில் ${amount} மி.மீ. மழை பெய்தது.`);
    }
    case "heat": return pick(`Heat and sunshine in ${place}: daytime heat was about ${amount}°C over the last 30 days.`, `${place} රස්නෙයි අව්වයි: පසුගිය දින 30 තුළ දවල් උෂ්ණත්වය සෙල්සියස් අංශක ${amount}ක් විතර.`, `${place} வெப்பமும் வெயிலும்: கடந்த 30 நாட்களில் பகல் வெப்பம் சுமார் ${amount}°C.`);
    case "rain_last_year": return up
      ? pick(`Rain in ${place} over the last 30 days was ${amount} mm more than a year ago.`, `පසුගිය දින 30 තුළ ${place} වැස්ස ගිය අවුරුද්දේ මේ කාලෙට වඩා මි.මී. ${amount}ක් වැඩියි.`, `கடந்த 30 நாட்களில் ${place} மழை கடந்த ஆண்டு இதே காலத்தை விட ${amount} மி.மீ. அதிகம்.`)
      : pick(`Rain in ${place} over the last 30 days was ${amount} mm less than a year ago.`, `පසුගිය දින 30 තුළ ${place} වැස්ස ගිය අවුරුද්දේ මේ කාලෙට වඩා මි.මී. ${amount}ක් අඩුයි.`, `கடந்த 30 நாட்களில் ${place} மழை கடந்த ஆண்டு இதே காலத்தை விட ${amount} மி.மீ. குறைவு.`);
    case "heat_last_year": return up
      ? pick(`${place} was ${Math.abs(value)}°C warmer over the last 30 days than a year ago.`, `පසුගිය දින 30 තුළ ${place} උෂ්ණත්වය ගිය අවුරුද්දේ මේ කාලෙට වඩා සෙල්සියස් අංශක ${Math.abs(value)}ක් වැඩියි.`, `கடந்த 30 நாட்களில் ${place} வெப்பம் கடந்த ஆண்டு இதே காலத்தை விட ${Math.abs(value)}°C அதிகம்.`)
      : pick(`${place} was ${Math.abs(value)}°C cooler over the last 30 days than a year ago.`, `පසුගිය දින 30 තුළ ${place} උෂ්ණත්වය ගිය අවුරුද්දේ මේ කාලෙට වඩා සෙල්සියස් අංශක ${Math.abs(value)}ක් අඩුයි.`, `கடந்த 30 நாட்களில் ${place} வெப்பம் கடந்த ஆண்டு இதே காலத்தை விட ${Math.abs(value)}°C குறைவு.`);
    case "last_year_price": return up
      ? pick(`A year ago the price was ${v} higher than today.`, `ගිය අවුරුද්දේ මේ දවස්වල මිල අදට වඩා ${v}ක් වැඩියි.`, `ஒரு வருடத்திற்கு முன் விலை இன்றையதை விட ${v} அதிகம்.`)
      : pick(`A year ago the price was ${v} lower than today.`, `ගිය අවුරුද්දේ මේ දවස්වල මිල අදට වඩා ${v}ක් අඩුයි.`, `ஒரு வருடத்திற்கு முன் விலை இன்றையதை விட ${v} குறைவு.`);
    case "holiday": return pick(`Holidays: the next Poya day is ${amount} ${amount === 1 ? "day" : "days"} away.`, `නිවාඩු දවස්: ඊළඟ පෝයට තව දවස් ${amount}යි.`, `விடுமுறைகள்: அடுத்த போயா தினத்துக்கு இன்னும் ${amount} நாள்.`);
    case "fuel": return up
      ? pick(`The world oil price in rupees rose ${v} this month.`, `ලෝක තෙල් මිල රුපියල්වලින් මේ මාසයේ ${v}ක් නැග්ගා.`, `உலக எண்ணெய் விலை ரூபாயில் இந்த மாதம் ${v} உயர்ந்தது.`)
      : pick(`The world oil price in rupees fell ${v} this month.`, `ලෝක තෙල් මිල රුපියල්වලින් මේ මාසයේ ${v}ක් බැස්සා.`, `உலக எண்ணெய் விலை ரூபாயில் இந்த மாதம் ${v} குறைந்தது.`);
    case "dollar": return up
      ? pick(`The dollar rose ${Math.abs(value)}% against the rupee this month.`, `මේ මාසයේ ඩොලරය රුපියලට එරෙහිව ${Math.abs(value)}%ක් නැග්ගා.`, `இந்த மாதம் ரூபாய்க்கு எதிராக டாலர் ${Math.abs(value)}% உயர்ந்தது.`)
      : pick(`The dollar fell ${Math.abs(value)}% against the rupee this month.`, `මේ මාසයේ ඩොලරය රුපියලට එරෙහිව ${Math.abs(value)}%ක් බැස්සා.`, `இந்த மாதம் ரூபாய்க்கு எதிராக டாலர் ${Math.abs(value)}% குறைந்தது.`);
    default: return pick("How this crop usually moves in this market.", "මේ බෝගයේ මිල මේ වෙළඳපොළේ සාමාන්‍යයෙන් වෙනස් වන විදිහ.", "இந்தச் சந்தையில் இந்தப் பயிரின் விலை வழக்கமாக மாறும் விதம்.");
  }
}

/** Every number is copied from the stored forecast. No model writes this answer. */
export function forecastAnswer(data: PriceForecast, language: Language): string {
  const { explanation: why } = data;
  const pick = (en: string, si: string, ta: string) => ({ en, si, ta })[language];
  const money = (amount: number) => formatRupees(Math.round(amount), data.unit);
  const size = Math.abs(Math.round(why.change));
  const [rose, fell] = [Math.round(why.rose * 10), Math.round(why.fell * 10)];
  const until = data.targetDate;
  const lead = why.advice === "sell"
    ? pick(`Selling sooner looks better. The average price for the next 5 market days is forecast about ${size}% below today's.`, `ඉක්මනට විකුණන එක හොඳයි වගේ. ඉදිරි වෙළඳපොළ දින 5 සාමාන්‍ය මිල අද මිලට වඩා ${size}%ක් විතර අඩු වෙයි කියලා ඇස්තමේන්තුව කියනවා.`, `விரைவில் விற்பது நல்லது போல் தெரிகிறது. அடுத்த 5 சந்தை நாட்களின் சராசரி விலை இன்றைய விலையை விட சுமார் ${size}% குறைவாக இருக்கும் என்று கணிப்பு சொல்கிறது.`)
    : why.advice === "wait"
      ? pick(`Waiting a few days may pay, if the produce will keep. The average price for the next 5 market days is forecast about ${size}% above today's.`, `අස්වැන්න නරක් වෙන්නේ නැත්නම් දවස් කිහිපයක් ඉන්න එක වාසි වෙන්න පුළුවන්. ඉදිරි වෙළඳපොළ දින 5 සාමාන්‍ය මිල අද මිලට වඩා ${size}%ක් විතර වැඩි වෙයි කියලා ඇස්තමේන්තුව කියනවා.`, `விளைச்சல் கெடாமல் இருக்கும் என்றால் சில நாட்கள் காத்திருப்பது பயன் தரலாம். அடுத்த 5 சந்தை நாட்களின் சராசரி விலை இன்றைய விலையை விட சுமார் ${size}% அதிகமாக இருக்கும் என்று கணிப்பு சொல்கிறது.`)
      : pick("There is no clear reason to rush or to wait. The forecast change is too small or too uncertain to act on.", "ඉක්මන් වෙන්නවත් බලාගෙන ඉන්නවත් පැහැදිලි හේතුවක් නැහැ. ඇස්තමේන්තු කළ වෙනස තීරණයක් ගන්න තරම් ලොකු හෝ විශ්වාස නැහැ.", "அவசரப்படவோ காத்திருக்கவோ தெளிவான காரணம் இல்லை. கணிக்கப்பட்ட மாற்றம் முடிவெடுக்கும் அளவுக்கு பெரிதாகவோ உறுதியாகவோ இல்லை.");
  const price = pick(
    `${data.commodity} at ${data.market} was ${money(why.today)} on ${data.forecastDate} (wholesale). For the next 5 market days, up to ${until}:\n- Highest: about ${money(data.high)}\n- Average: about ${money(data.price)}\n- Lowest: about ${money(data.low)}\nIn past tests, 8 in 10 daily prices were between the lowest and the highest. The price of one exact day cannot be known.`,
    `${data.market} ${data.commodity} තොග මිල ${data.forecastDate} දින ${money(why.today)}. ${until} දක්වා ඉදිරි වෙළඳපොළ දින 5 සඳහා:\n- වැඩිම: ${money(data.high)} විතර\n- සාමාන්‍යය: ${money(data.price)} විතර\n- අඩුම: ${money(data.low)} විතර\nපසුගිය පරීක්ෂණවල දිනක මිල 10න් 8ක්ම අඩුම සහ වැඩිම අතර තිබුණා. එක දවසක හරියටම මිල කලින් කියන්න බැහැ.`,
    `${data.market} ${data.commodity} மொத்த விலை ${data.forecastDate} அன்று ${money(why.today)}. ${until} வரை அடுத்த 5 சந்தை நாட்களுக்கு:\n- அதிகபட்சம்: சுமார் ${money(data.high)}\n- சராசரி: சுமார் ${money(data.price)}\n- குறைந்தபட்சம்: சுமார் ${money(data.low)}\nகடந்த சோதனைகளில் 10 நாள் விலைகளில் 8 இந்த குறைந்தபட்சத்துக்கும் அதிகபட்சத்துக்கும் இடையில் இருந்தன. ஒரு குறிப்பிட்ட நாளின் சரியான விலையை முன்கூட்டியே அறிய முடியாது.`);
  const reasons = why.reasons.map((reason) => {
    const effect = Math.abs(reason.effect);
    const push = reason.effect > 0
      ? pick(`pushes the forecast up ${effect}%`, `ඇස්තමේන්තුව ${effect}%ක් උඩට`, `கணிப்பை ${effect}% உயர்த்துகிறது`)
      : pick(`pushes the forecast down ${effect}%`, `ඇස්තමේන්තුව ${effect}%ක් පහළට`, `கணிப்பை ${effect}% குறைக்கிறது`);
    return `- ${reasonSentence(reason, language)} (${push})`;
  });
  const record = why.cases < 30 ? "" : pick(
    `After past forecasts of this size, the price rose ${rose} times in 10 and fell ${fell} times in 10.`,
    `මීට කලින් මේ තරමේ ඇස්තමේන්තු දුන්නම, 10 වතාවකින් ${rose}ක් මිල නැග්ගා, ${fell}ක් බැස්සා.`,
    `இதற்கு முன் இந்த அளவு கணிப்புகளுக்குப் பிறகு, 10 முறையில் ${rose} முறை விலை உயர்ந்தது, ${fell} முறை குறைந்தது.`);
  const others = data.others.map((item) => `${item.market} ${money(item.price)}`).join(" · ");
  return [
    lead, price,
    reasons.length ? `${pick("Why", "හේතු", "காரணங்கள்")}\n${reasons.join("\n")}` : "",
    record,
    others ? pick(`Forecast average for the same days at other markets: ${others}. Take off your transport cost before you compare.`, `ඒ දවස්වල අනිත් වෙළඳපොළවල සාමාන්‍ය ඇස්තමේන්තුව: ${others}. සසඳන්න කලින් ප්‍රවාහන වියදම අඩු කරන්න.`, `அதே நாட்களுக்கு மற்ற சந்தைகளின் சராசரி கணிப்பு: ${others}. ஒப்பிடும் முன் போக்குவரத்துச் செலவைக் கழிக்கவும்.`) : "",
    pick("These are the signals the forecast used, not proof of what causes the price. Check the market price before you decide.", "මේවා ඇස්තමේන්තුව පාවිච්චි කළ සලකුණු. මිල වෙනස් වෙන ඇත්තම හේතුව කියලා ඔප්පු වෙලා නැහැ. තීරණයක් ගන්න කලින් වෙළඳපොළේ මිල බලන්න.", "இவை கணிப்பு பயன்படுத்திய அறிகுறிகள்; விலை மாற்றத்தின் உண்மையான காரணம் என்பதற்கு ஆதாரம் அல்ல. முடிவெடுக்கும் முன் சந்தை விலையைப் பாருங்கள்."),
  ].filter(Boolean).join("\n\n");
}

export function noForecastAnswer(target: { commodity: string; market?: string }, language: Language, failed: boolean): string {
  const where = [target.commodity, target.market].filter(Boolean).join(", ");
  if (failed) return { en: "I couldn't load the forecast. Please try again.", si: "ඇස්තමේන්තුව ලබාගන්න බැරි වුණා. නැවත උත්සාහ කරන්න.", ta: "கணிப்பைப் பெற முடியவில்லை. மீண்டும் முயற்சிக்கவும்." }[language];
  return {
    en: `There is no current price forecast for ${where}, so I can't say whether to sell or wait. You can ask for today's price or how it compares with last month.`,
    si: `${where} සඳහා දැනට මිල ඇස්තමේන්තුවක් නැහැ. ඒ නිසා විකුණනවද ඉන්නවද කියන්න බැහැ. අද මිල හෝ ගිය මාසයට සසඳා මිල අහන්න පුළුවන්.`,
    ta: `${where} க்கு இப்போது விலைக் கணிப்பு இல்லை. அதனால் விற்பதா காத்திருப்பதா என்று சொல்ல முடியாது. இன்றைய விலையையோ கடந்த மாத ஒப்பீட்டையோ கேட்கலாம்.`,
  }[language];
}

/** A tapped option is sent back as the next message, so each option is a whole question. */
export function askForecastCrop(language: Language): { message: string; options: string[] } {
  return {
    en: { message: "Which crop do you want to sell?", options: ["Tomato: sell now or wait?", "Beans: sell now or wait?", "Carrot: sell now or wait?", "Brinjal: sell now or wait?"] },
    si: { message: "විකුණන්න තියෙන්නේ මොන බෝගයද?", options: ["තක්කාලි දැන් විකුණන්නද?", "බෝංචි දැන් විකුණන්නද?", "කැරට් දැන් විකුණන්නද?", "වම්බටු දැන් විකුණන්නද?"] },
    ta: { message: "எந்தப் பயிரை விற்க வேண்டும்?", options: ["தக்காளி இப்போது விற்கலாமா?", "போஞ்சி இப்போது விற்கலாமா?", "கேரட் இப்போது விற்கலாமா?", "கத்தரிக்காய் இப்போது விற்கலாமா?"] },
  }[language];
}
