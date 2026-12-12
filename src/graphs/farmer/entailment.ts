import { mentions, placeNames, type EvidenceUnit } from "./evidence-scope.js";

export type ClaimKind = "DIRECT_FACT" | "CALCULATION" | "SUPPORTED_INFERENCE" | "POSSIBLE_INTERPRETATION" | "UNSUPPORTED";

export interface ClaimReview {
  id: string;
  text: string;
  kind: ClaimKind;
  supportStatus: "SUPPORTED" | "UNSUPPORTED";
  evidenceIds: string[];
  reason: string;
}

const ZONE = /up[- ]country(?:\s+wet\s+zone|\s+dry\s+zone|\s+region|\s+area)?|intermediate zone|wet zone|dry zone|agro[- ]ecological zone|zone\s+[A-Za-z0-9]+/i;
const CROP = /beans|carrot|cabbage|leeks|potato|beet|chilli|chili|tomato|brinjal|onion|pumpkin|capsicum/i;
const NON_ASSERTION = /\b(if|whether|do not|don't|does not|doesn't|cannot|can't|no evidence|not enough|without evidence|i would not|i won't|not currently|does not confirm|does not settle|i cannot)\b/i;

function findPlace(sentence: string): string | undefined {
  return placeNames().find((place) => mentions(sentence, place));
}

function zonePhrase(sentence: string): string | undefined {
  return sentence.match(ZONE)?.[0];
}

function supportingUnit(units: EvidenceUnit[], needed: EvidenceUnit["dimensions"][number], ...phrases: string[]): EvidenceUnit | undefined {
  return units.find((unit) => unit.dimensions.includes(needed) && phrases.every((phrase) => mentions(unit.text, phrase)));
}

/** A relationship is supported only when one evidence unit states both sides and has the right scope. */
export function reviewSentence(sentence: string, units: EvidenceUnit[], index: number): ClaimReview | undefined {
  const id = `c${index + 1}`;
  const place = findPlace(sentence);
  const zone = zonePhrase(sentence);
  const crop = sentence.match(CROP)?.[0];

  if (NON_ASSERTION.test(sentence) && ((place && zone) || (place && crop) || /\bcaused\b|because of|due to|virus|spray|use |apply /i.test(sentence))) {
    return {
      id,
      text: sentence,
      kind: "POSSIBLE_INTERPRETATION",
      supportStatus: "SUPPORTED",
      evidenceIds: [],
      reason: "The sentence does not state the relationship as a fact.",
    };
  }

  if (place && zone && /\b(is|sits|lies|falls|located|belongs|within|in the|has)\b/i.test(sentence)) {
    const hit = supportingUnit(units, "agro_ecological_zone", place, zone);
    if (!hit) {
      return {
        id,
        text: sentence,
        kind: "UNSUPPORTED",
        supportStatus: "UNSUPPORTED",
        evidenceIds: [],
        reason: "No single record assigns this place to that zone. A location record and a separate crop-zone sentence do not combine.",
      };
    }
    const inferred = /coordinates|within zone/i.test(hit.text);
    return {
      id,
      text: sentence,
      kind: inferred ? "SUPPORTED_INFERENCE" : "DIRECT_FACT",
      supportStatus: "SUPPORTED",
      evidenceIds: [hit.id],
      reason: inferred ? "A deterministic zone result states this place is inside the zone." : "One record states this place-to-zone relationship.",
    };
  }

  if (place && /\bcool climate\b|\bcool conditions\b/i.test(sentence) && /\b(is|has|sits|lies)\b/i.test(sentence)) {
    const hit = units.find((unit) => mentions(unit.text, place) && /cool climate|cool conditions/i.test(unit.text));
    if (!hit) {
      return {
        id,
        text: sentence,
        kind: "UNSUPPORTED",
        supportStatus: "UNSUPPORTED",
        evidenceIds: [],
        reason: "No single record says this place has that climate. A crop note about cool conditions does not classify the place.",
      };
    }
    return { id, text: sentence, kind: "DIRECT_FACT", supportStatus: "SUPPORTED", evidenceIds: [hit.id], reason: "One record states the climate for this place." };
  }

  if (place && crop && /\b(suitable|unsuitable|grow|plant|recommend)\b/i.test(sentence)) {
    const hit = units.find((unit) => mentions(unit.text, place) && mentions(unit.text, crop) && (unit.dimensions.includes("crop_suitability") || unit.dimensions.includes("agro_ecological_zone")));
    if (!hit) {
      return {
        id,
        text: sentence,
        kind: "UNSUPPORTED",
        supportStatus: "UNSUPPORTED",
        evidenceIds: [],
        reason: "No single record says this crop is suitable or unsuitable for this place.",
      };
    }
    return { id, text: sentence, kind: "DIRECT_FACT", supportStatus: "SUPPORTED", evidenceIds: [hit.id], reason: "One record states this crop for this place." };
  }

  const causalNouns = sentence.toLowerCase().match(/\b(rain|rainfall|price|prices|import|imports|arrivals|supply)\b/g) ?? [];
  const uniqueNouns = [...new Set(causalNouns)];
  const causalSentence = /\b(caused|because of|due to|possible contributor|may have|might have)\b/i.test(sentence);
  if (causalSentence && uniqueNouns.length >= 2) {
    const definite = /\b(caused|because of|due to)\b/i.test(sentence) && !/\b(possible|may|might)\b/i.test(sentence);
    const hit = units.find((unit) => {
      const text = unit.text.toLowerCase();
      if (!uniqueNouns.every((noun) => text.includes(noun === "rain" ? "rain" : noun))) return false;
      return definite ? /caused|because|due to/.test(text) : /caused|because|due to|may|might|affect|contributor/.test(text);
    });
    if (!hit) {
      return {
        id,
        text: sentence,
        kind: "UNSUPPORTED",
        supportStatus: "UNSUPPORTED",
        evidenceIds: [],
        reason: "No single record links these events. Separate facts are not a cause.",
      };
    }
    return {
      id,
      text: sentence,
      kind: definite ? "DIRECT_FACT" : "POSSIBLE_INTERPRETATION",
      supportStatus: "SUPPORTED",
      evidenceIds: [hit.id],
      reason: definite ? "One record states the cause." : "One record allows this only as a possible link.",
    };
  }

  if (/\b(has|have)\b[^.]{0,60}\b(virus|disease|blight)\b/i.test(sentence) || /\bdiagnosed as\b/i.test(sentence)) {
    const disease = sentence.match(/\b(leaf curl virus|chilcv|[\w-]+\s+virus|blight|wilt)\b/i)?.[0] ?? "";
    const hit = units.find((unit) => disease && mentions(unit.text, disease) && /diagnos|confirmed|infected with|tested positive/i.test(unit.text));
    if (!hit) {
      return {
        id,
        text: sentence,
        kind: "UNSUPPORTED",
        supportStatus: "UNSUPPORTED",
        evidenceIds: [],
        reason: "Symptoms in separate notes are not a diagnosis. No record confirms this disease.",
      };
    }
    return { id, text: sentence, kind: "DIRECT_FACT", supportStatus: "SUPPORTED", evidenceIds: [hit.id], reason: "One record confirms this diagnosis." };
  }

  const treatment = sentence.match(/\b(?:use|spray|apply)\s+([a-z][\w-]{2,})/i);
  if (treatment && !NON_ASSERTION.test(sentence)) {
    const product = treatment[1];
    const namedCrop = crop;
    const namedDisease = sentence.match(/\b(leaf curl virus|chilcv|virus|blight|curl)\b/i)?.[0];
    if (!namedCrop || !namedDisease) {
      return {
        id,
        text: sentence,
        kind: "UNSUPPORTED",
        supportStatus: "UNSUPPORTED",
        evidenceIds: [],
        reason: "A treatment instruction needs the crop and the disease named in the same sentence, and a record that recommends that pair.",
      };
    }
    const hit = units.find((unit) => mentions(unit.text, product) && mentions(unit.text, namedCrop) && mentions(unit.text, namedDisease) && /recommend|treatment|spray|apply/i.test(unit.text));
    if (!hit) {
      return {
        id,
        text: sentence,
        kind: "UNSUPPORTED",
        supportStatus: "UNSUPPORTED",
        evidenceIds: [],
        reason: "No record recommends this treatment for this crop and disease.",
      };
    }
    return { id, text: sentence, kind: "DIRECT_FACT", supportStatus: "SUPPORTED", evidenceIds: [hit.id], reason: "One record recommends this treatment for this crop and disease." };
  }

  return undefined;
}

export function applyRelationChecks(sentence: string, units: EvidenceUnit[], index: number): { keep: string | undefined; review?: ClaimReview } {
  const review = reviewSentence(sentence, units, index);
  if (!review || review.supportStatus === "SUPPORTED") return { keep: sentence, review };
  return { keep: undefined, review };
}
