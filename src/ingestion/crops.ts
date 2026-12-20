/** Crop names in English, Sinhala and Tamil, matched against titles, URLs and video names. */
const CROPS: Array<[string, RegExp]> = [
  ["paddy", /\b(?:paddy|rice|rrdi)\b|වී\s?වගා|කුඹුරු|සහල්|வயல்|நெல்|அரிசி/iu],
  ["onion", /\bonions?\b|bigonion|redonion|ලූනු|வெங்காய/iu],
  ["beans", /\bbeans?\b|hordi-crop-bean|බෝංචි|பீன்ஸ்|அவரை/iu],
  ["banana", /\bbanana|කෙසෙල්|வாழை/iu],
  ["cassava", /\bcassava|මඤ්ඤොක්කා|මඤ්ඤෝක්කා|மரவள்ளி/iu],
  ["mushroom", /\bmushroom|හතු|காளான்/iu],
  ["microgreen", /\bmicrogreen|ක්ෂුද්‍ර\s?පලා/iu],
  ["chilli", /\bchill?i(?:es)?\b|මිරිස්|மிளகாய்/iu],
  ["tomato", /\btomato|තක්කාලි|தக்காளி/iu],
  ["potato", /\bpotato(?!.*sweet)|අර්තාපල්|உருளைக்கிழங்கு/iu],
  ["big_onion", /\bbig\s?onion/iu],
  ["maize", /\bmaize|\bcorn\b|බඩ\s?ඉරිඟු|சோளம்/iu],
  ["coconut", /\bcoconut|පොල්|தென்னை|தேங்காய்/iu],
  ["tea", /\btea\b|තේ\s?වගා|தேயிலை/iu],
  ["cinnamon", /\bcinnamon|කුරුඳු|கறுவா/iu],
  ["pepper", /\bblack pepper|ගම්මිරිස්|மிளகு/iu],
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
