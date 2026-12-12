# Critical agent context and data-integrity repair

Verdict: **AGENT_REPAIR_VERIFIED_WITH_EXTERNAL_BLOCKERS**

The deployed agent on DeepSeek answers the open price card, keeps year and month comparisons on that series, and no longer retrieves the persistence fixture. Weather is still unconfigured, and the Gemini quota is still exhausted. Those two dependencies were not required for the acceptance questions below.

## What was wrong

A farmer looking at Big Onion, Narahenpita, Rs 400/kg, 2026-12-10 asked “මෙය අසාමාන්‍යද?”. The agent said it could not assume that card. The same happened for Nadu Rice and “පසුගිය වසරට සාපේක්ෂව මෙය කෙසේද?”. Both questions then searched documents and could surface a test PDF.

`screenContextApplies` treated Sinhala මේ as the pointer. මෙය is a different word, so the card was ignored. The tool list for those questions also omitted the market tools, so the model searched the document index. `compare_periods` compared the last N days with the previous N days, and the price tools were fixed to HARTI wholesale `Rs/kg`. The Narahenpita cards are CBSL retail, and older rows are stored as `Rs/kg` while the latest rows are `Rs./kg`. An empty history was then scored as percentile 0 and could be called unusual.

A production ingestion test had written `https://fixtures.lankaprice.invalid/official-weekly-bulletin.pdf` (“Lanka Price PDF persistence fixture”) into the document index. Two of those chunks were still active, and the source registry row was still approved. The price table was not part of that write.

The ask screen printed the stored unit after the rupee amount, so a row whose unit is `Rs./kg` read as `Rs 400/Rs./kg`.

## What changed

- Demonstratives මෙය, මේක, ඒක, එය, එක, this/that/it/these/those, and இது/அது/இந்த/அந்த attach the open card. Bare මේ does not, because it also means “this week”.
- A named crop or market in the question wins. A cultivation question does not inherit the card. “What about Colombo?” keeps the crop from the session and sets the market to the place the farmer named.
- Unusualness uses the same-month history for the resolved source, price type, and unit. At least 8 observations are required. Percentile 85 or higher is historically high, 15 or lower is historically low, and a thin history stays unclassified. `Rs/kg` and `Rs./kg` are read as one measure.
- Last year compares this month with the same month last year. Last month compares this month with the previous calendar month. The sentence the farmer sees is copied from those tool figures.
- A question with no crop, no market, and no card asks which crop and which market.
- Fixture hosts and the persistence-fixture title are rejected on write and dropped on search. The integration test now expects that rejection.
- Price sentences use `Rs. 400/kg`. The mobile price row and ask screen use the same measure once.

## Database

| Check | Result |
| --- | --- |
| `price` rows before the fixture change | 505264 |
| `price` rows after deploy | 505264 |
| Fixture source `src_eae696714e686535ebb1ff80dace` | `active` false, `ingestion_policy` REJECTED |
| Chunks of document `doc_2e2c91921f420fe3a79b3dc31d05b7ff1fc145b220ee4b0cf543856f736b` | 0 active, 50 inactive |

Reversal, if it were ever required, is to set those chunks active again and set that source active with policy APPROVED. That was not done. The official DMC file `essential_items.pdf` on `dmc.gov.lk` was left active. Price questions no longer fall through to it.

## Tests

`npx tsc --noEmit` passed for the agent and for `frontend/mobile`.

Vitest: `conversation_focus`, `farmer_agent`, `claim_provenance`, `documents_images_report` — 4 files, 34 tests, all passed.

## Deployed answers

Commit `efbae62` on `lanka-price/ai-agent` main. The Oracle service restarted, health returned HTTP 200, provider `deepseek` / `deepseek-flash`, weather `unavailable`. Public `POST /api/ai/query` on that process:

| Case | Request | Result |
| --- | --- | --- |
| A. Big Onion / Narahenpita / මෙය අසාමාන්‍යද? | `req_5f7ecc20` | Sinhala. Rs. 400/kg on 2026-12-10, CBSL retail. Median of 100 earlier December observations Rs. 240/kg, percentile 90, historically high. Tool `get_market_statistics`. |
| B. Nadu Rice / Narahenpita / last year | `req_e482be15` | This month Rs. 230/kg across 8 observations. Same month last year Rs. 230.71/kg across 7. Change −0.31%, about the same. Tool `compare_periods`. |
| F and C1. Today's tomato price in Dambulla | `req_98318add`, `req_05abc079` | CBSL wholesale Rs. 610/kg on 2026-12-10. Model tokens 0. |
| C2. Is it higher than last month? | `req_df60ebda` | Same session, still Tomato at Dambulla. This month Rs. 466.25/kg (8) against last month Rs. 482.25/kg (20), −3.32%, lower. Latest observation Rs. 610/kg. |
| C3. What about Colombo? | `req_17568c95` | Same session. Colombo is not a market in the price records. No Tomato price was invented. |
| H. Is this unusual? with no card | `req_dd691872` | Asked which crop and which market. No price tool ran. |

No response contained `fixtures.lankaprice.invalid`, the persistence-fixture title, or `essential_items.pdf`.

Local DeepSeek runs of the same build, before the push, also covered Tamil unusualness (`req_512619c0` locally: Big Onion, Rs. 400/kg, percentile 90), the Badulla cultivation question with the onion card open (`req_a0038386`: Badulla district and a request for the agro-ecological zone, no onion price), and “Which documents support this price?” (`req_29622d37`: CBSL dataset and price row 2629761, no fixture host).

## Tokens

Provider totals from the deployed journal. Semantic checks are extra and are listed separately.

| Request | Agent input / output | Semantic input / output |
| --- | --- | --- |
| A `req_5f7ecc20` | 5370 / 558 | 333 / 16 (1 call) |
| B `req_e482be15` | 5393 / 353 | 363 / 18 (1 call) |
| F `req_98318add` | 0 / 0 | none |
| C2 `req_df60ebda` | 5225 / 224 | 498 / 36 (2 calls) |
| C3 `req_17568c95` | 11457 / 545 | 0 / 0 |
| H `req_dd691872` | 2507 / 71 | none |

C3 spent more tokens because the model called several tools before the final sentence was taken from the price-tool result. The sentence itself stayed on Tomato and the unknown market.

## Mobile

`frontend/mobile` commit `aa73135` is on main. `tsc --noEmit` passed. The ask context line and the price row render `Rs.` once and the measure once (`/kg`). No phone or emulator was attached, so the screen was not clicked on a device. Expo web was not running. The Android workflow on main will build from `aa73135`.

## Still blocked outside this repair

- Weather: no provider credential. Health reports `weather: unavailable`. The agent does not invent rainfall.
- Gemini: the free-tier quota is exhausted. Production is DeepSeek. A local process with no `MODEL_PROVIDER` would select Gemini because that key is present, and that call returns 429. The acceptance run set `MODEL_PROVIDER=deepseek` for the local process and the VM already runs DeepSeek. There was no switch of the production provider.

The Keppetipola board still shows a short crop list because the HARTI vegetable parser keeps only pages 2–4 and an exact English name match. That scraper was diagnosed earlier and was not part of this repair.

## Singlish and retrieval relevance repair

Verdict: **SINGLISH_RELEVANCE_REPAIR_VERIFIED_WITH_EXTERNAL_BLOCKERS**

DeepSeek now sees the farmer's sentence unchanged, reads it as a cultivation question about Welimada, and answers in Sinhala or Tamil. The open Carrot/Keppetipola card does not become the subject. Irrelevant agriculture pages are dropped before the answer. The phone screen was not opened: no Android device or emulator was attached, and this build is not on the production service yet.

### Root causes

The Singlish sentence never matched the English grow/plant patterns, so the open-ended path only offered generic research tools and still treated the open price card as the thing being discussed. Search then ranked any official agriculture page. Authority was treated as relevance, so an Anuradhapura meeting, an interoperability framework, low-country paddy text, a university Crop Science page, and a Latin America FAO project could all surface for Welimada. The composer added the district sentence twice, pasted raw chunks into the chat, and the progress lines were the English tool names.

### What changed

The original message is sent to DeepSeek as written. A structured reading comes back first: language, task, place, crop, time, and the information need. Code checks that object. It does not translate Singlish with a word list. Singlish is answered in Sinhala. Tamil is answered in Tamil. A grow, disease, or weather question ignores the open price card. A follow-up such as "carrot hodada?" stays on the cultivation place from the session when the new message is not about price.

`resolve_location` runs with the place the model named. A one-letter slip such as Walimada resolves to Welimada only when exactly one gazetteer name is that close. Search text is rebuilt from the place, the district, and the information need. A chunk is kept only when it matches that place or district, or it is a Sri Lankan cultivation note that matches the need. A page about another district, or a foreign project that never mentions Sri Lanka or the place, is dropped even if the publisher is official. At most three evidence cards are built, each summary is 140 characters, and URLs are stripped. The location sentence is not added again as a report block. Progress for a Sinhala answer uses the Sinhala step lines.

No production document was deactivated. The price table was not written.

### Files

- `src/graphs/farmer/understanding.ts`, `relevance.ts`, `answer-quality.ts` (new)
- `src/graphs/farmer/runtime.ts`, `graph.ts`, `prompt.ts`, `production-tools.ts`, `report.ts`, `progress.ts`, `locations.ts`, `conversation.ts`, `references.ts`, `types.ts`
- `src/models/providers/base.ts`
- `tests/unit/retrieval_relevance.test.ts`, `tests/unit/documents_images_report.test.ts`
- `tests/model-integration/singlish-live.ts`, `singlish-followup.ts`, `singlish-tamil.ts`
- `frontend/mobile/src/screens/AskAboutPriceScreen.tsx` — evidence cards stay collapsed and the list stops at three

### Retrieval benchmark

Labeled fixture, code gate only. Two directly relevant notes (Welimada vegetables, Badulla planting calendar) and five irrelevant ones (Anuradhapura meeting, interoperability framework, low-country wet-zone paddy, Crop Science homepage, Venezuela / Latin America FAO project).

| Measure | Result |
| --- | --- |
| Precision@3 | 2/3 |
| Precision@5 | 2/5 |
| MRR | 1 |
| NDCG@3 | 1 |
| Precision of excerpts kept for the answer | 1 (only the two relevant notes) |

The live Welimada searches kept no chunk. The answer says the archive has no official guide for that place or district. That is the insufficient-evidence path. No Anuradhapura, framework, paddy, university, or Venezuela text remained in the answer.

### Real model trace

`MODEL_PROVIDER=deepseek`. No chain-of-thought. The Carrot / Keppetipola card was open for the cultivation turns.

| Case | Request | Reading | Tools | Answer |
| --- | --- | --- | --- | --- |
| Man welimada me kale hadanda Hoda monada | `req_10ae80a4` | singlish, cultivation, Welimada, card ignored | resolve_location, get_crop_guidance, get_weather_data | Sinhala. No official guide for Welimada or Badulla. Weather unavailable. No rainfall guess. 3905 / 768 tokens. |
| carrot hodada? (same session) | `req_a62f762a` | cultivation, Welimada, crop Carrot, card ignored | resolve_location, get_crop_guidance, get_weather_data | Sinhala. No official note on growing carrot in Welimada. The Keppetipola Rs. 575 price was not quoted. |
| weather eka balala kiyanna | `req_7f196330` | weather, Welimada | get_weather_data | Sinhala. Weather record unavailable. Welimada kept. |
| me price eka wedi da? (Big Onion, Narahenpita) | `req_10150f61` | price, card applies | get_current_price, get_market_statistics | Sinhala. Rs. 400/kg, median Rs. 240, percentile 90, historically high. |
| What is today's tomato price in Dambulla? | `req_dc71e7dd` | fast path, no understanding call | get_current_price | Rs. 610/kg, CBSL wholesale, 2026-12-10. Tokens 0 / 0. |
| වැලිමඩ මේ කාලේ වවන්න හොඳ මොනවාද? | `req_5b91ab53` | Sinhala, cultivation, Welimada, card ignored | resolve_location, get_crop_guidance, get_weather_data | Sinhala insufficient-evidence sentence. No English lead. No foreign project quote. |
| Welimada la ippo enna panna nalladhu? | `req_d52c8fdd` | read as singlish, cultivation, Welimada, card ignored | resolve_location, get_crop_guidance, get_weather_data | Sinhala, under the Singlish-to-Sinhala policy. Place and task were still Welimada cultivation. |
| Welimada-ல இப்போ என்ன பயிரிடலாம்? | `req_06f681bc` | Tamil, cultivation, Welimada, card ignored | resolve_location, get_crop_guidance, get_weather_data | Tamil insufficient-evidence sentence. Weather unavailable. |

An earlier Sinhala run (`req_279f3f4d`) still quoted a Venezuela FAO project. The place gate now rejects a foreign project that does not mention Sri Lanka or the named place. `req_5b91ab53` is the run after that gate.

`npx tsc --noEmit` passed. Vitest `retrieval_relevance`, `farmer_agent`, and `documents_images_report`: 20 tests passed. `resolvePlace("Walimada")` is Welimada and `resolvePlace("bdulla")` is Badulla.

### Mobile runtime

`adb devices` listed nothing. No emulator binary was available. The ask screen was not typed on a device, so there is no before or after screenshot.

The local ask screen shows the answer first. Evidence is a collapsed card (source and a short preview, tap to expand), and at most three of those cards render. That UI change is only in the working tree. The production agent is still the previous deploy, so a phone pointed at it does not run this repair yet.

### Remaining blockers

- No Android device or emulator, so the typed mobile scenario was not clicked.
- This repair is local. Production still serves the previous agent build.
- Weather has no credential. The agent says so and does not invent rain or temperature.
- The archive has no Welimada or Badulla cultivation guide that survives the relevance gate, so the cultivation answer cannot name a crop.
- Gemini's free-tier quota is exhausted. These runs used DeepSeek. Production is already DeepSeek.
- The HARTI vegetable parser gap is unchanged and was not part of this repair.
