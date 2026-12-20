/**
 * Pests, diseases and other creatures a farmer names, keyed by topic, with the word stems that identify each
 * in Sinhala, Tamil and English. A picture is only shown for a question about the same topic, and an answer
 * may only name one a record or the farmer named, so a stem must not be shared by two topics.
 */
const TOPICS: Record<string, string[]> = {
  aphid: ["කුඩිත්ත", "කූඩිත්ත", "aphid", "அசுவினி", "அசுணி"],
  weevil: ["ගුල්ල", "ගූල්ල", "weevil", "கூன்வண்டு", "கூன் வண்டு"],
  borer: ["විදින", "විදිනු", "borer", "துளைப்பான்"],
  thrips: ["ත්රිප්ස්", "පතෝරු", "thrips", "இலைப்பேன்"],
  whitefly: ["සුදු මැස්ස", "සුදුමැස්ස", "සුදු මැස්සන්", "whitefly", "whiteflies", "வெள்ளை ஈ", "வெள்ளைஈ"],
  mite: ["මයිටා", "මයිටාව", "mite", "சிலந்திப்பேன்", "சிற்றுண்ணி"],
  mealybug: ["පිටි මකුණ", "පිටිමකුණ", "mealybug", "mealy bug", "மாவுப்பூச்சி"],
  scale: ["කොරපොතු", "scale insect", "செதில் பூச்சி"],
  fruit_fly: ["පලතුරු මැස්ස", "පළතුරු මැස්ස", "පලතුරු මැස්සා", "fruit fly", "fruit flies", "பழ ஈ", "பழஈ"],
  caterpillar: ["දළඹු", "caterpillar", "armyworm", "army worm", "looper", "கம்பளிப்புழு", "படைப்புழு"],
  nematode: ["වට පණු", "වටපණු", "නෙමටෝඩ", "nematode", "நூற்புழு"],
  leaf_miner: ["කොළ හාරන", "පත්ර හාරන", "leaf miner", "leafminer", "இலைச்சுரங்க"],
  planthopper: ["පැළ මැක්ක", "කීඩෑව", "hopper", "planthopper", "leafhopper", "தத்துப்பூச்சி"],
  gall_midge: ["ගෝයම් මැස්ස", "gall midge", "கால் ஈ"],
  bunchy_top: ["වඳ පීදීම", "වඳපීදීම", "කොළ කොඳු", "bunchy top", "bunchy-top", "முடிக்கொத்து"],
  panama: ["පැනමා", "panama", "fusarium wilt", "பனாமா"],
  wilt: ["මැලවීම", "මැළවීම", "විල්ට්", "wilt", "வாடல்"],
  leaf_spot: ["සිගටෝකා", "පත්ර පුල්ලි", "කොළ පුල්ලි", "පත්ර ලප", "sigatoka", "leaf spot", "இலைப்புள்ளி"],
  anthracnose: ["ඇන්ත්රැක්නෝස්", "ඇන්ත්රැක්නෝස", "anthracnose", "அந்தரக்னோஸ்"],
  blast: ["පිළිස්සුම", "බ්ලාස්ට්", "blast", "குலைநோய்", "குலை நோய்"],
  blight: ["අංගමාර", "blight", "கருகல்"],
  mosaic: ["විචිත්ර", "mosaic", "தேமல்"],
  leaf_curl: ["කොළ කොඩවීම", "කොළ කොඩ", "පත්ර කොඩවීම", "leaf curl", "இலைச்சுருள்"],
  rot: ["කුණුවීම", "කුණු වීම", "කුණු රෝග", "rot", "அழுகல்"],
  rust: ["මලකඩ", "rust", "துரு நோய்"],
  mildew: ["පිටි පුස්", "පිටිපුස්", "mildew", "சாம்பல் நோய்"],
  // Creatures an answer may mention around a pest. Naming the wrong one misleads a farmer as much as a wrong pest.
  ant: ["කූඹි", "කුහුඹු", "ant", "எறும்பு"],
  leech: ["කූඩැල්ල", "කුඩැල්ල", "leech", "அட்டைப்பூச்சி"],
  wasp: ["බඹර", "wasp", "குளவி"],
  bee: ["මී මැස්ස", "මීමැස්ස", "honeybee", "bee", "தேனீ"],
  snail: ["ගොළුබෙල්ල", "ගොලුබෙල්ල", "snail", "slug", "நத்தை"],
  termite: ["වේයා", "වේයන්", "termite", "கரையான்"],
  rodent: ["මීයා", "මීයන්", "මීයෝ", "rodent", "எலி"],
};

const normalise = (text: string) => text.toLowerCase().replace(/[\u200C\u200D]/g, "").replace(/\s+/g, " ");

const MATCHERS = Object.entries(TOPICS).map(([topic, stems]) => ({
  topic,
  // English entries are whole words with common endings ("rot" is not "carrot", "mite" is not "mitigate");
  // Sinhala and Tamil stems take case endings and particles freely.
  pattern: new RegExp(stems.map((stem) => {
    const escaped = normalise(stem).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return /^[a-z]/.test(stem) ? `\\b${escaped}(?:s|es|ed|ing|y|ies)?\\b` : escaped;
  }).join("|"), "u"),
}));

/** Pest and disease topics named in the text, e.g. ["aphid", "bunchy_top"]. */
export function pestTopics(text: string | undefined): string[] {
  if (!text) return [];
  const value = normalise(text);
  return MATCHERS.filter((matcher) => matcher.pattern.test(value)).map((matcher) => matcher.topic);
}

/** A certificate, award or logo page: its pictures never help a farmer recognise or treat a problem. */
export const CERTIFICATE_TEXT = /සහතිකය|සහතිකකරණ|සහතික\s*පත්|certificate|certification|சான்றிதழ்/iu;
