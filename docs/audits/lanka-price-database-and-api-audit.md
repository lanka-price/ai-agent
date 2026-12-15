# Lanka Price database, API and mobile integration audit

15 December 2026. [Acceptance cases](lanka-price-end-to-end-test-report.md)

## Database

Read-only requests from the local backend against configured Supabase established catalog and price connectivity. Server-role reads confirmed persistence in resource tables. No direct Postgres connection, schema change, or canonical price write was performed.

| Resource | Observed |
| --- | --- |
| Catalog | 433 commodities and 18 markets, estimated count requests |
| Observations | About 505,264 in `price`; about 100,351 in `v_clean_prices` |
| Forecasts | About 3,836 in `forecast_predictions` and 204 direction signals. Legacy `prediction` count was inconclusive. |
| Documents | About 87 source documents, 919 chunks, 470 ingest runs and 80 recorded ingest errors |
| News | About 32 articles, newest non-null publication timestamp 15 Dec 2026 |

Exact sample row 2663801 independently matched the API: Tomato 21, Dambulla 1, HARTI wholesale, 11 Dec 2026, Rs 615/kg, low 580, high 650. A newer HARTI observation exists somewhere in the database on 14 Dec. Freshness is market- and commodity-specific. Other live rows showed CBSL retail and wholesale at the same market on the same day, which must remain separate series. A read for both years confirmed CBSL Narahenpita retail Nadu Rice had eight comparable December 2026 rows and seven December 2025 rows over the first ten calendar days. Raw units used `Rs./kg` and `Rs/kg`; the Supabase repository uses equivalent-unit filtering. This audit did not establish overall uniqueness, missing-day rates or table-wide validity.

## API routes

| Route | Evidence |
| --- | --- |
| `GET /health` | Public 200; checks DB Data API and reports component status. |
| `POST /api/ai/query` | Verified live public 200 for exact price and one Tamil case, with failures on other model-dependent prompts. |
| `GET /api/ai/run/:runId/stream` | Live SSE 200 and a correlated exact-price completion event. |
| `POST /api/ai/vision/crop` | Implemented public route with request size cap and rate limit; no production image submitted. |
| `POST /api/ai/crop/start`, `POST /api/ai/crop/:sessionId/respond`, `GET /api/ai/session/:sessionId` | Implemented; production session persistence/resume untested in this read-only audit. |
| `POST /api/ai/research` | Implemented with public budget; completed end-to-end dedicated run unverified. |
| `POST /api/ingest/source`, `POST /mcp` | Without credentials, loopback returned 503 for ingestion (no ingestion key configured) and 401 for MCP. These paths have no explicit proxy to port 3100 in the observed nginx config. |
| `/api/inngest` | Public 502; direct loopback 200. |

With empty JSON, deployed loopback validation returned HTTP 400 for query, vision, crop start and research. Those probes stopped at validation.

The mobile client reads prices and news from Supabase and sends the original message, application language, card IDs, session ID and run ID to the Ask API. The app separately consumes structured answer, price, report, question and crop outputs. It renders price freshness and source and consumes progress events. Public preflight from `http://localhost:8081` returned 204 with the expected allow-origin header. Native rendering, slow-network cancellation and an APK/device session remain unverified.

Forecasts stay separate from recorded observations. Data quality in the admin dashboard and the exact role grants or RLS policy matrix were not verified against authenticated deployment identities. Static SQL review and successful Data API requests cannot establish that entire permission matrix.

The Next.js admin source includes price correction and scraper routes that use a server-role database client. No application authentication check was found in those admin route handlers or in repository middleware. No running admin deployment was identified on the Oracle VM, so exposure through another host or proxy remains unverified. This is a source-level access-control finding with high impact if an instance is reachable without a separate authentication layer.
