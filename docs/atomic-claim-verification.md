# Atomic claim verification

Superseded for the current system by `docs/final-ai-agent-architecture.md`. The checker described here is still the one in `src/claims/atomic.ts`.

`POST /api/ai/query` still drafts an answer in the tool loop, then checks that draft before it is returned. The check is `verifyAtomicClaims` in `src/claims/atomic.ts`. The farmer wrapper is `groundAnswer` in `src/graphs/farmer/verify.ts`. The research, market, and root graphs call the same decisions through `ClaimVerificationEngine` in `src/claims/verifier.ts`.

## Pipeline

```text
draft
  -> split into sentences, then into clauses on and / but / because / so
  -> classify each clause
  -> match candidate evidence units
  -> decide SUPPORTED, CONTRADICTED, or NOT_ENOUGH_EVIDENCE
  -> keep a sentence only when every clause in it is supported
```

A sentence such as "Badulla is in Uva Province and tomato is unsuitable there because it is in the up-country wet zone" becomes separate claims. A province claim can stay. A zone claim and a "tomato is unsuitable in Badulla" claim are removed when no single unit states them. Supported clauses from that sentence are kept. The removed wording is not quoted back to the farmer.

## Tiers

Tier 1 does not call a model. A rupee claim is supported only when one price unit contains the number, the market, the date, and the crop. A hedge ("if", "I do not have evidence", "cannot confirm") is kept because it does not state the relationship as a fact.

Tier 2 checks one unit. The unit must contain the claim's content words, the same polarity, and a compatible scope. "Badulla belongs to Sri Lanka's Uva Province" is supported by "Badulla is in Badulla District, Uva Province." "Tomato is recommended in the up-country wet zone" is contradicted by "Tomato is not suitable for the up-country wet zone." "Badulla falls within the wet highland belt" is not enough, because that wording is not the same claim as the tomato page and the location record has no zone.

A place-plus-zone claim is not checked against a unit that only has `administrative_boundary`. A weather-only unit cannot support a price cause. A market-price unit cannot support a cause unless that same unit states the cause.

Tier 3 is not called. When tier 1 or 2 cannot find one unit that states the claim, the decision is already `NOT_ENOUGH_EVIDENCE`. Sending that claim to another model would spend tokens to repeat the abstention, or it could accept a paraphrase that joins two records. That call stays unwired.

## What each kind needs

| Kind | Support |
|---|---|
| Price figure | One price record with the number, crop, market, and date |
| Place in district or province | One location unit |
| Place in an agro-ecological zone | One unit with `agro_ecological_zone` |
| Cause | One unit that states the cause. A price row plus a rain row is not enough. "After" is not a cause. |
| Diagnosis | One unit that confirms the disease. Curling leaves and whiteflies are not a virus. |
| Treatment | The product, and the crop and disease named in the source. "All crops" is not enough. |
| Recommendation | The crop and the place or condition in one unit. "Grow carrot in Badulla" is not supported by a cool-conditions note plus a location record. |

Sinhala and Tamil are tokenized with letters and combining marks, so words stay whole. The same rules apply. The original sentence is what the farmer sees when it passes. It is not translated in order to check it.

## Legacy overlap verifier

`ClaimVerificationEngine.verifyClaims` no longer scores token overlap. It builds one evidence unit per research `claimText` and calls `decideClaim`. `SUPPORTED` stays supported. `CONTRADICTED` is `CONFLICTING`. `NOT_ENOUGH_EVIDENCE` is `UNSUPPORTED`. Research key findings include supported claims only. An injected "rainfall caused prices" claim is dropped unless one evidence sentence states that cause. Exact text that the root graph verifies against itself still matches.

## Tests

`tests/unit/atomic_claims.test.ts` has more than 50 claim/evidence rows: paraphrases that should pass, zone paraphrases that should fail, contradictions, negation, treatment qualifiers, and Sinhala and Tamil rows for location, cause, and diagnosis. `tests/unit/claim_provenance.test.ts`, `tests/unit/claim_verification.test.ts`, and `tests/unit/causality_hardening.test.ts` use the same engine.

## Remaining limits

The match is coverage of content words inside one unit, plus polarity and scope. It is not a trained entailment model. A supported fact written with different content words ("wet highland belt" for "up-country wet zone") is rejected. That is the safe side: the location record does not assign a zone, and treating those phrases as synonyms would recreate the fusion. A real zone dataset would be a `zoneRelation` on one tool result, which tier 1 already accepts.
