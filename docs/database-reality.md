# Supabase Database Reality

Inspection date: 2026-09-09 (Asia/Colombo)

Project: `fqxzjycbkmsecrccugsi`

This report records read-only findings from the authenticated Supabase MCP server. No migration, DDL, DML, reset, truncate, delete, or seed command was executed against the project.

## Executive summary

The production data model does not match the repository's original Prisma schema. The live historical price source is:

```text
public.commodity (433 rows)
        │
        ├── public.price (809,599 rows)
        │
public.market (18 rows)
```

`public.price` contains 809,599 records from 2015-06-22 through 2026-08-21. It contains HARTI and CBSL observations, wholesale and retail records, and two units. Exact duplicate observations were not found under the database's natural observation key.

## Core tables

### `public.commodity`

| Column | Database type | Nullability / constraint |
|---|---|---|
| `id` | `integer` | primary key, sequence default |
| `name` | `text` | non-null, unique index |
| `category` | `text` | non-null |
| `unit` | `text` | nullable |

The table has 433 rows; 431 commodities are referenced by `public.price`.

### `public.market`

| Column | Database type | Nullability / constraint |
|---|---|---|
| `id` | `integer` | primary key, sequence default |
| `name` | `text` | non-null, unique index |
| `district` | `text` | nullable |
| `province` | `text` | nullable |

The 18 market names are Dambulla, Kandy, Marandagahamula, Meegoda, Norochchole, Pettah, Thambuththegama, Keppetipola, Nuwaraeliya, Peliyagoda, Narahenpita, Bandarawela, Veyangoda, Dematagoda, Wellawatte, Kirulapone, Nugegoda, and Grandpass.

### `public.price`

| Column | Database type | Nullable | Notes |
|---|---|---:|---|
| `id` | `bigint` | no | primary key, sequence default |
| `date` | `date` | no | market observation date |
| `commodity_id` | `integer` | no | FK to `commodity.id` |
| `market_id` | `integer` | no | FK to `market.id` |
| `price_low` | `double precision` | yes | lower reported price |
| `price_high` | `double precision` | yes | upper reported price |
| `price_avg` | `double precision` | no | canonical available price |
| `source_pdf` | `text` | yes in schema | populated for every current row |
| `source_id` | `varchar` | yes in schema | populated; default `HARTI` |
| `price_type` | `varchar` | yes in schema | populated; default `wholesale` |
| `unit` | `varchar` | yes in schema | populated; default `Rs/kg` |
| `price_change_delta` | `double precision` | yes | partially populated |
| `previous_week_average` | `double precision` | yes | effectively unpopulated |

Foreign keys use `ON UPDATE CASCADE ON DELETE RESTRICT`. A unique constraint protects `(source_id, date, commodity_id, market_id, price_type, unit)`.

## Scale and temporal coverage

| Metric | Value |
|---|---:|
| Exact price rows | 809,599 |
| Earliest observation | 2015-06-22 |
| Latest observation | 2026-08-21 |
| Referenced commodities | 431 |
| Referenced markets | 18 |
| Sources | 2 |
| Price types | 2 |
| Units | 2 |

High-volume commodities include Beans (53,886 rows), Brinjal (53,853), Cabbage (53,698), Carrot (53,482), Tomato (53,452), Pumpkin (53,406), Samba Rice (49,534), and Nadu Rice (49,518). Green Chilli has 9,296 rows.

## Sources, market types, and units

| Dimension | Value | Rows |
|---|---|---:|
| Source | HARTI | 551,356 |
| Source | CBSL | 258,243 |
| Price type | wholesale | 506,332 |
| Price type | retail | 303,267 |
| Unit | Rs/kg | 803,117 |
| Unit | Rs/egg | 6,482 |

Source provenance is present at row level through `source_id` and `source_pdf`. The schema does not separately represent observation, publication, and retrieval timestamps; it only stores the observation `date` and a source document/path field.

## Null and consistency profile

| Field | Null rows |
|---|---:|
| `price_low` | 153,360 |
| `price_high` | 153,360 |
| `price_avg` | 0 |
| `source_pdf` | 0 |
| `source_id` | 0 |
| `price_type` | 0 |
| `unit` | 0 |
| `price_change_delta` | 411,604 |
| `previous_week_average` | 809,598 |

No rows have `price_low > price_high`. No average is outside its available lower or upper bound. Grouping on the natural observation dimensions and price values found zero exact duplicate groups and zero excess duplicate rows.

Known semantic quality issues still require non-destructive normalization at the application boundary:

- Market geography is unreliable: Dambulla, Kandy, and several other markets are recorded as Colombo district / Western province; Bandarawela and others contain `Western` as both district and province.
- Commodity names can encode unit information that conflicts with `commodity.unit`; for example, `Apple (Imp) Rs./Each` was observed with `Rs/kg` metadata.
- `previous_week_average` is absent for all but one row and cannot be treated as a dependable historical feature.
- Missing low/high values are common and must not be interpreted as zero.
- The database uses floating-point columns for currency observations. The application should convert values to a decimal representation before arithmetic and expose the original stored values without silently rewriting history.

## Existing indexes

`public.price` currently has:

- primary key on `id`
- unique observation index on `(source_id, date, commodity_id, market_id, price_type, unit)`
- `(commodity_id, date)`
- `(commodity_id, date DESC)`
- `(market_id, date)`
- `(market_id, date DESC)`
- `(commodity_id, market_id, date, price_avg)`
- `(date DESC)`
- `(price_type, date DESC)`

There is overlap among the ascending/descending commodity-date and market-date indexes. No index change is justified until representative `EXPLAIN (ANALYZE, BUFFERS)` evidence is collected. In particular, no index was added during this inspection.

## Views and functions

`public.historical_prices` is the only public view. It joins `price`, `commodity`, and `market`, exposing names, geography, price fields, source, unit, and source PDF. Its inspected definition does not specify `security_invoker`; access behavior must be reviewed before it is used through the Data API.

No Lanka Price application function was found in `public`. The non-system routines returned by catalog inspection belong to Supabase-managed schemas such as `auth`, `storage`, `realtime`, `extensions`, `graphql_public`, and `pgbouncer`.

## RLS reality

RLS is enabled on `commodity`, `market`, `price`, `prediction`, `forecast_predictions`, `news_articles`, `learn_articles`, and `weather_data`. Eleven public policies were found, primarily unrestricted read policies for `anon` and/or `authenticated`. Some core tables contain duplicate-equivalent public-read policies.

RLS is disabled on these exposed `public` tables:

- `source_registry`
- `source_documents`
- `ingestion_runs`
- `ingestion_errors`

This is a security gap. It was not changed automatically because enabling RLS without the correct service and user policies would block ingestion or create a false sense of authorization.

## pgvector and RAG readiness

The `vector` extension is available on the platform at version 0.8.2 but is not installed in this database. Installed extensions are `pg_stat_statements`, `pgcrypto`, `plpgsql`, `supabase_vault`, and `uuid-ossp`.

No application vector column or document chunk table exists. `storage.buckets_vectors` and `storage.vector_indexes` are Supabase Storage infrastructure and are not substitutes for an application pgvector schema.

RAG therefore remains not implemented in the database. Enabling pgvector and adding document/chunk storage must be handled as an additive, reviewed migration after the real price data path is stable.

## Other application-facing tables

- `prediction`: empty
- `forecast_predictions`: empty
- `source_registry`: empty
- `source_documents`: empty
- `ingestion_runs`: empty
- `ingestion_errors`: empty
- `news_articles`: 6 rows
- `learn_articles`: 8 rows
- `weather_data`: 1 row

The single weather row is not evidence of a live weather provider and must not be presented as current without provider and timestamp validation.

## Prisma mismatch and safe mapping decision

The repository's original Prisma models (`Product`, `PriceRecord`, and related UUID-based models) are not the live schema. Running a migration from that schema would be unsafe because Prisma could attempt to create parallel structures or generate destructive reconciliation SQL.

The safe approach is:

1. Map local Prisma models to the existing `commodity`, `market`, and `price` tables using `@@map` and `@map`.
2. Preserve integer/bigint keys and existing field nullability.
3. Generate Prisma Client only; do not run migration or `db push`.
4. Use the pooled runtime URL for application queries and a session/direct URL only for introspection or future reviewed migrations.
5. Add new persistence structures later through additive migrations only.

## Connection finding

The repository now contains configured pooled and session-pooler URLs. DNS, TCP ports 5432/6543, and PostgreSQL TLS negotiation are reachable, but Prisma still returns `P1001` for both URLs. Supabase's Data API is independently reachable with the configured publishable key and returns the exact 809,599-row count. The database URL issue therefore remains a Prisma/Supavisor connection-configuration blocker rather than evidence that the project or dataset is unavailable. Credentials are intentionally not reproduced here.
