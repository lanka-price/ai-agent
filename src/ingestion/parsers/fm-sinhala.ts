/**
 * Converts text typed in the legacy "FM" Sinhala fonts (FMAbhaya, FMBasuru, FMGemunu, FMBindumathi, ...)
 * to Unicode. Department of Agriculture and HARTI PDFs embed these fonts, so their text layer is ASCII
 * such as "u[af[dlald j.d lruq" for "මඤ්ඤොක්කා වගා කරමු". Converting it is far more accurate than OCR.
 */

const ZWJ = "\u200D";
const AL = "\u0DCA";
// A half consonant drawn as one glyph (ක් in ක්ෂ). A vowel sign written before the cluster belongs
// after the whole cluster, unlike the hal in "ම්" that merges with ෙ into ේ.
const HALF = "\uE000";

// Longest key wins, so ligature glyphs are matched before the letters they are built from.
const GLYPHS: Record<string, string> = {
  // independent vowels
  w: "අ", wd: "ආ", we: "ඇ", wE: "ඈ", b: "ඉ", B: "ඊ", W: "උ", "W!": "ඌ", R: "ඍ",
  t: "එ", ta: "ඒ", ft: "ඓ", T: "ඔ", "´": "ඕ", "T!": "ඖ",
  // consonants
  l: "ක", L: "ඛ", ".": "ග", ">": "ඝ", X: "ඞ", "`.": "ඟ",
  p: "ච", P: "ඡ", c: "ජ", "[": "ඤ", "{": "ඥ", "`c": "ඦ",
  g: "ට", G: "ඨ", v: "ඩ", V: "ඪ", K: "ණ", "`v": "ඬ",
  ";": "ත", ":": "ථ", o: "ද", O: "ධ", k: "න", "|": "ඳ", "`o": "ඳ",
  m: "ප", M: "ඵ", n: "බ", N: "භ", u: "ම", U: "ඹ", "`n": "ඹ",
  h: "ය", r: "ර", ",": "ල", j: "ව", Y: "ශ", I: "ෂ", i: "ස", y: "හ", "<": "ළ", F: "ෆ",
  // dependent vowel signs and marks; f / ff are written before the consonant and moved later
  d: "ා", e: "ැ", E: "ෑ", s: "ි", S: "ී", q: "ු", Q: "ූ", "=": "ු", "+": "ූ",
  D: "ෘ", DD: "ෲ", f: "ෙ", ff: "ෛ", "!": "ෟ", a: AL, A: AL, x: "ං", "#": "ඃ",
  H: `${AL}${ZWJ}ය`, "%": `${AL}${ZWJ}ර`, "¾": `ර${AL}${ZWJ}`,
  // ligature glyphs
  re: "රු", rE: "රූ", "/": "රැ", "?": "රෑ", "Í": "රී", "ß": "රි",
  "ÿ": "දු", "`ÿ": "ඳු", "÷": "ඳු", "§": "දී", "È": "දි", "ø": `ද${AL}${ZWJ}ර`,
  "ñ": "මි", "ò": "මී", "ï": `ම${AL}`, "ó": "මු",
  "ú": "වි", "ù": "වී", "õ": `ව${AL}`,
  "î": "බී", "ì": "බි", "à": "ටී", "á": "ටි", "Ü": `ට${AL}`, "ä": "ඩි", "â": `ඩ${AL}`,
  "¿": "ළු", "Ö": "ළු", "¨": "ලු", "É": `ච${AL}`, "Ñ": "චි", "Õ": "ඟ", "Ó": "ථි", "ê": "ධි",
  "Å": "ඛි", "Ô": "ජී", "*": "ෆ",
  "±": "දැ", "Þ": "දා", "¥": "දූ", "¢": "ඳි", "£": "ඳී", "ë": "ධී", "ð": "ජි", "Æ": "ලූ",
  "ã": "ඩී", "À": "ඨී", "Á": "ඨි", "Ò": "ථි", "‚": "ණි", "Œ": "ණී", "ö": "ඹු", "ô": "ඹි",
  "Ø": "ඤා", "í": `බ${AL}`, "Ê": `ඡ${AL}`, "þ": `ඡ${AL}`,
  C: `ක${HALF}`, "Ì": `ක${AL}${ZWJ}ෂ`,
  // punctuation that the fonts move off its usual key
  "'": ".", "\"": ",", "^": "(", "&": ")", "$": "/", "¡": ".",
  "²": "•", "³": "•", "Ÿ": "°", "«": "×",
};

const MAX_KEY = Math.max(...Object.keys(GLYPHS).map((key) => key.length));
const CONSONANT = "[\u0D9A-\u0DC6]";
const PREFIX = new RegExp(`([ෙෛ])((?:${CONSONANT}${HALF})*${CONSONANT}(?:${AL}${ZWJ}[යර])?)`, "gu");

function mapGlyphs(text: string): string {
  let out = "";
  for (let i = 0; i < text.length;) {
    let matched = false;
    for (let len = Math.min(MAX_KEY, text.length - i); len > 0; len--) {
      const unicode = GLYPHS[text.slice(i, i + len)];
      if (unicode !== undefined) {
        out += unicode;
        i += len;
        matched = true;
        break;
      }
    }
    if (!matched) out += text[i++];
  }
  return out;
}

export function fmToUnicode(text: string): string {
  return mapGlyphs(text)
    .replace(PREFIX, "$2$1")
    .replaceAll(HALF, AL)
    // Some typists key the vowel sign before the rakaransaya/yansaya ("YS%"); Unicode puts it after.
    .replace(/([\u0DD2-\u0DD6\u0DD8])(\u0DCA\u200D[රය])/gu, "$2$1")
    // Typists sometimes key a sign twice; the font draws it once.
    .replace(/([\u0DCA\u0DCF-\u0DDF])\1+/gu, "$1")
    // NFC composes the moved ෙ with a following hal, aela-pilla or gayanukitta into ේ, ො, ෝ, ෞ.
    .normalize("NFC");
}

/** Embedded subset fonts are named like "YDRPNM+FMAbhayax". */
export function isFmFont(fontName: string | undefined): boolean {
  if (!fontName) return false;
  const base = fontName.includes("+") ? fontName.slice(fontName.indexOf("+") + 1) : fontName;
  // Sandaya fonts use the FM keyboard layout. Some DOA guides embed FM-encoded text under Aradana, Amalee, Derana, Kusum and Parasathu.
  return /^(?:FM[A-Z]|Sandaya|Aradana|Amalee|Derana|Kusum|Parasathu)/i.test(base);
}

/** Legacy Sinhala/Tamil fonts this converter does not cover; their pages go to OCR instead. */
export function isOtherLegacyFont(fontName: string | undefined): boolean {
  if (!fontName) return false;
  const base = fontName.includes("+") ? fontName.slice(fontName.indexOf("+") + 1) : fontName;
  return /^(?:DL-|Kaputa|Thibus|Bamini|Baamini|Tharmini|Vijaya|Malithi|Sarasavi)/i.test(base);
}
