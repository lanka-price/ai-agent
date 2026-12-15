# Lanka Price end-to-end test report

15 December 2026. Net timings are individual wall-clock samples, including HTTP overhead. Live SSH and API evidence came from `140.245.241.28`. This round used Node 22.22.0 locally from an isolated temporary directory.

| Case | Verdict | Evidence |
| --- | --- | --- |
| A. Tomato today, Dambulla | END_TO_END_VERIFIED for dated last-known price | HTTP 200 in 5.47s, `req_705ca98b`. HARTI 11 Dec wholesale Rs 615/kg, low 580 and high 650, matched Supabase row 2663801. The service logged zero model decisions. Freshness was `LAST_KNOWN` because no same-day value was returned. |
| B. Big Onion unusualness, Narahenpita | BROKEN on public Ask sample | Client deadline at about 75.6s. Deployed tool invoked directly gave CBSL retail Rs 400/kg for 10 Dec, median 240 across 100 earlier same-month observations, 90th percentile and `historically_high`. The direct tool sample establishes analytics availability. |
| C. Nadu Rice year comparison, Narahenpita | BROKEN on public Ask sample | HTTP 500 at 55.90s, `b298dbb1-c3fe-4f4c-9823-da143c7bcfb7`. Journal recorded provider connection error. The deployed year-comparison tool independently returned CBSL retail averages of Rs 230/kg across 8 observations and Rs 230.71/kg across 7 prior observations, a change of −0.31%. The results matched the queried rows. |
| D. Welimada cultivation in Singlish | BROKEN on public Ask sample | HTTP 500 at 61.35s, `756b8464-ccd5-4849-9dde-34fc33f38dd8`. Journal recorded provider connection error. |
| E. Carrot follow-up | BROKEN for acceptance | HTTP 200 in 65.31s, `req_a62d0f16`. Returned a generic evidence limitation in English. The preceding Welimada request failed, so retained location was not established. Local test passes for remembered location. |
| F. Weather follow-up | BROKEN for acceptance, weather provider LIVE_VM_VERIFIED | HTTP 200 in 9.39s, `req_36cca8e3`. It called `get_weather_data` but the answer displayed a generic limitation instead of an observation. A separate VM invocation for Welimada returned an OpenWeatherMap observation and one evidence reference. The failing preceding turns also prevented a clean session-continuity check. |
| G. Chilli leaf curl in Singlish | BROKEN on public Ask sample | HTTP 500 in 10.15s, `c4bebd31-7d6e-4b9d-bc27-6f99e4d72762`. Journal recorded provider connection error. |
| H. Tamil cultivation | Partial LIVE_VM_VERIFIED | HTTP 200 in 55.30s, `req_96df8151`, `language=ta`. Location, crop guidance, source discovery and crop calendar were invoked, with 16 evidence entries reported. The Tamil answer reported a generic evidence limitation. Useful localized cultivation advice remains unverified. |
| I. Irrelevant-source resistance | UNIT_TESTED | Isolated labeled candidates exclude unrelated official pages, including government frameworks and unrelated regional material, even when a simulated judge promotes them. |
| J. Controlled provider failure | UNIT_TESTED | Transport and quota failures use typed unavailability. One attempted transport call and no duplicate model call in the controlled structured-output test. Exact price still returned with provider construction forced to fail. An isolated HTTP test also returned 503 with `MODEL_UNAVAILABLE` and a request ID. These results cover local repairs. |

## Additional integration checks

- Public SSE yielded a 200 event stream with a connection event followed by agent start, task progress, tool start and completion. The paired exact query succeeded as `req_41f2500d`. Expo preflight returned 204. These exercise the HTTP transport used by mobile. A native app session was outside the available verification.
- DeepSeek gave schema-valid structured output from the VM in 2.61 seconds. The separately selected Google model smoke command hit its 40-second deadline without a result. No OpenAI credential was configured on the VM.
- VM health and A prove the production Data API path was operational. Successful read-only catalog, observation and source-document queries independently confirmed data. Source counts in an answer are reported counts, not relevance metrics.
- Two disjoint focused agent runs passed 45 tests across seven files. The mobile product suite passed all 9. Agent, mobile and admin TypeScript checks passed. Wide test invocations exceeded their time budgets. Live write-path tests for production crop sessions, assisted ingestion, and updates to canonical records were excluded. The broad initial baseline was stopped before relying on any result because its integration tests share the configured environment and some exercise writes.

## Retrieval and document verification

- A real query for the DOA HORDI Tomato cultivation guide embedded and retrieved four chunks. The exact guide ranked third behind generic ministry pages. This is a single live relevance sample.
- A separate read-only search with a stored HORDI embedding returned four chunks with both lexical and vector scores and fused scores from 0.02964 to 0.03252.
- A stored HARTI PDF downloaded from Supabase and parsed into 38 pages. Extraction supplied text for 37 pages and rejected the remaining page's low-confidence OCR. The check exercised stored-object retrieval and page extraction with no ingestion write.
