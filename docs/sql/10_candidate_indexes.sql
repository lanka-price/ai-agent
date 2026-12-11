-- REVIEW-ONLY candidate indexes. Not applied by Codex.
-- Run each CREATE INDEX CONCURRENTLY as its own statement outside a transaction.
-- Confirm disk headroom, query plans, and index overlap first.

set lock_timeout = '2s';
set statement_timeout = '0';

create index concurrently if not exists price_latest_filter_v1_idx
on public.price (commodity_id, market_id, price_type, unit, date desc, id desc)
include (price_low, price_high, price_avg, source_id, source_pdf);

create index concurrently if not exists price_cursor_v1_idx
on public.price (date desc, id desc)
include (commodity_id, market_id, price_type, unit, price_avg, source_id);

create index concurrently if not exists forecast_active_lookup_v1_idx
on public.forecast_predictions
  (commodity_id, market_id, source_id, target_date, horizon_day)
include (predicted_price_avg, reliability_class, model_version)
where status = 'ACTIVE';

-- Re-run the plans in 00_preflight_read_only.sql after each index.
-- If a candidate is unused after representative testing, remove only that new index:
-- drop index concurrently if exists public.price_latest_filter_v1_idx;
-- drop index concurrently if exists public.price_cursor_v1_idx;
-- drop index concurrently if exists public.forecast_active_lookup_v1_idx;

