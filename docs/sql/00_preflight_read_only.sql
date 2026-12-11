-- READ-ONLY preflight. This file does not mutate schema or data.

select count(*) as price_rows, min(date) as earliest_date, max(date) as latest_date
from public.price;

select source_id, price_type, unit, count(*) as rows
from public.price
group by source_id, price_type, unit
order by source_id, price_type, unit;

select
  count(*) filter (where price_low is null) as missing_low,
  count(*) filter (where price_high is null) as missing_high,
  count(*) filter (where price_avg is null) as missing_average,
  count(*) filter (where price_low > price_high) as inverted_bounds,
  count(*) filter (
    where (price_low is not null and price_avg < price_low)
       or (price_high is not null and price_avg > price_high)
  ) as averages_outside_bounds
from public.price;

with duplicate_groups as (
  select source_id, date, commodity_id, market_id, price_type, unit, count(*) as rows
  from public.price
  group by source_id, date, commodity_id, market_id, price_type, unit
  having count(*) > 1
)
select count(*) as groups, coalesce(sum(rows - 1), 0) as excess_rows
from duplicate_groups;

select indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and tablename in ('price', 'commodity', 'market', 'forecast_predictions')
order by tablename, indexname;

select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
order by tablename, policyname;

select
  c.relname as view_name,
  c.reloptions,
  pg_get_viewdef(c.oid, true) as definition
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname = 'historical_prices';

select fp.source_id, count(*) as orphan_rows
from public.forecast_predictions fp
left join public.source_registry sr on sr.source_id = fp.source_id
where sr.source_id is null
group by fp.source_id;

-- Substitute representative IDs before running. EXPLAIN ANALYZE executes the SELECT.
explain (analyze, buffers, settings)
select p.id, p.date, p.price_low, p.price_high, p.price_avg, p.source_id, p.source_pdf
from public.price p
where p.commodity_id = 21
  and p.market_id = 1
  and p.price_type = 'wholesale'
  and p.unit = 'Rs/kg'
order by p.date desc, p.id desc
limit 100;

explain (analyze, buffers, settings)
select p.id, p.date, p.commodity_id, p.market_id, p.price_type, p.unit, p.price_avg
from public.price p
where (p.date, p.id) < (date '2026-01-01', 9223372036854775807::bigint)
order by p.date desc, p.id desc
limit 100;

