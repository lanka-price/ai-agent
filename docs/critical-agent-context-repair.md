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
