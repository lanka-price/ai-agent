# Final AI agent architecture

`POST /api/ai/query` is the public ask path. It runs `handleFarmerQuery` in `src/graphs/farmer/runtime.ts`. The keyword planner in `src/graphs/root/planner.ts` is not on this path.

## What actually runs

```text
mobile / HTTP
    |
    v
Express  /api/ai/query
    |
    +-- exact current price --> get_current_price --> price or clarification
    |
    +-- anything else
          |
          capability filter (which schemas are visible)
          |
          model tool loop
            choose tool -> server executes -> compact result -> choose again
          |
          evidence units stay on the server
          |
          draft is split into claims
          |
          each claim is checked against one record at a time
          |
          answer + report blocks
```

An exact question such as "What is today's tomato price in Dambulla?" does not call a model. Ambiguous crop or market names return `type: "clarification"` with tappable options. Other questions call the configured model with the tools for that question. The model picks the next tool after it has seen the previous result. `decideToolCounts` in tests records that.

Screen context is sent as "what was on screen." It is used only when the question says this, that, or it. A Tomato/Dambulla card does not become the subject of a Badulla cultivation question.

## Tools

Visible groups are `MARKET`, `WEATHER`, `CROP`, `RESEARCH`, `DOCUMENT`, `IMAGE`, and `LEARNING`. The filter chooses schemas, not the order of calls.

| Tool | Group | Returns |
|---|---|---|
| `get_current_price`, `get_price_history`, `compare_markets`, `compare_periods`, `get_market_statistics`, `get_data_coverage` | MARKET | Observed database rows |
| `get_weather_data` | WEATHER | A weather observation, or `UNAVAILABLE` |
| `resolve_location` | RESEARCH | Name, district, province, centroid, source. No crop list and no agro-zone |
| `get_crop_guidance`, `get_crop_calendar`, `search_rag` | RESEARCH | Archive blocks, or `NO_DATA` |
| `discover_sources` | RESEARCH | Titles and URLs only |
| `inspect_source` | RESEARCH | Ranked blocks from one HTML page. Not the raw page |
| `inspect_document` | DOCUMENT | PDF pages and detected table rows, with page numbers |
| `discover_images` | IMAGE | Image URL, caption, and source page from an official result |
| `investigate_crop_problem` | CROP | The crop graph's next question, or a short summary |
| `get_agriculture_lesson_evidence` | LEARNING | Archive blocks for the topic asked. No stored chilli lesson |

Admin, ingestion, raw SQL, and open HTTP fetch are not in this catalog. `inspect_source` and `inspect_document` refuse URLs the source policy rejects, and the fetch engine blocks private addresses.

HTML is cleaned, split into heading, paragraph, list, and table blocks, and ranked for the query. The model receives the selected blocks. PDF text is extracted with `pdfjs-dist`. A PDF with no text layer returns `NO_DATA`. OCR is not configured.

`discover_images` searches, opens allowed pages, and keeps `<img>` tags that are not logos or icons. The result says an image is not a diagnosis.

## Evidence and claims

Each tool result is stored in full on the execution record. The next model turn receives `compactToolContent`: sentence-bounded text stopped near 240 characters, plus scope and authority. Older tool messages are folded to the place, the direction, and up to two summaries. The latest round stays intact.

Successful archive searches are cached in process for 10 minutes. Misses are not cached. Page fetches use the fetch engine cache.

`decideClaim` checks one record when more than one record is available. A claim is supported only when one record covers its content words, has the same polarity, and has a compatible scope. A place-plus-zone claim is not checked against a record scoped only to an administrative boundary. A price row plus a rain row does not support "rain caused the price." Symptoms do not confirm a virus. A treatment instruction has to keep the crop and disease named in the source. "Not suitable" against "recommended" is `CONTRADICTED`, not a generic miss.

The structured one-record result is `SUPPORTED`, `CONTRADICTED`, or `NOT_ENOUGH_EVIDENCE`. There is no second model call for entailment. A paraphrase that uses different content words than the record ("wet highland belt" for "up-country wet zone") stays unsupported. Treating those phrases as synonyms would join two records.

Prices, dates, and markets are checked against the price record with no model.

Research, market, and root graphs call the same engine. Token-overlap scoring is not on the request path.

## Response

The phone receives the existing response types: `price`, `comparison`, `trend`, `research`, `answer`, `question`, `error`, `clarification`, and `composite_answer`. An `answer` also carries `report` blocks built from the tool records: text, metric, table, evidence, image, and warning. The model does not emit markup. The Ask screen renders those blocks, and clarification options submit the chosen label as the next question.

SSE events follow the nodes that run: `agent.started`, `tool.started`, `tool.completed`, `verification.started`, `verification.completed`, `answer.completed`.

## Tokens and providers

Measured on DeepSeek `deepseek-flash`. Character splits are estimates. Provider `input_tokens` are exact.

| Trace | Input | Output | Model calls |
|---|---:|---:|---:|
| Badulla before compaction | 18,730 | 441 | 4 |
| Badulla after schema filter, live 2026-12-12 00:43 UTC | 11,358 | 458 | 4 |
| Badulla after shorter blocks, live 2026-12-12 00:57 UTC | 10,741 | 452 | 4 |
| Exact tomato price | 0 | 0 | 0 |

The first model call is about 1,500 tokens of prompt plus the research and weather schemas. Later calls resend the conversation, so five tool calls still land near 10,700 input tokens. That is below 18,730. It is above the 8,000 target, because the model still chooses several archive and discovery calls and each call resends the thread. Cutting the thread further would hide the latest evidence from the model.

Gemini free-tier quota stays exhausted. One failed probe is recorded and not retried. The process does not switch providers. `maxRetries` is 0.

Budgets: 6 iterations, 8 tool calls, 2 web searches, 3 page reads, 6 evidence blocks, 45 seconds. A budget stop returns the verified partial answer.

## Security

Public `/api/ai/query` accepts an optional JWT and rejects an invalid one. Crop sessions use their own token. MCP and ingestion are not on the farmer tool list. Scraped pages are data. Their text is not executed.

Observed `price` rows are not rewritten by this agent. No production schema change is included.

## Tests

`tests/unit/atomic_claims.test.ts` covers more than 100 claim rows, including paraphrase, contradiction, negation, causality, treatment qualifiers, and Sinhala and Tamil. `tests/unit/farmer_agent.test.ts` covers the price fast path, screen context, adaptive tool choice, and the removed canned answers. `tests/unit/documents_images_report.test.ts` covers image filtering and report blocks.

## Known limits

Weather stays unavailable until a weather provider is configured. The agent says so.

There is no agro-ecological polygon dataset. `resolve_location` does not assign a zone. A future tool may return `zoneRelation` on one record; the checker already accepts that shape.

OCR is not available for scanned PDFs.

Image discovery only returns images already published on fetched pages. It does not generate pictures.

One-record matching rejects a true paraphrase that shares no content words with the record. That is the boundary that keeps two records from being fused.
