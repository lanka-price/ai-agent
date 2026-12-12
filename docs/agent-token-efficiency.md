# Agent token use

Superseded for the current system by `docs/final-ai-agent-architecture.md`. The measurements below are the baseline the final note compares against.

Measured locally on 12 Dec 2026 from the farmer prompt, the Zod tool schemas, and the previous DeepSeek trace. Character counts divided by 4 are estimates. Provider `input_tokens` are exact when the API returns them. The graph records both on `output.turns`.

## Where the 18,730 input tokens came from

The Badulla probe before this change used four model calls and every tool schema:

| Piece | Characters | Estimate |
|---|---:|---:|
| System prompt, once | 1,897 | 475 tokens |
| All 15 tool schemas as Zod JSON, once | 6,854 | 1,714 tokens |
| Four turns, prompt plus schemas only | | 8,756 tokens |
| Remainder of the 18,730 provider total | | about 10,000 tokens |

The remainder is the user message, assistant tool calls, and tool results resent on later turns. Archive blocks were up to 500 characters each, and three archive tools could return on one question. The old compact cut a block at 280 characters even mid-sentence.

Tool descriptions were not the bulk. Shortening them moved the description-level schema count from 3,687 to 3,424 characters. The Zod JSON for all tools is 6,854 characters.

## What changed

Visible tools follow the question. This chooses schemas, not call order. The model still picks the next tool after each result.

| Question | Groups | Zod characters |
|---|---|---:|
| All tools | every group | 6,854 |
| "I live in Badulla. What vegetables should I grow?" | RESEARCH, WEATHER | 2,789 |
| "What is today's tomato price in Dambulla?" | RESEARCH, MARKET | 5,648 |

Four Badulla turns of prompt plus the narrower schemas are about 4,688 estimated tokens before history and results, against about 8,756 before.

Older tool messages are folded to status, tool name, and up to two sentence-bounded summaries once a later assistant turn exists. The latest tool round stays intact so the model can read it. `semanticSummary` keeps whole sentences and stops near 420 characters on a word boundary.

Successful archive searches are cached in process for 10 minutes. A miss is not cached. The prompt tells the model not to run a second archive search for the same question after one search returned blocks.

`output.turns` records, per model call: operation, provider input and output tokens when present, and estimated system, tool-schema, history, and tool-result tokens.

## Targets

These are planning figures from the split above, not pass/fail gates.

| Task | Input-token goal |
|---|---|
| Direct price | no model call |
| Location and cultivation when the archive is enough | under 6,000 if one or two turns suffice |
| Small web follow-up | under 10,000 |
| The previous Badulla trace | 18,730, the number this change is measured against |

A local DeepSeek probe of the same question used 10,439 input tokens. The live VM request after deploy of `5885195`, restarted at 2026-12-12 00:43:33 UTC, used 11,358 input tokens and 458 output tokens. Tools were `resolve_location`, `get_crop_guidance`, `get_crop_calendar`, `search_rag`, and `discover_sources`. The answer was "Badulla is in Badulla District, Uva Province" and asked for a zone rather than assigning one. The limitation said a relationship was removed because no single record states it. It did not quote a tomato price. The same restart's tomato price request used 0 model tokens and returned Rs 615/kg on 2026-12-10 from HARTI.

Turn 1 of the local probe used 1,532 provider input tokens. The local estimate for that turn was 475 system + 432 description-schema + 49 history. The gap is the Zod JSON the provider counts, about 700 tokens for the RESEARCH and WEATHER tools, plus message framing. Gemini returned quota exhausted and was not retried.

The estimate columns on `output.turns` are character counts divided by 4. They are smaller than the provider total because they do not include the provider's schema wrapper. The provider total is the number to compare.
