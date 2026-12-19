import { mentions, placeNames, type EvidenceDimension, type EvidenceUnit } from "../graphs/farmer/evidence-scope.js";

export type ClaimVerdict = "SUPPORTED" | "CONTRADICTED" | "NOT_ENOUGH_EVIDENCE";

export type AtomicClaimType =
  | "OBSERVED_FACT"
  | "STRUCTURED_FACT"
  | "RELATIONAL_FACT"
  | "CALCULATION"
  | "CAUSAL_CLAIM"
  | "DIAGNOSIS"
  | "TREATMENT"
  | "RECOMMENDATION"
  | "CONDITIONAL"
  | "UNCERTAINTY_STATEMENT";

export interface AtomicClaim {
  id: string;
  text: string;
  type: AtomicClaimType;
  entities: string[];
  evidenceIds: string[];
  sentenceIndex: number;
  verdict?: ClaimVerdict;
  tier?: 1 | 2 | 3;
}

export interface ClaimDecision {
  claim: AtomicClaim;
  verdict: ClaimVerdict;
  tier: 1 | 2 | 3;
  evidenceIds: string[];
  reason: string;
}

const FUNCTION = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being", "in", "on", "of", "to", "for", "and", "or", "with",
  "from", "by", "at", "as", "it", "its", "this", "that", "these", "those", "your", "you", "should", "therefore", "given",
  "its", "position", "falls", "within", "belongs", "located", "appear", "appears", "have", "has", "had", "into", "over",
  "also", "do", "does", "did", "i", "we", "they", "farmers", "there", "here", "than", "then", "so", "because", "but",
  "directly", "strongly", "grow", "plant", "recommend", "recommended", "lists", "note", "retrieved", "source", "says", "said", "page", "read",
  "පිහිටා", "ඇත", "වේ", "අයත්", "තුළ", "යි", "එහි",
  "உள்ளது", "சேர்ந்தது", "அங்கு", "ஆகும்",
]);

const CAUSAL = /caused|because|due to|resulted|led to|contributor|හේතු|නිසා|காரண/;
const CONFIRM = /confirm|diagnos|infected|tested positive|තහවුරු|உறுதி/;
const NEG = /(?:^|[^a-z])(not|no|never|unsuitable|except|cannot|without|නැත|නොවේ|නොමැත|නුසුදුසු|இல்லை|அல்ல|பொருத்தமற்ற|ஏற்றமில்லை)(?![a-z])/i;
const ZONE_WORD = /wet|dry|zone|up-country|upcountry|highland|belt|agro/;
const UNIVERSAL = /\ball crops\b|\bevery crop\b|\bany crop\b|\bon crops\b/i;
const HEDGE = /\b(if|whether|do not have evidence|don't have evidence|cannot confirm|can't confirm|i do not|i don't|no evidence|not enough evidence|මට සාක්ෂි නැත|ஆதாரம் இல்லை)\b/i;
const UNCERTAINTY = /\b(do not have evidence|don't have evidence|cannot confirm|can't confirm|i do not|i don't|no evidence|not enough evidence|whether|මට සාක්ෂි නැත|ஆதாரம் இல்லை)\b/i;
const IF_ASSERTS = /\b(suitable|within|range|recommend|should grow|should plant)\b/i;

const OPTIONAL_GEO = new Set(["sri", "lanka", "town", "district", "province", "administrative", "list", "survey"]);
const POLARITY_TOKENS = new Set(["not", "no", "never", "unsuitable", "except", "cannot", "without"]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/up[\s-]*country/g, "up-country")
    .split(/[^\p{L}\p{M}\p{N}-]+/u)
    .filter((token) => token.length > 1 && !FUNCTION.has(token));
}

function distinctive(text: string): string[] {
  return tokens(text).filter((token) => !OPTIONAL_GEO.has(token) && !POLARITY_TOKENS.has(token));
}

export function hasNegation(text: string): boolean {
  return NEG.test(text) || /\bnot recommended\b|\bno evidence\b/i.test(text);
}

function negative(text: string): boolean {
  return hasNegation(text);
}

export function placesIn(text: string): string[] {
  return placeNames().filter((place) => mentions(text, place));
}

function splitClauses(sentence: string): string[] {
  return sentence
    .split(/\s+(?:and|but|because|so|සහ|නිසා|மற்றும்|ஏனென்றால்)\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 2);
}

function fillPronoun(clause: string, context: string): string {
  const place = placesIn(context)[0];
  if (!place) return clause;
  return clause
    .replace(/\bthere\b/gi, `in ${place}`)
    .replace(/\b(it|එය|அது)\b/gi, place);
}

function classify(text: string): AtomicClaimType {
  const hedged = HEDGE.test(text) && !(/\bif\b/i.test(text) && IF_ASSERTS.test(text) && !UNCERTAINTY.test(text));
  if (hedged) return "UNCERTAINTY_STATEMENT";
  if (/\b(use|spray|apply)\s+[a-z]/i.test(text)) return "TREATMENT";
  if (CAUSAL.test(text) && /price|rain|arrival|supply|මිල|மழை|වැස්/i.test(text)) return "CAUSAL_CLAIM";
  if (/\b(virus|disease|blight)\b/i.test(text) && /\b(has|have|diagnos|indicate)\b/i.test(text)) return "DIAGNOSIS";
  if (/\b(grow|plant|recommend)\b/i.test(text) && /\b(beans|carrot|cabbage|leeks|potato|beet|chilli|chili|tomato|brinjal|onion|pumpkin)\b/i.test(text)) return "RECOMMENDATION";
  if (/(?:Rs\.?|රු\.?|ரூ\.?)\s*\d/.test(text)) return "OBSERVED_FACT";
  if (placesIn(text).length && ZONE_WORD.test(text)) return "RELATIONAL_FACT";
  if (placesIn(text).length) return "STRUCTURED_FACT";
  return "OBSERVED_FACT";
}

/** Split a draft into claims that can be checked on their own. Pronouns point at a place already named in the sentence. */
export function extractAtomicClaims(draft: string): AtomicClaim[] {
  const sentences = draft.split(/(?<=[.!?])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
  const claims: AtomicClaim[] = [];
  let n = 0;
  for (const sentence of sentences) {
    const parts = splitClauses(sentence);
    const resolved = parts.map((part, index) => fillPronoun(part, parts.slice(0, index + 1).join(" ")));
    const crop = sentence.match(/\b(beans|carrot|cabbage|leeks|potato|beet|chilli|chili|tomato|brinjal|onion|pumpkin)\b/i)?.[0];
    const zone = sentence.match(/up-country(?:\s+wet\s+zone|\s+region)?|wet zone|dry zone|highland belt|zone\s+[A-Za-z0-9]+/i)?.[0];
    const place = placesIn(sentence)[0];
    if (crop && zone && /suitab|unsuitab|recommend/i.test(sentence)) {
      resolved.push(`${crop} is ${/unsuitab|not suitable|except/i.test(sentence) ? "unsuitable" : "suitable"} in the ${zone}`);
    }
    if (crop && place && /suitab|unsuitab|grow|plant|recommend/i.test(sentence) && !resolved.some((part) => mentions(part, crop) && mentions(part, place))) {
      resolved.push(`${crop} is ${/unsuitab|not suitable/i.test(sentence) ? "unsuitable" : "recommended"} in ${place}`);
    }
    for (const text of resolved) {
      n += 1;
      claims.push({
        id: `c${n}`,
        text,
        type: classify(text),
        entities: [...new Set([...placesIn(text), ...tokens(text)].slice(0, 8))],
        evidenceIds: [],
        sentenceIndex: sentences.indexOf(sentence),
      });
    }
  }
  return claims;
}

function numbersIn(text: string): string[] {
  return [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((match) => match[0].replace(/,/g, ""));
}

function datesIn(text: string): string[] {
  return text.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
}

function covers(unit: EvidenceUnit, words: string[]): boolean {
  const haystack = unit.text.toLowerCase().replace(/up[\s-]*country/g, "up-country");
  return words.every((word) => haystack.includes(word.toLowerCase()));
}

function scopeAllows(claim: AtomicClaim, unit: EvidenceUnit): boolean {
  const place = placesIn(claim.text)[0];
  const zoned = Boolean(place) && ZONE_WORD.test(claim.text) && !/does not assign|not a crop/i.test(claim.text);
  if (zoned && !unit.dimensions.includes("agro_ecological_zone")) return false;
  if (claim.type === "OBSERVED_FACT" && unit.dimensions.includes("weather") && /price|rs/i.test(claim.text)) return false;
  if (claim.type === "CAUSAL_CLAIM" && unit.authorityDomains.includes("market_prices") && !CAUSAL.test(unit.text)) return false;
  if (claim.type === "CAUSAL_CLAIM" && unit.dimensions.length === 1 && unit.dimensions[0] === "weather" && /price/i.test(claim.text)) return false;
  return true;
}

function candidates(claim: AtomicClaim, units: EvidenceUnit[]): EvidenceUnit[] {
  const words = distinctive(claim.text);
  return units.filter((unit) => scopeAllows(claim, unit) && words.some((word) => unit.text.toLowerCase().includes(word.toLowerCase())));
}

export function decideClaim(input: AtomicClaim, units: EvidenceUnit[]): ClaimDecision {
  if (units.length > 1 && classify(input.text) !== "UNCERTAINTY_STATEMENT") {
    let contradicted: ClaimDecision | undefined;
    let fallback: ClaimDecision | undefined;
    for (const unit of units) {
      const decision = decideClaim(input, [unit]);
      if (decision.verdict === "SUPPORTED") return decision;
      if (decision.verdict === "CONTRADICTED") contradicted = decision;
      else fallback = decision;
    }
    return contradicted ?? fallback ?? {
      claim: { ...input, type: classify(input.text) },
      verdict: "NOT_ENOUGH_EVIDENCE",
      tier: 2,
      evidenceIds: [],
      reason: "No single record states this. Separate records were not joined into a new fact.",
    };
  }
  const claim = { ...input, type: classify(input.text) };
  if (claim.type === "UNCERTAINTY_STATEMENT" || claim.type === "CONDITIONAL" || (HEDGE.test(claim.text) && !( /\bif\b/i.test(claim.text) && IF_ASSERTS.test(claim.text) && !UNCERTAINTY.test(claim.text)))) {
    return { claim, verdict: "SUPPORTED", tier: 1, evidenceIds: [], reason: "The sentence does not state the relationship as a fact." };
  }

  const words = distinctive(claim.text);
  const pool = candidates(claim, units);
  if (!units.length && claim.type === "OBSERVED_FACT" && numbersIn(claim.text).length === 0 && !ZONE_WORD.test(claim.text)) {
    return { claim, verdict: "SUPPORTED", tier: 1, evidenceIds: [], reason: "The sentence reports the tool result and adds no measured fact." };
  }

  if (claim.type === "OBSERVED_FACT" && numbersIn(claim.text).length > 0) {
    const wanted = numbersIn(claim.text);
    const wantedDates = datesIn(claim.text);
    const markets = placesIn(claim.text);
    const hit = units.find((unit) => {
      if (!unit.dimensions.includes("price") && !unit.dimensions.includes("market") && !/price_db|Rs|modal/i.test(unit.text)) return false;
      const blob = unit.text;
      if (wanted.some((value) => !blob.includes(value))) return false;
      if (wantedDates.some((date) => !blob.includes(date))) return false;
      if (markets.some((place) => !mentions(blob, place))) return false;
      const crops = words.filter((word) => /chilli|chili|tomato|carrot|beans|onion|potato|brinjal|cabbage|pumpkin|capsicum/.test(word));
      return crops.every((crop) => blob.toLowerCase().includes(crop));
    });
    if (hit) return { claim, verdict: "SUPPORTED", tier: 1, evidenceIds: [hit.id], reason: "The number, place, and date match one price record." };
    return { claim, verdict: "NOT_ENOUGH_EVIDENCE", tier: 1, evidenceIds: [], reason: "No price record contains this figure for the stated market and date." };
  }

  if (claim.type === "CAUSAL_CLAIM") {
    const sides = words.filter((word) => /rain|price|arrival|supply|flood|harvest|මිල|වැස්|மழை|விலை|மழை/.test(word));
    const hit = pool.find((unit) => CAUSAL.test(unit.text) && sides.every((word) => unit.text.toLowerCase().includes(word)) && !/\bafter\b/i.test(unit.text));
    if (hit) return { claim, verdict: "SUPPORTED", tier: 2, evidenceIds: [hit.id], reason: "One record states this cause." };
    const temporal = pool.some((unit) => /\bafter\b/i.test(unit.text));
    return {
      claim,
      verdict: "NOT_ENOUGH_EVIDENCE",
      tier: 2,
      evidenceIds: [],
      reason: temporal
        ? "The records are only ordered in time. That is not a cause."
        : "No single record states this cause. Separate events were not joined.",
    };
  }

  if (claim.type === "DIAGNOSIS") {
    const diseaseWords = words.filter((word) => !/crop|sample|has|have|indicate|strongly|these|symptoms/.test(word));
    const hit = pool.find((unit) => covers(unit, diseaseWords) && CONFIRM.test(unit.text));
    if (hit) return { claim, verdict: "SUPPORTED", tier: 2, evidenceIds: [hit.id], reason: "One record confirms this diagnosis." };
    return { claim, verdict: "NOT_ENOUGH_EVIDENCE", tier: 2, evidenceIds: [], reason: "Symptoms are not a confirmed diagnosis." };
  }

  if (claim.type === "TREATMENT") {
    const product = claim.text.match(/\b(?:use|spray|apply)\s+([a-z][\w-]{2,})/i)?.[1]?.toLowerCase();
    const hit = pool.find((unit) => product && unit.text.toLowerCase().includes(product) && /recommend|treatment|spray|apply/i.test(unit.text));
    if (!hit || !product) return { claim, verdict: "NOT_ENOUGH_EVIDENCE", tier: 2, evidenceIds: [], reason: "No record recommends this treatment with its crop and disease." };
    const unitWords = tokens(hit.text);
    const cropOrDisease = unitWords.filter((word) => /chilli|chili|tomato|virus|curl|blight|disease/.test(word));
    const dropped = cropOrDisease.filter((word) => !claim.text.toLowerCase().includes(word));
    if (dropped.length || UNIVERSAL.test(claim.text)) {
      return { claim, verdict: "NOT_ENOUGH_EVIDENCE", tier: 2, evidenceIds: [hit.id], reason: "The source names a crop or disease that this instruction drops." };
    }
    return { claim, verdict: "SUPPORTED", tier: 2, evidenceIds: [hit.id], reason: "One record recommends this treatment for the crop and disease named here." };
  }

  const contradicted = pool.find((unit) => covers(unit, words) && negative(unit.text) !== negative(claim.text));
  if (contradicted && words.length > 0) {
    return { claim, verdict: "CONTRADICTED", tier: 2, evidenceIds: [contradicted.id], reason: "One record states the opposite." };
  }

  const hit = pool.find((unit) => covers(unit, words));
  if (hit && !UNIVERSAL.test(claim.text)) {
    const inferred = hit.dimensions.includes("agro_ecological_zone");
    return {
      claim,
      verdict: "SUPPORTED",
      tier: inferred ? 1 : 2,
      evidenceIds: [hit.id],
      reason: inferred ? "A structured zone result states this." : "One record states this claim.",
    };
  }

  if (/\bshortage\b/i.test(claim.text) && pool.some((unit) => /\bsurplus\b/i.test(unit.text))) {
    return { claim, verdict: "CONTRADICTED", tier: 2, evidenceIds: pool.map((unit) => unit.id), reason: "Conflicting evidence detected: a record reports surplus." };
  }
  if (/\bsurplus\b/i.test(claim.text) && pool.some((unit) => /\bshortage\b/i.test(unit.text))) {
    return { claim, verdict: "CONTRADICTED", tier: 2, evidenceIds: pool.map((unit) => unit.id), reason: "Conflicting evidence detected: a record reports shortage." };
  }

  return { claim, verdict: "NOT_ENOUGH_EVIDENCE", tier: 2, evidenceIds: [], reason: "No single record states this. Separate records were not joined into a new fact." };
}

export async function verifyAtomicClaims(
  draft: string,
  units: EvidenceUnit[],
  upgrade?: (claim: AtomicClaim, units: EvidenceUnit[], decision: ClaimDecision) => Promise<ClaimDecision>,
): Promise<{ text: string; decisions: ClaimDecision[]; dropped: number }> {
  const claims = extractAtomicClaims(draft);
  const decisions: ClaimDecision[] = [];
  for (const claim of claims) {
    let decision = decideClaim(claim, units);
    if (upgrade && decision.verdict === "NOT_ENOUGH_EVIDENCE") decision = await upgrade(claim, units, decision);
    decisions.push(decision);
  }
  // Lines are checked on their own and written back on their own line, so a laid-out answer keeps its layout.
  const lines = draft.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const pieces: string[][] = lines.map(() => []);
  const placed: Array<{ text: string; line: number }> = [];
  lines.forEach((text, line) => text.split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean).forEach((sentence) => placed.push({ text: sentence, line })));
  placed.forEach((sentence, index) => {
    const target = pieces[sentence.line];
    const related = decisions.filter((decision) => decision.claim.sentenceIndex === index);
    if (!related.length || related.every((decision) => decision.verdict === "SUPPORTED")) {
      target.push(sentence.text);
      return;
    }
    for (const decision of related) {
      if (decision.verdict === "SUPPORTED") target.push(decision.claim.text.endsWith(".") ? decision.claim.text : `${decision.claim.text}.`);
    }
  });
  const dropped = decisions.filter((decision) => decision.verdict !== "SUPPORTED");
  return { text: pieces.filter((group) => group.length).map((group) => group.join(" ")).join("\n").trim(), decisions, dropped: dropped.length };
}

export function requiredDimension(claim: AtomicClaim): EvidenceDimension | undefined {
  if (claim.type === "RELATIONAL_FACT" && ZONE_WORD.test(claim.text)) return "agro_ecological_zone";
  if (claim.type === "OBSERVED_FACT") return "price";
  if (claim.type === "CAUSAL_CLAIM") return "causal";
  return undefined;
}
