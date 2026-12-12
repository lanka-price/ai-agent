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

An exact question such as "What is today's tomato price in Dambulla?" does not call a model. Ambiguous crop or market names return `type: "clarification"` with tappable options. For other requests the configured structured provider reads the original message and returns validated task, language, place, crop, time and information needs. Singlish answers use Sinhala. The graph filters tool schemas and lets each tool result inform the model's next call. Tests assert node and edge traces, termination reasons, and how many tool results each decision saw.

Screen context describes the open price card. Explicit crop and market mentions take priority, and a referenced card can resolve a price question. Cultivation and weather turns use their own place, with conversation context available for follow-ups.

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
| `inspect_document` | DOCUMENT | PDF pages and detected table rows, with page numbers. Text layer first. OCR only on pages with too little text |
| `discover_images` | IMAGE | Image URL, caption, and source page from an official result |
| `investigate_crop_problem` | CROP | The crop graph's next question, or a short summary |
| `get_agriculture_lesson_evidence` | LEARNING | Archive blocks for the topic asked. No stored chilli lesson |

Admin, ingestion, raw SQL, and open HTTP fetch are not in this catalog. `inspect_source` and `inspect_document` refuse URLs the source policy rejects, and the fetch engine blocks private addresses.

HTML is cleaned, split into heading, paragraph, list, and table blocks, and ranked for the query. The model receives the selected blocks. PDF text is extracted with `pdfjs-dist`. A page with at least 40 letters stays `extractionMethod: "text"` and is not sent to OCR. A thinner page is rendered with `pdftoppm` and read with Tesseract.js. English is tried first unless the farmer's language is Sinhala or Tamil. If that pass produces text but the confidence is under 45, one alternate-language pass runs. Text under 45 confidence is dropped, not guessed. A scanned table is returned only when the word boxes share a column count and the confidence is at least 75. Otherwise the page carries `TABLE_EXTRACTION_UNCERTAIN` and no cells. OCR pages keep the page number, `extractionMethod: "ocr"`, and the confidence. A low-confidence page adds a limitation on the answer.

`discover_images` searches, opens allowed pages, and keeps `<img>` tags that are not logos or icons. The result says an image is not a diagnosis.

## Evidence and claims

Each tool result is stored in full on the execution record. The next model turn receives `compactToolContent`: sentence-bounded text stopped near 240 characters, plus scope and authority. Older tool messages are folded to the place, the direction, and up to two summaries. The latest round stays intact.

Successful archive searches are cached in process for 10 minutes. Misses are not cached. Page fetches use the fetch engine cache.

Retrieval uses a separate objective built from the interpreted question and any resolved district. The place and task relevance checks run before selected excerpts reach the agent, with optional model reranking of eligible evidence. Farmer-facing evidence is capped at three excerpts, and source links and PDF page numbers are separate fields.

`decideClaim` checks one record when more than one record is available. A claim is supported only when one record covers its content words, has the same polarity, and has a compatible scope. A place-plus-zone claim is not checked against a record scoped only to an administrative boundary. A price row plus a rain row does not support "rain caused the price." Symptoms do not confirm a virus. A treatment instruction has to keep the crop and disease named in the source. "Not suitable" against "recommended" is `CONTRADICTED`, not a generic miss.

The structured one-record result is `SUPPORTED`, `CONTRADICTED`, or `NOT_ENOUGH_EVIDENCE`. Prices, dates, districts, and provinces are decided there and do not call another model.

When that check is `NOT_ENOUGH_EVIDENCE` and the claim is not a number, a date, or an administrative identity, `verifySemanticClaim` in `src/claims/semantic.ts` may run. Its signature takes one `EvidenceUnit`. An array throws `SEMANTIC_VERIFIER_ONE_RECORD`. Qualifier rules run first, with no model: a dropped crop or disease, a removed condition, an added place, a zone word the record does not contain, a cause the record does not state, and a reversed negation. Only a remaining same-record paraphrase calls DeepSeek, with thinking disabled, for JSON `ENTAILED`, `CONTRADICTED`, or `NOT_ENTAILED`. The result is cached by claim text, evidence text, and verifier version `same-record-v1`. At most four model checks run per answer. Those tokens are logged as `semantic` and are not folded into the agent loop total. Gemini is not used for this check.

A live DeepSeek check on 2026-12-12 returned `ENTAILED` for "Tomato is not suitable in the wet highland zone" against "Tomato is unsuitable for the up-country wet zone", and `ENTAILED` for a closer Sinhala sentence and a closer Tamil sentence of that same fact. "Use Product X on crops" against "Product X may be used for tomato blight" stayed `NOT_ENTAILED` with no model call. "Badulla is in the up-country wet zone" against a location record plus a separate zone record still fails, and the semantic function is not given both texts.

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
| Badulla agent loop after this cleanup, live 2026-12-12 01:27 UTC | 7,400 | 384 | 4 |
| Same Badulla answer, same-record semantic checks | 1,044 | 72 | 4 checks, 1 cache hit |
| Exact tomato price, same deploy | 0 | 0 | 0 |

The agent loop for that Badulla question used 7,400 input tokens. The semantic checks are extra and logged separately, so the total input is 8,444. The answer named Badulla District and Uva Province, did not assign a zone, did not quote the tomato price, and did not list a Maha or Yala crop set. Tools were `resolve_location`, `get_crop_guidance`, `get_crop_calendar`, and `discover_sources`.

Gemini free-tier quota stays exhausted. A probe on 2026-12-12 returned HTTP 429 `RESOURCE_EXHAUSTED` and was not retried. The process does not switch providers. `maxRetries` is 0. Production remains `MODEL_PROVIDER=deepseek`.

`get_weather_data` reads `WEATHER_PROVIDER` and `WEATHER_API_KEY`. Neither is set on the server. The tool stays `UNAVAILABLE`. The observation mapper fills only finite readings the provider returned (`temperatureC`, `rainfallMm`, `humidityPct`, `condition`, `source`). It does not invent rainfall. Setting those two variables to WeatherAPI enables the existing provider without a code change.

Budgets: 6 iterations, 8 tool calls, 2 web searches, 3 page reads, 6 evidence blocks, 45 seconds. A budget stop returns the verified partial answer.

## Security

Public `/api/ai/query` accepts an optional JWT and rejects an invalid one. Crop sessions use their own token. MCP and ingestion are not on the farmer tool list. Scraped pages are data. Their text is not executed.

Observed `price` rows are not rewritten by this agent. No production schema change is included.

## Price dataset audit

The September production inspection recorded 809,599 rows. The current configured Supabase Data API returned 505,264 rows via an exact, read-only count. The December integration test records the quarantine of 242,130 HARTI rows with a synthetic signature while official PDFs await re-parsing. That documented quarantine explains part of the difference between the two snapshots. The remaining net change has not been reconciled against a migration or ingestion ledger.

## Tests

`tests/unit/atomic_claims.test.ts` covers more than 100 claim rows, including paraphrase, contradiction, negation, causality, treatment qualifiers, and Sinhala and Tamil. `tests/unit/semantic_entailment.test.ts` covers a same-record paraphrase, a reversed negation, a dropped crop and disease, a causal strengthening, a place moved onto a zone sentence, an array rejected by the semantic function, the cache, and Sinhala and Tamil wiring. `tests/unit/farmer_agent.test.ts` covers the price fast path, screen context, adaptive tool choice, and the removed canned answers. `tests/unit/documents_images_report.test.ts` covers image filtering and report blocks. `tests/unit/pdf_extractor.test.ts` checks that a text PDF is not OCR'd, that a blank page still fails, and that an image page is OCR'd without re-reading the text page.

## Known limits

Weather is `BLOCKED_EXTERNAL`. No `WEATHER_API_KEY` is configured. The agent says weather is unavailable.

Gemini is `BLOCKED_EXTERNAL`. The quota probe returned 429. DeepSeek answered the paraphrase checks.

Agro-ecological zones are `NOT_IMPLEMENTED` because an authoritative polygon file could not be obtained. Sri Lanka NSDI publishes layer "Agro Ecological Zones" (Agriculture MapServer layer 34, EPSG:4326), and on 2026-12-12 every query returned "Could not access any server machines." The Department of Agriculture download on the NRMC page is a JPEG map, not geometry. No town-to-zone table was added. `resolve_location` still returns name, district, province, and centroid only.

OCR is on for pages without a text layer. A real Department of Agriculture bottle-gourd leaflet (the PDF linked from the NAICC leaflets page, two scanned pages) was read on 2026-12-12. English OCR confidence was about 30 and was discarded. The Sinhala retry kept page 1 at confidence 69 and page 2 at confidence 80, both tagged `ocr`, with `TABLE_EXTRACTION_UNCERTAIN` and no invented cells. A line from page 1 was `SUPPORTED`. An invented 9000 ml dose was `NOT_ENOUGH_EVIDENCE`. Traineddata is downloaded into `.tessdata` on first use.

Image discovery only returns images already published on fetched pages. It does not generate pictures.

The semantic check does not run when the claim and the record share no content word of four letters or more. That keeps an unrelated sentence from spending a model call. Two records are still never compared together.
