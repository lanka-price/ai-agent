import { CropObservationModel, CropSessionStatus } from "../../../domain/crop/types.js";
import { Hypothesis, HypothesisSchema } from "../../../schemas/hypothesis.js";
import { Observation } from "../../../schemas/observation.js";

export function semanticObservation(crop: string | undefined, observations: Observation[], location?: string): CropObservationModel {
  const concepts = new Set(observations.map((item) => item.concept));
  const symptoms = [...concepts].filter((value) => /curl|yellow|spot|rot|wilt|stunt|blight|damage|stress/i.test(value));
  const pests = [...concepts].filter((value) => /insect|whitefly|thrips|mite|pest/i.test(value));
  const parts = [...new Set(observations.flatMap((item) => /leaf|curl|vein/i.test(item.concept) ? ["leaf"] : /root/i.test(item.concept) ? ["root"] : /fruit|pod/i.test(item.concept) ? ["fruit"] : []))];
  return {
    cropId: crop, symptoms, affectedPlantParts: parts, pestSightings: pests.length ? pests : undefined,
    location, confidenceByField: {
      ...(crop ? { cropId: 0.95 } : {}), symptoms: observations.length ? 0.9 : 0.2,
      ...(parts.length ? { affectedPlantParts: 0.85 } : {}), ...(pests.length ? { pestSightings: 0.9 } : {}),
    },
  };
}

export function normalizeHypotheses(crop: string, hypotheses: Hypothesis[]): Hypothesis[] {
  return hypotheses.map((hypothesis) => {
    const forCount = hypothesis.evidenceFor.length;
    const againstCount = hypothesis.evidenceAgainst.length;
    const confidenceBand = forCount >= 2 && againstCount === 0 ? "high" : forCount >= 1 ? "medium" : "low";
    const status = againstCount > forCount ? "weakened" : confidenceBand === "high" ? "supported" : "candidate";
    return HypothesisSchema.parse({
      ...hypothesis, label: hypothesis.name, supportingEvidenceIds: hypothesis.evidenceFor,
      contradictingEvidenceIds: hypothesis.evidenceAgainst, missingDiscriminators: hypothesis.missingEvidence,
      confidenceBand, status, confidenceScore: undefined,
    });
  });
}

const WORKING_DIFFERENTIAL_SIZE = 8;

/** A comparable key for near-duplicate detection: prefer the scientific name (a strong, unambiguous
 *  signal) and fall back to a normalized common name with filler words stripped, so "Whitefly
 *  infestation" and "Whitefly damage" collapse to the same key while distinct pests/diseases in the
 *  same category (e.g. "Aphid infestation" vs "Whitefly infestation") do not. */
function hypothesisDedupeKey(hypothesis: Hypothesis): string {
  if (hypothesis.scientificName?.trim()) return `sci:${hypothesis.scientificName.trim().toLowerCase()}`;
  const stripped = hypothesis.name
    .toLowerCase()
    .replace(/\b(infestation|infection|damage|disease|disorder|deficiency|injury|issue|problem|of|the|a|an)\b/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${hypothesis.category}:${stripped}`;
}

function hypothesisScore(hypothesis: Hypothesis): number {
  const bandBonus = hypothesis.confidenceBand === "high" ? 2 : hypothesis.confidenceBand === "medium" ? 1 : 0;
  return hypothesis.evidenceFor.length * 2 - hypothesis.evidenceAgainst.length + bandBonus;
}

/**
 * Post-processes a raw, possibly over-generated hypothesis list (DeepSeek has been observed to
 * return 10-18 hypotheses for one case vs. Gemini's typical 6-8 — see
 * docs/pilot-hardening.md, "DeepSeek Differential Quality") into a focused, presentable working
 * differential, without discarding anything: every hypothesis the model produced is returned,
 * just with `workingSet` set to false for ones outside the shortlist. Rejected hypotheses (per the
 * existing `status` field) are never marked into the working set even if the target size isn't
 * otherwise filled — an already-ruled-out cause has no business in a "still worth discussing" list.
 *
 * 1. Merge near-duplicates (same scientific name, or same category + near-identical common name)
 *    into a single survivor — the higher-scoring one, with the other's unique evidence merged in.
 *    Genuinely distinct causes in the same category (different pest, different disease) are never
 *    merged; the key is intentionally conservative (see hypothesisDedupeKey).
 * 2. Score each remaining hypothesis by evidence balance and confidence band.
 * 3. Select a working differential by category-diverse round-robin (highest-scoring hypothesis
 *    from each distinct category first, then the next-highest from each, ...) up to
 *    WORKING_DIFFERENTIAL_SIZE — this is what item 9 calls "evidence-driven category diversity":
 *    a hard top-N by score alone could fill all 8 slots with pest hypotheses while dropping every
 *    nutrient/environmental one, even if a nutrient hypothesis actually scored respectably.
 */
export function applyDifferentialQualityStage(hypotheses: Hypothesis[]): Hypothesis[] {
  const deduped = new Map<string, Hypothesis>();
  for (const hypothesis of hypotheses) {
    const key = hypothesisDedupeKey(hypothesis);
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, hypothesis);
      continue;
    }
    const [keep, merge] = hypothesisScore(hypothesis) > hypothesisScore(existing) ? [hypothesis, existing] : [existing, hypothesis];
    deduped.set(key, {
      ...keep,
      evidenceFor: [...new Set([...keep.evidenceFor, ...merge.evidenceFor])],
      evidenceAgainst: [...new Set([...keep.evidenceAgainst, ...merge.evidenceAgainst])],
      missingEvidence: [...new Set([...keep.missingEvidence, ...merge.missingEvidence])],
      supportingEvidenceIds: [...new Set([...keep.supportingEvidenceIds, ...merge.supportingEvidenceIds])],
      contradictingEvidenceIds: [...new Set([...keep.contradictingEvidenceIds, ...merge.contradictingEvidenceIds])],
      missingDiscriminators: [...new Set([...keep.missingDiscriminators, ...merge.missingDiscriminators])],
    });
  }
  const survivors = [...deduped.values()];

  const byCategory = new Map<string, Hypothesis[]>();
  for (const hypothesis of survivors) {
    const list = byCategory.get(hypothesis.category) ?? [];
    list.push(hypothesis);
    byCategory.set(hypothesis.category, list);
  }
  for (const list of byCategory.values()) list.sort((a, b) => hypothesisScore(b) - hypothesisScore(a));

  const workingIds = new Set<string>();
  const eligible = survivors.filter((h) => h.status !== "rejected");
  let round = 0;
  while (workingIds.size < Math.min(WORKING_DIFFERENTIAL_SIZE, eligible.length)) {
    let addedThisRound = false;
    for (const list of byCategory.values()) {
      if (workingIds.size >= WORKING_DIFFERENTIAL_SIZE) break;
      const candidate = list[round];
      if (candidate && candidate.status !== "rejected" && !workingIds.has(candidate.id)) {
        workingIds.add(candidate.id);
        addedThisRound = true;
      }
    }
    if (!addedThisRound) break;
    round += 1;
  }

  return survivors.map((h) => ({ ...h, workingSet: workingIds.has(h.id) }));
}

/** A stable digest of an observation set's substantive content (concept+value pairs, order-
 *  independent) — used to detect whether a turn's observations actually changed anything worth
 *  re-scoring. See docs/pilot-hardening.md, "Crop Optimization Benchmark". */
export function observationDigest(observations: Observation[]): string {
  return [...observations].map((o) => `${o.concept}=${o.value}`).sort().join("|");
}

export function questionIntent(question: { id?: string; text: string }): string {
  if (question.id) return question.id.toLowerCase().replace(/^q_/, "");
  const text = question.text.toLowerCase();
  if (/under|beneath|යට|கீழ்/.test(text) && /insect|pest|මැස්|பூச்சி/.test(text)) return "pests_under_leaves";
  if (/upward|downward|direction|උඩු|යටි|மேல்நோக்கி|கீழ்நோக்கி/.test(text)) return "curl_direction";
  return [...new Set(text.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((word) => word.length > 3))].sort().join("_");
}

export function caseRagQuery(crop: string, observation: CropObservationModel, hypotheses: Hypothesis[]): string {
  return [crop.replaceAll("_", " "), ...observation.symptoms, ...(observation.affectedPlantParts || []),
    ...(observation.pestSightings || []), observation.location, ...hypotheses.slice(0, 3).map((item) => item.label || item.name), "Sri Lanka management"]
    .filter(Boolean).join(" ").slice(0, 1_500);
}

export function determineCropResolution(
  crop: string | undefined,
  caseUnderstanding: number,
  hypotheses: Hypothesis[],
  evidenceCount: number,
): CropSessionStatus {
  if (!crop) return "UNRESOLVED";
  const high = hypotheses.filter((item) => item.confidenceBand === "high" && item.status === "supported");
  const competing = hypotheses.filter((item) => item.status !== "rejected" && item.confidenceBand !== "low");
  if (high.length === 1 && competing.length === 1 && evidenceCount > 0) return "RESOLVED";
  if (caseUnderstanding >= 0.8 && hypotheses.length > 0) return "PARTIALLY_RESOLVED";
  return "UNRESOLVED";
}
