# Database hardening recommendations

Status: design and review package only. None of the SQL in `docs/sql/` has been applied.

## Verified baseline

Read-only MCP and Data API checks confirm:

- `public.price`: 809,599 rows, 2015-06-22 through 2026-08-21.
- `public.historical_prices`: 809,599 rows.
- `public.forecast_predictions`: 2,793 rows.
- Sources represented in `price`: HARTI (551,356) and CBSL (258,243).
- Price types: wholesale (506,332) and retail (303,267).
- Units: `Rs/kg` (803,117) and `Rs/egg` (6,482).
- The natural observation key already has a unique constraint and no exact duplicate groups were found.
- The publishable key can read the intentionally public price resources under RLS.
- The server secret key is recognized but currently fails with `permission denied for schema public`. This is a grant problem, not an RLS-policy problem: PostgreSQL checks grants before RLS.

The complete observed schema and quality profile are in [database-reality.md](database-reality.md).

## Recommended decisions

### 1. Historical filtering

Keep `price` normalized and use `historical_prices` as the public read model. Do not copy the 809k rows into a second general-purpose table. Filter on integer foreign keys internally; resolve names to IDs once through `commodity` and `market`.

Use these stable semantics:

- `date` is the market observation date.
- `price_type`, `unit`, and `source_id` are mandatory query dimensions. Never average wholesale and retail, `Rs/kg` and `Rs/egg`, or HARTI and CBSL unless the caller explicitly requests cross-source aggregation.
- Treat `price_avg` as the canonical available value. `price_low` and `price_high` are optional bounds, not zeroes.
- Use `date DESC, id DESC` as the deterministic pagination order.

The market geography values need a separate, reviewed correction exercise. Do not filter province/district as if the current values are authoritative until the incorrect Colombo/Western assignments are fixed from a trusted reference.

### 2. Indexes

Existing indexes already cover date-only, commodity/date, market/date, price type/date, and a commodity/market/date path. Do not create duplicates of those indexes.

Two candidates address gaps:

1. A latest-observation covering index beginning with equality filters `(commodity_id, market_id, price_type, unit)` and ending with range/order fields `(date DESC, id DESC)`.
2. A global keyset-feed index on `(date DESC, id DESC)`.

An active-forecast partial index is also reasonable because forecast reads normally exclude superseded rows.

These are candidates, not automatic requirements. Run the preflight `EXPLAIN` statements, capture production-like plans, create one index at a time with `CONCURRENTLY`, then repeat the plans. Large covering indexes improve reads at the cost of storage, cache pressure, and ingestion writes.

### 3. Duplicate prevention

Retain the existing unique constraint:

```text
(source_id, date, commodity_id, market_id, price_type, unit)
```

This is a sound identity when one source publishes one observation per commodity, market, type, unit, and day. Ingestion should use atomic `INSERT ... ON CONFLICT` rather than check-then-insert.

Do not add price values to the identity key. A corrected price for the same observation should update the existing row with recorded lineage, not create a second identity merely because the number changed. A future additive audit table should retain before/after values when correction workflows are implemented.

### 4. Money types

`double precision` is unsuitable as the long-term source for exact currency arithmetic. Use `numeric(14,2)` for LKR values unless source evidence requires more than two decimal places. This range safely supports the observed domain while enforcing decimal arithmetic.

Do not alter the existing columns in place on an 809k-row production table. A type rewrite can lock and rewrite the table. Use nullable numeric shadow columns, dual-write new records, backfill in bounded primary-key batches, validate, switch readers, and only consider retiring float columns in a later separately approved release. The proposed SQL stops before any old column is removed.

### 5. Historical view

Keep the current columns compatible. Ensure the view is `security_invoker = true`, explicitly qualify every object, and revoke implicit `PUBLIC` access before granting `SELECT` only to `anon` and `authenticated`.

Append numeric shadow values rather than silently changing the types of existing columns. This allows clients to migrate safely.

Two additional read models are useful:

- `latest_price_by_source`: one deterministic latest row per commodity, market, source, price type, and unit.
- `historical_price_monthly`: bounded reporting grain that never mixes source, price type, or unit.

Do not add a materialized view until refresh ownership, staleness bounds, and concurrent refresh scheduling are specified.

### 6. Prediction tables

Do not merge or delete `prediction`. It is empty but may still be referenced by old clients. Treat `forecast_predictions` as the active model and document `prediction` as legacy.

Add the missing `forecast_predictions.source_id` foreign key only after an orphan preflight passes. Add it as `NOT VALID`, then validate in a controlled window. This preserves all rows and minimizes the strongest lock duration.

Create a compatibility view later only if a real consumer needs both formats. A union without a precise mapping between `model_date`, `forecast_date`, and `target_date` would hide semantic differences.

### 7. RLS and privileges

The source and ingestion tables are backend-only. Recommended posture:

- Enable RLS.
- Revoke every privilege from `PUBLIC`, `anon`, and `authenticated`.
- Do not create permissive end-user policies.
- Grant `service_role` only `SELECT`, `INSERT`, and `UPDATE` needed by ingestion; do not grant `DELETE`.
- Keep ingestion endpoints behind application authorization. A secret key bypasses RLS and must never reach a client.

The secret-key 403 indicates `service_role` currently lacks the necessary schema/table grants. The review SQL restores only explicit backend grants; it does not expose backend tables to public roles.

## Safe rollout order

1. Run `docs/sql/00_preflight_read_only.sql` and save the results.
2. Correct database connection credentials and verify Prisma with `prisma db pull --print`; do not overwrite the local schema automatically.
3. Test candidate queries with representative values and `EXPLAIN (ANALYZE, BUFFERS)`.
4. Run `10_candidate_indexes.sql` one statement at a time outside a transaction.
5. Run `20_backend_security.sql` during a controlled window and verify publishable-key denial plus backend-key access.
6. Run `30_numeric_shadow_columns.sql`. This adds columns and a trigger but does not backfill or remove anything.
7. Backfill numeric columns in small `id` ranges while watching locks, replication lag, and statement duration.
8. Run `40_read_views.sql` after shadow-column deployment.
9. Validate the forecast source FK only after its preflight reports zero orphans.
10. Update application readers, compare float and numeric results, and retain old columns until a later explicit retirement plan.

## Supabase JavaScript examples

Use the publishable key only for public, RLS-protected reads:

```ts
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_PUBLISHABLE_KEY!,
);

const { data, error } = await supabase
  .from("historical_prices")
  .select(`
    id,date,commodity_id,commodity_name,commodity_category,
    market_id,market_name,district,province,
    price_type,unit,price_low,price_high,price_avg,source_id,source_pdf
  `)
  .eq("commodity_id", 21)
  .eq("market_id", 1)
  .eq("price_type", "wholesale")
  .eq("unit", "Rs/kg")
  .gte("date", "2025-01-01")
  .lte("date", "2025-12-31")
  .order("date", { ascending: false })
  .order("id", { ascending: false })
  .limit(100);

if (error) throw error;
```

For deep pagination, use a validated `(date, id)` cursor rather than `range()`/OFFSET:

```ts
type PriceCursor = { date: string; id: string };

async function nextPricePage(cursor?: PriceCursor) {
  let query = supabase
    .from("historical_prices")
    .select("id,date,commodity_id,commodity_name,market_id,market_name,price_type,unit,price_avg,source_id")
    .eq("commodity_id", 21)
    .eq("market_id", 1)
    .eq("price_type", "wholesale")
    .eq("unit", "Rs/kg")
    .order("date", { ascending: false })
    .order("id", { ascending: false })
    .limit(101);

  if (cursor) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cursor.date) || !/^\d+$/.test(cursor.id)) {
      throw new Error("Invalid price cursor");
    }
    query = query.or(
      `date.lt.${cursor.date},and(date.eq.${cursor.date},id.lt.${cursor.id})`,
    );
  }

  const { data, error } = await query;
  if (error) throw error;

  const hasMore = data.length > 100;
  const rows = data.slice(0, 100);
  const last = rows.at(-1);
  return {
    rows,
    hasMore,
    nextCursor: hasMore && last ? { date: last.date, id: String(last.id) } : null,
  };
}
```

Monthly aggregation should preserve dimensions:

```ts
const { data, error } = await supabase
  .from("historical_price_monthly")
  .select("month,commodity_id,market_id,source_id,price_type,unit,observation_count,average_price,min_price,max_price")
  .eq("commodity_id", 21)
  .eq("market_id", 1)
  .eq("source_id", "HARTI")
  .eq("price_type", "wholesale")
  .order("month", { ascending: false })
  .limit(60);

if (error) throw error;
```

Server code may use `SUPABASE_SECRET_KEY`, but it must stay server-only and the application must authorize every caller before accessing backend tables.

## REST examples

Public filtered page:

```bash
curl --get "$SUPABASE_URL/rest/v1/historical_prices" \
  -H "apikey: $SUPABASE_PUBLISHABLE_KEY" \
  --data-urlencode "select=id,date,commodity_id,commodity_name,market_id,market_name,price_type,unit,price_avg,source_id" \
  --data-urlencode "commodity_id=eq.21" \
  --data-urlencode "market_id=eq.1" \
  --data-urlencode "price_type=eq.wholesale" \
  --data-urlencode "unit=eq.Rs/kg" \
  --data-urlencode "date=gte.2025-01-01" \
  --data-urlencode "order=date.desc,id.desc" \
  --data-urlencode "limit=100"
```

The secret key belongs only in an `apikey` header. It is not a JWT and should not be sent as an `Authorization: Bearer` token.

