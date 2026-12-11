# Live ingestion schema inspection — 2026-09-10

Inspected read-only through the project-scoped Supabase MCP before preparing the RAG migration.

| Table | Rows | Primary key | Other constraints/indexes | RLS |
|---|---:|---|---|---|
| `source_registry` | 2 | `source_id` | none beyond PK | disabled |
| `source_documents` | 0 | `document_id` | unique `source_url`; FK `source_id -> source_registry.source_id` | disabled |
| `ingestion_runs` | 0 | `run_id` | none beyond PK | disabled |
| `ingestion_errors` | 0 | `error_id` | none beyond PK | disabled |

Only the `postgres` role had direct grants reported by `information_schema.role_table_grants`. No vector-related tables existed. The `vector` extension was available at version 0.8.2 but not installed.

The legacy registry already contained the `HARTI` and `CBSL` source records; the other three ingestion tables were empty. The additive design keeps every existing row and table, adds missing lifecycle columns, introduces immutable document revisions and persistent chunks, and enables RLS without public policies. Only `service_role` receives the minimum server-side grants required for ingestion/retrieval.

The production `price` table contained 809,599 rows during this inspection. The RAG migration does not alter it.

Post-migration verification retained exactly 809,599 price rows. A real Department of Agriculture ingestion then added one source, one document revision, and 22 active chunks; an identical retry was recorded as `SKIPPED_UNCHANGED`. One failed preflight run remains retained in `ingestion_errors` as durability evidence; no records were deleted.
