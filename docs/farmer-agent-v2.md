# Farmer agent v2

Superseded for the current system by `docs/final-ai-agent-architecture.md`. This file is the history of the farmer loop.

`POST /api/ai/query` now runs the graph in `src/graphs/farmer/`. The older keyword planner in `src/graphs/root/planner.ts` is not on this path.

## Current-state baseline

Before this change the ask path did four scripted things:

1. `SemanticTaskPlanner.analyzeMultiIntent()` classified the sentence with keyword lists.
2. `createTaskDag()` attached a fixed checklist, including `lesson_step` and `synthesize`.
3. The checklist was marked complete when one function returned, whether or not those steps had run.
4. A harvest question was answered by `cultivationGuidance()`, a fixed paragraph, or by the price of the crop open on screen.

`LessonGraphRunner` no longer stores a chilli lesson. It tells the caller that no fixed lesson is kept. The farmer ask path does not call it. "Teach me carrot cultivation" is answered from retrieved evidence for that topic, or it says the archive had nothing.

## What is implemented

```text
START
  -> prepare_request
  -> execution gate
       |-- explicit current price --> deterministic_execute --> compose_response --> END
       |-- anything else -----------> select_capabilities --> agent
                                                              |-- tool calls --> execute_tools --> agent
                                                              |-- no tool call -> verify --> compose_response --> END
```

`deterministic_execute` runs only for a direct price question ("what is today's chilli price in Dambulla", or "what is this price?" while a card is open). It calls `get_current_price` and does not call a model. "Why", "high", "grow", "harvest", and symptom questions are not on this path.

`agent` calls the configured chat model with the tools in the selected groups. `execute_tools` runs the calls, appends the structured envelopes, and returns to `agent`. The model can call a different tool after it has seen a result. That is covered by `tests/unit/farmer_agent.test.ts`: when archive search returns `NO_DATA` the next call is `discover_sources`; when the same search returns a block, `discover_sources` is not called. The test records how many tool results were visible at each decision: `[0, 1, 2, 3, 4]`.

## Tool contract

Every tool returns:

```text
status: OK | NO_DATA | AMBIGUOUS | UNAVAILABLE | NEEDS_USER | ERROR
data, evidenceRefs, warnings, nextActions
meta.tool, meta.latencyMs
```

Tools the model can call: `get_current_price`, `get_price_history`, `compare_markets`, `compare_periods`, `get_market_statistics`, `get_data_coverage`, `get_weather_data`, `resolve_location`, `get_crop_guidance`, `get_crop_calendar`, `search_rag`, `discover_sources`, `inspect_source`, `investigate_crop_problem`, `get_agriculture_lesson_evidence`.

`resolve_location` returns a district, province, and town centroid from `src/graphs/farmer/locations.ts`, with the Survey Department named as the source. The record does not name a crop or a season. `get_crop_guidance` and `get_crop_calendar` search the same archive as `search_rag` and return evidence blocks. They do not convert the month into Maha or Yala, and they do not return a crop list.

`discover_sources` returns titles, urls, and scores. `inspect_source` fetches one url and returns ranked blocks. Raw HTML is not sent to the model. There is no SQL tool and no ingestion tool.

`investigate_crop_problem` starts the existing crop graph. If that graph asks a question, the farmer response is `type: "question"` and the loop stops. The unit test proves this handoff. The root graph has no `"curling" => crop` rule.

## Screen context

The open card is sent as "what the farmer was looking at". `screenContextApplies` is true only when the words point at it (`this`, `that`, `it`, and the Sinhala and Tamil equivalents).

- "What is this price?" with Tomato / Dambulla calls `get_current_price` for Tomato at Dambulla and does not call a model.
- "What vegetables grow well in Badulla?" with the same card does not call `get_current_price`. The prompt says `screenContextApplies: false`.

## Price, weather, and doses

Rupee amounts in a model answer must appear in a price-tool result. A date must appear in a tool result. A rainfall millimetre value requires a weather result with status `OK`. A dose such as `2 ml/L` must appear in retrieved evidence. A sentence that recommends a crop is kept only when that crop name appears in a tool result. A sentence that treats Maha or Yala as today's rain is removed when weather is not `OK`. If weather returned `UNAVAILABLE` and the draft never says so, the reply adds that weather is unavailable. Otherwise that sentence is removed. If a price sentence is removed and `get_current_price` returned a row, the reply uses the sentence built from that row.

Weather with no provider returns `UNAVAILABLE`. The model is told not to invent rainfall. The live Badulla answer said the weather service was unavailable.

## Research and evidence

`discover_sources` ranks with title overlap, the existing source-trust score, and a freshness boost only when the model sets `freshnessMatters`. `inspect_source` runs HTML through the existing cleaner, splits headings, paragraphs, lists, and tables, and keeps the blocks with lexical overlap with the query.

Measured on two fixtures (characters / 4):

| Page | Raw HTML | Clean text | Markdown of blocks | Selected blocks |
|---|---:|---:|---:|---:|
| Short page with a large menu and script | 2333 | 42 | 46 | 123 |
| Long page, query "carrot spacing", top 2 blocks | 1102 | 969 | 1024 | 77 |

On the short page, selected JSON is smaller than the raw HTML and larger than the already-cleaned text, because the useful text is one paragraph and the JSON keys cost more than that paragraph. On the long page, sending the two matching blocks costs 77 tokens against 969 for the cleaned page. Selection is the saving. Cleaning alone is the saving against raw HTML. Both are measured; neither is claimed as always smaller.

Tool-schema size, in characters, measured by the unit test on 12 Dec 2026: all 15 tools 3687, MARKET + RESEARCH only 2932. The catalog is small, so the live default sends every tool (`FARMER_CAPABILITY_FILTER` is off). Turning it on makes one extra model call whose only job is to pick groups. A unit test shows a tool outside the selected groups is rejected and the model sees that error.

## SSE

Each real tool call emits `tool.started` and `tool.completed`, and the `tasks` event the phone already reads. The goal text names the tool and the crop or place. Verification emits `verification.started`. There is no pre-written `lesson_step` / `synthesize` list that is ticked off together.

## Bounds

Defaults: 6 model turns, 8 tool calls, 2 web searches, 3 page fetches, 6 evidence blocks, 45 seconds. On the limit, the reply says it stopped and uses only the records already retrieved.

Gemini calls keep `maxRetries: 0`. A 429 does not start a retry loop. The in-process budget breaker still opens on a quota error.

## Providers

The loop uses `bindTools` on Gemini, DeepSeek, and OpenAI through `toolCallingModel()`. Production uses `MODEL_PROVIDER`. It does not fall through to another provider when that call fails.

Checked from this machine on 12 Dec 2026:

- Gemini (`gemini-3.6-flash`): the probe returned "The language model quota is exhausted." No retry storm.
- DeepSeek (`deepseek-flash`), called explicitly for the probe, not as a hidden fallback: the question "I live in Badulla. What vegetables should I grow?" with a Tomato / Dambulla card open. Tool trace: `get_agriculture_lesson_evidence`, `get_weather_data`, then `discover_sources`. Decisions saw 0, then 2, then 3 tool results. The answer said the archive had no local crop list and the weather service was unavailable. It did not quote a tomato price and it did not use the old canned season paragraph. 9695 input tokens, 356 output tokens, 6.2 seconds.
- OpenAI: no API key in this environment, so it was not called. The adapter is the same `bindTools` path as DeepSeek.

The VM `.env` had `MODEL_PROVIDER` unset, which selects Gemini whenever `GEMINI_API_KEY` is present. It is now set to `deepseek`, so the process that loads `.env` uses the provider that answered. That is an explicit setting, not a code fallback.

After deploy, `GET /health` reported `provider: deepseek`, `model: deepseek-flash`. Two live questions:

- "What is today's tomato price in Dambulla?" did not use the model. Response type `price`, 615 Rs/kg, date 2026-12-10, source HARTI, freshness `CURRENT_VERIFIED`. The same question for green chilli returned the latest row on file for that crop, dated 2017-09-18. The date is the row's date.
- "I live in Badulla. What vegetables should I grow?" with the Tomato / Dambulla card sent as context. Tools actually called: `get_agriculture_lesson_evidence`, `get_weather_data`. The answer said weather is unavailable and that a general tomato note from a Department of Agriculture page is not a Badulla crop list. It did not return the Dambulla tomato price and it did not return the old canned season paragraph.

## Deployment

GitHub Actions `.github/workflows/deploy.yml` builds on the runner and restarts `lankaprice-agent`. The live directory is not a git checkout. Do not run `tsc` there and do not print `.env`.

## Known limitations

- Weather is still unconfigured, so `get_weather_data` returns `UNAVAILABLE`.
- Web discovery depends on the existing DuckDuckGo HTML search. A thin or empty result is reported as no source, not filled in.
- The first model turn may call more than one tool before it has seen either result. Later turns see those results. The unit test forces the stricter one-tool-then-look sequence.
- `GET /api/ai/session/:id` still reads the old in-memory state map. This path no longer writes that map.
- The old keyword planner in `src/graphs/root/planner.ts` still classifies sentences for `RootGraphOrchestrator`. `POST /api/ai/query` does not construct that orchestrator. `cultivation.ts` has been deleted. The chilli lesson text has been removed from `src/graphs/lesson/index.ts`.
- Capability filtering is off by default. The measured schema is 3687 characters for every tool and 2932 for MARKET + RESEARCH. The extra selector call spends a scarce model request.

## Hardcoded answers removed

`src/graphs/root/cultivation.ts` is deleted. Changing a place list can no longer change a crop recommendation, because that function is gone. `resolve_location` returns district, province, and a town centroid. `get_crop_guidance` and `get_crop_calendar` return archive blocks or `NO_DATA`.

A sentence that names a crop as something to grow is dropped unless that crop appears in a tool result. Two runs with the same evidence and the same model script return the same text; the graph does not read the month. "Teach me carrot cultivation" is not routed to a stored chilli lesson. If `get_weather_data` is `UNAVAILABLE`, the reply says weather is unavailable, including when the draft claimed Maha rain.

Real model probe on 12 Dec 2026, after the canned paragraph was removed. Gemini still returns "The language model quota is exhausted." DeepSeek `deepseek-flash` was called explicitly.

Question: "I live in Badulla. What vegetables should I grow?" with a Tomato / Dambulla card open.

| | |
|---|---|
| Tools | `resolve_location`, `get_crop_guidance`, `get_crop_calendar`, `search_rag`, `discover_sources` |
| Tool results visible at each decision | 0, then 2, then 4, then 5 |
| Tokens | 20310 input, 522 output |
| Latency | 7.2 seconds |
| Answer | Named Badulla district and Uva province from the location tool. Said the archive does not support a crop list. Mentioned a Department of Agriculture tomato page that was actually retrieved, and said that page does not settle the field. Did not return beans, carrot, cabbage, leeks, potato, and beet. |

The second decision ran after two tool results were visible, and the third decision ran after four. That is the model choosing the next tools from results, not a script written in advance.

The model also described Badulla as up-country. That sentence joined the location record to a tomato-zone sentence. Neither record stated the join. The checker in `src/graphs/farmer/entailment.ts` now removes that class of sentence. See `docs/evidence-provenance-and-claim-verification.md`.

## Relationship checks

A relationship stays in the answer only when one tool result states both sides and its scope allows that kind of statement. The draft is split into clauses first, so a sentence that joins a true province fact to an unsupported zone does not survive as a whole. Location evidence supports district and province. It does not support an agro-ecological zone. A crop page that names a zone does not place the farmer's town in that zone. The same rule covers "rain caused the price", a disease conclusion from separate symptoms, and a bare spray instruction. Research and market graphs use the same decider. See `docs/atomic-claim-verification.md` and `docs/agent-token-efficiency.md`.

Statuses for this check:

| Item | Status |
|---|---|
| Scoped evidence units | IMPLEMENTED |
| Single-record relationship check | IMPLEMENTED |
| Provenance regression tests | TESTED |
| Real model trace | TESTED |
| Live Badulla query after deploy of `acf1a5f` | LIVE_VERIFIED |

Atomic claims and the narrower tool schemas are covered by `tests/unit/atomic_claims.test.ts`. Live `POST /api/ai/query` after the restart at 2026-12-12 00:43:33 UTC (`5885195`): health HTTP 200, weather unavailable, model `deepseek-flash`. Tomato price was type `price`, Rs 615/kg, 2026-12-10, HARTI, 0 model tokens. The Badulla question with commodity 21 and market 1 used `resolve_location`, `get_crop_guidance`, `get_crop_calendar`, `search_rag`, and `discover_sources`, 11,358 input tokens against 18,730 before. The answer stated Badulla District and Uva Province, did not assign an agro-ecological zone, and did not quote Rs 615.

Live `POST /api/ai/query` after the restart at 2026-12-12 00:17:10 UTC:

- Health HTTP 200, weather `unavailable`, model `deepseek-flash`.
- "What is today's tomato price in Dambulla?" returned type `price`, Rs 615/kg, date 2026-12-10, HARTI, `CURRENT_VERIFIED`. No model.
- "I live in Badulla. What vegetables should I grow?" with commodity 21 and market 1. Tools: `resolve_location`, `get_crop_guidance`, `get_crop_calendar`, `search_rag`, `discover_sources`. The answer states Badulla District, Uva Province, and says that record does not assign an agro-ecological zone or a crop. It does not classify Badulla as up-country wet zone and does not quote Rs 615. The response limitations include "A relationship was removed because no single record states it." The checker removed a fused sentence the model had drafted.

DeepSeek `deepseek-flash` probe on 12 Dec 2026, same Badulla question with the Tomato / Dambulla card. Gemini quota is still exhausted.

| | |
|---|---|
| Tools | `resolve_location`, `get_crop_guidance`, `get_crop_calendar`, `search_rag`, `discover_sources` |
| Tool results visible at each decision | 0, then 2, then 4, then 5 |
| Tokens | 18730 input, 441 output |
| Latency | 8.3 seconds |
| Answer | Badulla District, Uva Province, from the Survey Department list. Said that record does not assign an agro-ecological zone or a crop. Said the tomato page had no Badulla or zone link. Did not state that Badulla is in the up-country wet zone. Did not quote a tomato price. |

Statuses:

| Item | Status |
|---|---|
| Canned cultivation paragraph removed | IMPLEMENTED |
| Chilli lesson removed from the lesson runner | IMPLEMENTED |
| Location gazetteer with provenance, no crop list | IMPLEMENTED |
| Crop guidance and calendar return evidence blocks | IMPLEMENTED |
| Regression tests A–E | TESTED |
| Real model trace | TESTED |
| Live HTTP after deploy of `3b19a3f` | LIVE_VERIFIED |

Live `POST /api/ai/query` on the VM after the restart at 2026-12-12 00:06:13 UTC:

- Health HTTP 200, weather `unavailable`, model `deepseek-flash`.
- "What is today's tomato price in Dambulla?" returned type `price`, Rs 615/kg, date 2026-12-10, HARTI, `CURRENT_VERIFIED`. No model.
- "I live in Badulla. What vegetables should I grow?" with commodity 21 and market 1 in the body. `usedTools`: `resolve_location`, `get_crop_guidance`, `get_crop_calendar`, `search_rag`, `discover_sources`, `get_agriculture_lesson_evidence`. The answer named Badulla district and Uva province, said the archive has no Badulla vegetable list, refused to turn the month into Maha or Yala, and did not quote Rs 615. Evidence id `geo:badulla` is on the response.
