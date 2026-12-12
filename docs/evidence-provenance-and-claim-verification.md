# Evidence scope and claim checks

Superseded for the current system by `docs/final-ai-agent-architecture.md`. This file records why two records cannot be fused.

`POST /api/ai/query` still uses the farmer tool loop. This note covers the check that stops two true fragments from becoming a third fact.

The failure this closes: `resolve_location` said Badulla is in Uva Province, and a Department of Agriculture page said tomato is unsuitable in the up-country wet zone. The model wrote that Badulla is in that zone. Neither record said that.

## Why the old check let it through

`groundAnswer` flattened every tool result into one string. A sentence survived when its words appeared somewhere in that string. "Badulla" was in the location record. "up-country wet zone" was in the tomato page. Topic overlap was treated as support.

The farmer check and the research check are the same function. `ClaimVerificationEngine.verifyClaims` calls `decideClaim` in `src/claims/atomic.ts`. It does not score token overlap. See `docs/atomic-claim-verification.md`.

## Evidence scope

Each tool result is split into units. Units are not merged.

| Tool | What the unit may support | Authority domain |
|---|---|---|
| `resolve_location` | Place name, district, province | geography |
| Price tools | Observed prices and comparisons | market_prices |
| `get_weather_data` | The weather observation in that result | weather |
| Archive or page block | Only the relations that block's own sentences state | cultivation, market_prices, weather, news, or retrieved_document, from the source name |

`resolve_location` dimensions are `location_identity` and `administrative_boundary`. It does not receive `agro_ecological_zone`. There is no Badulla-to-zone table.

A crop page that mentions a zone gets `crop_suitability`. It gets `agro_ecological_zone` only when that same text assigns a place to the zone (`is in`, `lies in`, `belongs to`, or a zone that `includes` a place).

## Claim kinds

`reviewSentence` classifies a sentence only when it states a relationship:

| Kind | Meaning |
|---|---|
| `DIRECT_FACT` | One unit states both sides. |
| `SUPPORTED_INFERENCE` | One deterministic result states the derived relation, such as coordinates inside a zone polygon. |
| `POSSIBLE_INTERPRETATION` | The sentence is conditional or says the mapping is missing. It is kept. |
| `UNSUPPORTED` | The relationship is not in any single unit. The sentence is removed. |

`CALCULATION` remains the price path: rupee figures still have to match a price tool. That check is unchanged.

## What is rejected

A relationship is unsupported when no single unit contains both sides and the scope that relation needs.

- Place in a zone, including "Badulla is in the up-country wet zone" and "Badulla has a cool climate" taken from a carrot note.
- Crop suitable or unsuitable for a named place, unless one cultivation record names both.
- "Rainfall caused the price increase", and "rainfall is a possible contributor", unless one record links rain and price.
- "The crop has leaf curl virus" from separate notes about curling and whiteflies. A confirming lab sentence in one record can support it.
- "Use imidacloprid" when the source recommended that product for a named crop and disease. The instruction has to keep the crop and the disease. A sentence that starts with "if" can stay.

A high `authorityScore` on a price row does not widen that row's domain. Price units stay `market_prices`.

## What is still allowed

- "Badulla is in Badulla District, Uva Province" when the location unit says that.
- "Tomato is unsuitable in the up-country wet zone" when that sentence is what the tomato page says, and the sentence does not place Badulla in the zone.
- "I do not have evidence that Badulla is in the up-country wet zone."
- "If your field is in the up-country wet zone, that tomato guidance would apply."
- A tool result whose `zoneRelation` string states that coordinates fall inside a zone. No such dataset is wired in production. The checker accepts the shape so a real polygon tool can be added without hardcoding Badulla.

There is no `resolve_agro_ecological_context` tool. Inventing Badulla's zone in code would repeat the failure.

## Token use

The model’s next turn receives `compactToolContent`. Block text is a sentence-bounded summary, stopped near 420 characters on a word boundary, and tagged with `scope` and `authorityDomains`. The server keeps the full tool result for the checker. Older tool messages are folded again before the next decision. See `docs/agent-token-efficiency.md`.

## Progress

When the draft contains a zone, cause, diagnosis, or treatment instruction, the verify step’s label is "Check whether each relationship is stated by one record". Other drafts still use "Check the answer against the records". The step runs. It is not a checklist item marked complete in advance.

## Tests

`tests/unit/claim_provenance.test.ts` covers the fused Badulla zone, a supported coordinate-in-zone result, price causality, diagnosis, treatment, climate leakage, authority domain, and the compact block. The earlier farmer-agent tests still pass.

## Remaining limits

Drafts are split into clauses and each clause is checked against one unit. A fused sentence no longer passes just because its words are scattered across records. A paraphrase that uses different content words than the record is rejected. Conditional sentences are kept. Details are in `docs/atomic-claim-verification.md`.
