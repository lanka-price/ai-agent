# Lanka Price LLM providers and tools audit

15 December 2026. [Production test evidence](lanka-price-end-to-end-test-report.md)

## Providers

| Provider | Status |
| --- | --- |
| DeepSeek | LIVE_VM_VERIFIED for a structured smoke call using the deployed code and config. The request completed in 2.61 seconds with schema-valid output. Production selected `deepseek-flash`. Several live Ask requests still failed with provider connection errors. |
| Google Gemini | A key was configured on the VM. See the direct smoke result in the acceptance report. Gemini also supplies embeddings in the default configuration. |
| OpenAI | IMPLEMENTED. The VM had no OpenAI key, so production provider testing was blocked. |
| Deterministic test provider | TESTED locally in isolated cases. It carries no production provider evidence. |

Structured output runs through provider-specific adapters with Zod validation. LangChain tool calling is used for Ask. Model usage is budgeted per provider, with quota detection and process-local counters. Public health only confirms presence of a credential. Provider time-to-first-token, median and tail throughput require a larger sample. The local transport repair maps provider connectivity failures to HTTP 503 without initiating a second model call at the next stage.

## Farmer tool catalog

| Tool | Function and verification |
| --- | --- |
| `get_current_price` | LIVE_VM_VERIFIED against price row 2663801 and service logs. |
| `get_price_history` | IMPLEMENTED with official rows, filters and bounded range. Live invocation not isolated. |
| `compare_markets` | IMPLEMENTED through price history and market comparison. Live invocation not isolated. |
| `compare_commodities` | IMPLEMENTED with compatible unit and market context. Live invocation not isolated. |
| `compare_periods` | LIVE_VM_VERIFIED using comparable CBSL Nadu Rice rows over the same December period in two years. |
| `get_market_statistics` | LIVE_VM_VERIFIED for Big Onion at Narahenpita with compatible CBSL retail series dimensions. |
| `get_data_coverage` | IMPLEMENTED with recorded window boundaries and coverage. Live invocation not isolated. |
| `get_weather_data` | LIVE_VM_VERIFIED against OpenWeatherMap for Welimada. The conversational answer remains degraded. |
| `resolve_location` | LIVE_VM_VERIFIED through Tamil Ask and a direct deployed tool call resolving Welimada to Badulla District, Uva Province. |
| `get_crop_guidance` | Invoked in live Tamil Ask. Retrieval quality remains partial. |
| `get_crop_calendar` | Invoked in live Tamil Ask. Structured month-by-crop coverage remains unverified. |
| `search_rag` | IMPLEMENTED using the persistent vector store. A real embedded query retrieved four chunks. The directly relevant HORDI Tomato guide ranked third. A separate RPC probe confirmed both vector and lexical scores in production. |
| `discover_sources` | Invoked in live Tamil Ask. Candidate discovery and final relevance are separate outcomes. |
| `inspect_source` | IMPLEMENTED via the fetcher and HTML parser. Live per-tool success not isolated. |
| `inspect_document` | IMPLEMENTED for PDF/page evidence and crawl provenance. Scheduled PDF persistence and direct object retrieval observed. The application extractor read a 38-page stored HARTI PDF. |
| `discover_images` | IMPLEMENTED for evidence links. No live invocation completed. |
| `investigate_crop_problem` | IMPLEMENTED for evidence-backed investigation. Live disease Ask failed on provider connectivity. |
| `get_agriculture_lesson_evidence` | IMPLEMENTED through the RAG retrieval family. No independent live invocation completed. |

The shared registry serves other graph/MCP paths and adds historical record search and combined database/RAG tools. Operator ingestion and audit helpers are separate from the Ask catalog. A catalog entry, route or available credential does not establish successful invocation.
