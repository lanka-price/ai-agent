/**
 * Planting and harvest questions are not price lookups. The phone often opens
 * Ask from a tomato card, and that context must not turn "what should I grow
 * in Badulla" into a wholesale tomato quote.
 */

const CULTIVATION =
  /harvest|plant|grow|cultivat|sow\b|sowing|what to grow|which crop|which vegetable|good vegetable|good crop|in season|this season|maha|yala|වගා|අස්වැන්න|වවන්න|හොඳ එළවළු|කන්නය|அறுவடை|பயிரிட|நடவு|காய்கறி|பருவ/i;

const PRICE_WORD = /price|how much|මිල|ගණන්|விலை|எவ்வளவு/i;

const PLACES: Array<{ needles: string[]; label: string; zone: "upcountry" | "lowcountry" }> = [
  { needles: ["badulla", "බදුල්ල", "பதுளை"], label: "Badulla", zone: "upcountry" },
  { needles: ["bandarawela", "බණ්ඩාරවෙල"], label: "Bandarawela", zone: "upcountry" },
  { needles: ["welimada", "වැලිමඩ"], label: "Welimada", zone: "upcountry" },
  { needles: ["haputale", "හපුතලේ"], label: "Haputale", zone: "upcountry" },
  { needles: ["nuwara", "නුවරඑළිය"], label: "Nuwara Eliya", zone: "upcountry" },
  { needles: ["kandy", "මහනුවර", "கண்டி"], label: "Kandy", zone: "upcountry" },
  { needles: ["dambulla", "දඹුල්ල", "தம்புள்ளை"], label: "Dambulla", zone: "lowcountry" },
  { needles: ["anuradhapura", "අනුරාධපුර"], label: "Anuradhapura", zone: "lowcountry" },
  { needles: ["jaffna", "යාපනය", "யாழ்ப்பாணம்"], label: "Jaffna", zone: "lowcountry" },
  { needles: ["hambantota", "හම්බන්තොට"], label: "Hambantota", zone: "lowcountry" },
];

export function isCultivationAdvice(message: string): boolean {
  return CULTIVATION.test(message) && !PRICE_WORD.test(message);
}

export function placesIn(message: string): Array<{ label: string; zone: "upcountry" | "lowcountry" }> {
  const haystack = message.toLowerCase();
  const found: Array<{ label: string; zone: "upcountry" | "lowcountry" }> = [];
  for (const place of PLACES) {
    if (place.needles.some((needle) => haystack.includes(needle.toLowerCase())) && !found.some((item) => item.label === place.label)) {
      found.push({ label: place.label, zone: place.zone });
    }
  }
  return found;
}

function seasonName(month: number): "maha" | "yala" | "change" {
  if (month >= 10 || month <= 2) return "maha";
  if (month >= 4 && month <= 8) return "yala";
  return "change";
}

export function cultivationGuidance(message: string, language: "en" | "si" | "ta", now = new Date()): string {
  const places = placesIn(message);
  const zone = places[0]?.zone;
  const place = places[0]?.label;
  const season = seasonName(now.getMonth() + 1);
  const where = place ?? (language === "si" ? "ඔබේ ප්‍රදේශය" : language === "ta" ? "உங்கள் பகுதி" : "your area");

  if (language === "si") {
    const seasonText = season === "maha" ? "මහ කන්නය" : season === "yala" ? "යල කන්නය" : "කන්නය මාරු වෙන කාලය";
    const crops =
      zone === "lowcountry"
        ? "මිරිස්, වම්බටු, වට්ටක්කා, තක්කාලි සහ ලූනු. වතුර බැස යන ලෙස පාත්ති හදන්න."
        : "බෝංචි, කැරට්, ගෝවා, ලීක්ස්, අල සහ බීට්. මේවා සිසිල් කාලගුණයට ගැලපේ.";
    return `${where} ගැන අහපු එක මිලක් ගැන නෙමෙයි. දැන් ${seasonText}. ${zone === "lowcountry" ? "වියළි කලාපයේ" : place ? `${place} වගේ උඩරට ප්‍රදේශවල` : "උඩරට ප්‍රදේශවල"} මේ කාලේ සාමාන්‍යයෙන් වවන්නේ ${crops} මේක වගා උපදෙසක්. නිල මිලක් නෙමෙයි.`;
  }

  if (language === "ta") {
    const seasonText = season === "maha" ? "மகா பருவம்" : season === "yala" ? "யல பருவம்" : "பருவம் மாறும் காலம்";
    const crops =
      zone === "lowcountry"
        ? "மிளகாய், கத்தரிக்காய், பூசணி, தக்காளி, வெங்காயம். நீர் வடியும் பாத்தி அமைக்கவும்."
        : "பீன்ஸ், கேரட், கோவா, லீக்ஸ், உருளைக்கிழங்கு, பீட்ரூட். இவை குளிர்ந்த காலநிலைக்குப் பொருந்தும்.";
    return `${where} பற்றிய கேள்வி விலை கேள்வி அல்ல. இப்போது ${seasonText}. ${zone === "lowcountry" ? "வறண்ட பகுதியில்" : place ? `${place} போன்ற மலைநாட்டில்` : "மலைநாட்டில்"} இந்த காலத்தில் வழக்கமாக ${crops} இது சாகுபடி வழிகாட்டுதல். அதிகாரப்பூர்வ விலை அல்ல.`;
  }

  const seasonText = season === "maha" ? "the Maha season" : season === "yala" ? "the Yala season" : "the change between seasons";
  const crops =
    zone === "lowcountry"
      ? "chilli, brinjal, pumpkin, tomato, and onion. Use beds that drain after rain."
      : "beans, carrot, cabbage, leeks, potato, and beet. These suit the cooler weather.";
  const area = zone === "lowcountry" ? "In the drier low country" : place ? `Around ${place}, in the upcountry` : "In upcountry areas such as Badulla and Nuwara Eliya";
  return `This is a planting question, not a market price. It is ${seasonText} now. ${area}, farmers usually grow ${crops} This is seasonal farming guidance, not an official price.`;
}
