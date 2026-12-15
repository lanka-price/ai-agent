# Lanka Price AI agent audit

15 December 2026. [Live test report](lanka-price-end-to-end-test-report.md)

## Request and evidence flow

`POST /api/ai/query` parses the mobile payload, resolves card IDs through repository catalogs, then calls `handleFarmerQuery` and the LangGraph compiled by `runFarmerAgent`. The parallel root graph in `src/graphs/root` is not the live Ask entry point. Crop start and research have their own graph runners.

| Path | Nodes and control | Evidence |
| --- | --- | --- |
| Exact price | Prepare → deterministic price tool → compose | LIVE_VM_VERIFIED. Request `req_705ca98b` logged `get_current_price`, zero decision calls, zero model tokens and `exact_price_resolved`. The node sequence is established by source and the isolated runtime regression. |
| Model-assisted Ask | Prepare → capabilities → model → tool execution and further decisions → verification → compose | LIVE_VM_VERIFIED for an observed successful Tamil request, with degraded results for several other prompts. The production logs give decisions, tool names, token counts and stop reasons. The detailed per-request production node list remains unavailable. |
| Crop start and resume | Crop graph, evidence and questions, durable Supabase checkpoint, HMAC-bound resume token | IMPLEMENTED. Full live start/resume deliberately excluded because the workflow persists session records. |
| Dedicated research | Discovery and query planning, fetch/extraction of eligible sources, evidence, synthesis and verification | IMPLEMENTED. Some research tools were observed through Ask. Dedicated live end-to-end verification remains partial. |

`FarmerUnderstandingSchema` supports multilingual task, location, crop, time and language hints. The runtime applies price-card context to price intent, carries recognized conversational focus in memory by session ID, and uses retrieval needs and evidence scope to gate excerpts. Prices are resolved from trusted catalog IDs or aliases. Conversation continuity across a restart or another worker is unverified and the Ask focus store is process-local.

Tools produce typed envelopes with evidence references. Deterministic price claims use the observed dataset. Research and explanatory answers use scoped evidence, atomic verification, entailment, relevance filtering and answer-quality rules. The retrieval layer can report missing evidence. Exact observation, supporting context, suspected cause and confirmed cause are represented differently in source. Coverage of causal and geographic relevance beyond the sampled cases remains partial.

RAG uses Supabase pgvector in the configured system, with source, commodity, market and trust-related filters available in code. Search discovery can add fetched documents from the web. The deployed `search_document_chunks_hybrid` RPC returned lexical, vector and fused scores for four HORDI Tomato chunks using a stored embedding. Independently, a real query embedded and retrieved through the application produced four chunks, with the HORDI Tomato guide ranked third behind broader ministry content. The repository SQL implements reciprocal-rank fusion. The result shows a relevance gap even though hybrid retrieval is operational. Local ranking fixtures test rejection of unrelated otherwise-authoritative evidence. Production precision, recall and the effect of indexed-document staleness were not measured.

Ask model calls use bounded graph budgets, tool-context compaction and a provider budget. SSE delivers live task progress through nginx. Tamil and Carrot requests stopped at `budget_exhausted` after two model decisions and four tool calls. Recorded agent wall times were about 51.8 and 60.8 seconds and measured usage was 4,393 and 4,224 model tokens respectively. A graph budget check between steps cannot interrupt every upstream operation already in flight.
