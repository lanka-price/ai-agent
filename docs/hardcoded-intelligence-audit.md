# Hardcoded intelligence audit

Audit date: 12 Dec 2026. Scope is the farmer ask path and the directories named in the cleanup request. `POST /api/ai/query` runs `src/graphs/farmer/`. `RootGraphOrchestrator` is not constructed by the HTTP handler.

Classifications:

- `VALID_INVARIANT` — a software rule. Prices, auth, budgets, SSRF, schemas.
- `TEST_FIXTURE` — used when `NODE_ENV=test`, not by the production provider.
- `STATIC_REFERENCE_DATA` — a maintained lookup that does not state an agricultural conclusion.
- `FAKE_INTELLIGENCE` — code that answered a farming question from a fixed rule.

| File | Function | What it hardcodes | Production impact | Classification | Action |
|---|---|---|---|---|---|
| `src/graphs/root/cultivation.ts` (deleted) | `PLACES`, `seasonName`, `cultivationGuidance` | Badulla and other towns to upcountry or low country, month to Maha or Yala, then a fixed crop paragraph (beans, carrot, cabbage, leeks, potato, beet, or chilli, brinjal, pumpkin, tomato, onion) | Was an answer generator. It is not on `POST /api/ai/query`. | `FAKE_INTELLIGENCE` | `DELETE` |
| `src/graphs/lesson/index.ts` | `LessonGraphRunner.run` | Previously ignored the requested crop and returned a chilli leaf-curl essay | The farmer path does not call it. The essay is gone. The method now says no fixed lesson is stored. | `FAKE_INTELLIGENCE` | `DELETE` (the crop text). The empty runner stays so an old import does not crash. |
| `src/graphs/root/planner.ts` | `analyzeMultiIntent`, `createTaskDag` | Keyword lists choose an intent and a task checklist. The cultivation early-return and the `lesson_step` "match place and season to crops" task were removed. | Not called by `/api/ai/query`. Still called by `RootGraphOrchestrator`, which older tests execute. It does not emit a crop list. | Keyword routing left on the legacy graph. The cultivation answer was `FAKE_INTELLIGENCE`. | Cultivation branch `DELETE`. The remaining router stays off the ask path. |
| `src/graphs/root/index.ts` | `understand_request`, `executePipeline` | Previously skipped the model for cultivation and returned `cultivationGuidance`, or called the chilli lesson for other learning intents. | Not the HTTP ask path. Those branches are removed. | `FAKE_INTELLIGENCE` | `DELETE` |
| `src/graphs/root/asks.ts` | ask splitting | Splits a sentence on keywords for the legacy planner | Not the ask path | Routing helper for the legacy graph | `KEEP` off the ask path |
| `src/graphs/research/planner.ts` | `classifyObjective` | `query.includes` chooses a research objective | Used by `POST /api/ai/research`, not by the farmer loop | Keyword routing, not a stated cause | `KEEP` on that endpoint. It is not the ask path. |
| `src/graphs/research/planner.ts` | diagnostic query | Previously searched `leaf curl virus thrips whitefly` for any diagnostic concept | That query assumed one disease and one vector | `FAKE_INTELLIGENCE` | `DELETE` that wording. The query is now a symptom search on doa.gov.lk and does not name a disease. |
| `src/tools/registry.ts` | `AgriToolRegistry.selectTool` | Scores tools by phrase overlap. One `bestFor` string is "leaf curl diagnosis". | Called from the legacy `executeSingleTask` only | Phrase routing | `KEEP` off the ask path. It does not return a diagnosis. |
| `src/models/provider.ts` | `DeterministicAgriModelProvider.generateHypotheses` | Chilli plus leaf curl maps to ChiLCV and whitefly | Loaded only when `NODE_ENV=test`. Production uses Gemini, DeepSeek, or OpenAI. | `TEST_FIXTURE` | `KEEP` |
| `src/graphs/farmer/locations.ts` | `GAZETTEER`, `resolvePlace` | District, province, town centroid, source string. No crop, no season, no agro-zone. | `resolve_location` returns this record | `STATIC_REFERENCE_DATA` | `KEEP` |
| `src/infrastructure/database/supabase/entity-resolution.ts` | `COMMODITY_ALIASES`, `MARKET_ALIASES` | Names and spellings that match a commodity or market row | Used to name a price lookup. It does not recommend a crop. | `STATIC_REFERENCE_DATA` | `KEEP` |
| `src/graphs/farmer/references.ts` | `isExplicitCurrentPrice` | A narrow gate: price words, a named crop or "this price", and none of the open-question words | Sends a direct price question to the database and skips the model | `VALID_INVARIANT` | `KEEP` |
| `src/graphs/farmer/verify.ts` | `groundAnswer` | Drops rupees, doses, rainfall, dates, and crop recommendations that are not in tool results. Adds an explicit unavailable line when weather is `UNAVAILABLE`. | This is a check, not an answer | `VALID_INVARIANT` | `KEEP` |
| `src/tools/weather/index.ts` | `getWeatherData` | Returns `PROVIDER_UNAVAILABLE` when no provider is configured. It does not invent rain. | Farmer tool maps that to `UNAVAILABLE` | `VALID_INVARIANT` | `KEEP` |
| `src/services/data_intelligence.ts` | price SQL | Observed rows only. `NO_VERIFIED_PRICE_MESSAGE` when there is no row. | Price answers | `VALID_INVARIANT` | `KEEP` |
| `src/graphs/market/index.ts` | trend and comparison | Percentages computed from recorded rows | Legacy market runner. The farmer tools call the same data service. | `VALID_INVARIANT` | `KEEP` |
| `src/search/fetch/engine.ts` | SSRF checks | Blocks private addresses | Page fetch | `VALID_INVARIANT` | `KEEP` |
| `src/ingestion/source-policy.ts` | `classifySourceUrl` | Allow and reject lists for fetched urls | `inspect_source` refuses `REJECTED` | `VALID_INVARIANT` | `KEEP` |
| `src/graphs/farmer/graph.ts` | budgets | Iteration, tool, web, fetch, and time limits | Stops the loop and says so | `VALID_INVARIANT` | `KEEP` |
| `src/graphs/crop/index.ts` | crop investigation | Differential is produced by the model with an interrupt for a question. No symptom-to-disease table in this file. | Reached only when the farmer model calls `investigate_crop_problem` | Model workflow | `KEEP` |

## What is not in the ask path

`SemanticTaskPlanner`, `createTaskDag`, `AgriToolRegistry.selectTool`, and `DynamicReplanner` are not imported by `src/graphs/farmer/` or by the query handler. A measured fast path remains: an explicit current-price question calls `get_current_price` and does not call a model.

The legacy keyword planner is still the control path of `RootGraphOrchestrator`. That class is what older unit tests construct. It is not what the phone calls.
