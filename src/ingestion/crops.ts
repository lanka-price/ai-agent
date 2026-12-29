/** Crop names in English, Sinhala and Tamil, matched against titles, URLs and video names. */
const CROPS: Array<[string, RegExp]> = [
  ["paddy", /\b(?:paddy|rice|rrdi)\b|වී\s?වගා|කුඹුරු|සහල්|வயல்|நெல்|அரிசி/iu],
  ["onion", /\bonions?\b|bigonion|redonion|ලූනු|வெங்காய/iu],
  ["beans", /\bbeans?\b|hordi-crop-bean|බෝංචි|பீன்ஸ்|அவரை/iu],
  ["banana", /\bbanana|කෙසෙල්|வாழை/iu],
  ["cassava", /\bcassava|මඤ්ඤොක්කා|මඤ්ඤෝක්කා|மரவள்ளி/iu],
  ["mushroom", /\bmushroom|හතු|காளான்/iu],
  ["microgreen", /\bmicrogreen|ක්ෂුද්‍ර\s?පලා/iu],
  ["capsicum", /capsicum|bell pepper|මාළු\s?මිරිස්|குடைமிளகாய்|குடை மிளகாய்/iu],
  ["pepper", /\bblack pepper|\bpepper\b|ගම්මිරිස්|மிளகு/iu],
  ["chilli", /\bchill?i(?:es)?\b|(?<!ගම්)මිරිස්|மிளகாய்/iu],
  ["brinjal", /brinjal|eggplant|වම්බටු|கத்தரி/iu],
  ["cabbage", /cabbage|ගෝවා|ගොවා|கோவா|முட்டைக்கோஸ்/iu],
  ["guava", /guava|guvava|පේර\b|கொய்யா/iu],
  ["cucumber", /\bcucumber|පිපිඤ්ඤා|வெள்ளரி/iu],
  ["bitter_gourd", /\bbitter\s?gourd|කරවිල|பாகற்/iu],
  ["carrot", /\bcarrot|කැරට්|கரட்/iu],
  ["tomato", /\btomato|තක්කාලි|தக்காளி/iu],
  ["sweet_potato", /\bsweet\s?potato|බතල|சர்க்கரைவள்ளி/iu],
  ["potato", /\bpotato(?!.*sweet)|අර්තාපල්|உருளைக்கிழங்கு/iu],
  ["big_onion", /\bbig\s?onion/iu],
  ["maize", /\bmaize|\bcorn\b|බඩ\s?ඉරිඟු|சோளம்/iu],
  ["coconut", /\bcoconut|පොල්|தென்னை|தேங்காய்/iu],
  ["pumpkin", /\bpumpkin|වට්ටක්කා|பூசணி/iu],
  ["okra", /\bokra|bandakka|bindhi|බණ්ඩක්කා|බණ්ඩි|வெண்டை/iu],
  ["beetroot", /\bbeet\s?roots?|\bbeets\b|බීට්|பீட்ரூட்/iu],
  ["radish", /\bradish|රාබු|raddish|முள்ளங்கி/iu],
  ["snake_gourd", /\bsnake\s?gourd|පතෝල|පත්තු\s?වැල්|புடலங்காய்/iu],
  ["cowpea", /\bcowpea|vigna\s?unguiculata|කව්පි|මෑ|காராமணி/iu],
  ["groundnut", /\bgroundnut|peanut|රටකජු|රට\s?කජු|ඉඩු|நிலக்கடலை/iu],
  ["tea", /\btea\s+(?:plantation|cultivat|estate|smallholder)|tea plantation|තේ\s?වගා|தேயிலை/iu],
  ["rubber", /\brubber|රබර්|இறப்பர்/iu],
  ["sugarcane", /\bsugar\s?cane|sugarcane|උක්|கரும்பு/iu],
  ["cinnamon", /\bcinnamon|කුරුඳු|கறுவா/iu],
  ["cardamom", /\bcardamom|එනසාල්|ஏலக்காய்/iu],
  ["livestock", /\b(?:livestock|poultry|cattle|goat|buffalo)\b|පශු|කුකුළු|එළු|ගවය|ගව\s?පාලන|එළ\s?ගව|මු\s?ගව|ගව\s?වර්?ග/iu],
  ["mango", /\bmango|අඹ|மாம்பழ/iu],
  ["papaya", /\bpapaya|පැපොල්|பப்பாளி/iu],
  ["pineapple", /\bpineapple|අන්නාසි|அன்னாசி/iu],
  ["green_gram", /\bgreen\s?gram|මුං|பயறு/iu],
  ["soybean", /\bsoy\s?beans?|සෝයා|சோயா/iu],
];

export function detectCrop(...texts: Array<string | undefined>): string | null {
  const haystack = texts.filter(Boolean).join(" ");
  if (!haystack) return null;
  for (const [crop, pattern] of CROPS) {
    if (pattern.test(haystack)) return crop === "big_onion" ? "onion" : crop;
  }
  return null;
}

function countMatches(haystack: string, pattern: RegExp): number {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  return haystack.match(new RegExp(pattern.source, flags))?.length ?? 0;
}

/** Tag only when one crop is named more than once in the title plus opening text. */
export function confidentCrop(...texts: Array<string | undefined>): string | null {
  const haystack = texts.filter(Boolean).join(" ");
  if (!haystack) return null;
  const hits = CROPS
    .map(([crop, pattern]) => [crop === "big_onion" ? "onion" : crop, countMatches(haystack, pattern)] as const)
    .filter(([, count]) => count > 1);
  const crops = [...new Set(hits.map(([crop]) => crop))];
  return crops.length === 1 ? crops[0] : null;
}
