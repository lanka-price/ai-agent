-- REVIEW-ONLY read models. Not applied by Codex.
-- Requires numeric shadow columns from 30_numeric_shadow_columns.sql.

create or replace view public.historical_prices
with (security_invoker = true, security_barrier = true)
as
select
  p.id,
  p.date,
  p.commodity_id,
  c.name as commodity_name,
  c.category as commodity_category,
  coalesce(p.unit, c.unit::varchar) as unit,
  p.market_id,
  m.name as market_name,
  m.district,
  m.province,
  p.price_type,
  p.price_low,
  p.price_high,
  p.price_avg,
  p.price_change_delta,
  p.previous_week_average,
  p.source_id,
  p.source_pdf,
  p.price_low_numeric,
  p.price_high_numeric,
  p.price_avg_numeric,
  p.price_change_delta_numeric,
  p.previous_week_average_numeric
from public.price p
join public.commodity c on c.id = p.commodity_id
join public.market m on m.id = p.market_id;

revoke all on table public.historical_prices from public;
grant select on table public.historical_prices to anon, authenticated;

create or replace view public.latest_price_by_source
with (security_invoker = true, security_barrier = true)
as
select distinct on (
  p.commodity_id, p.market_id, p.source_id, p.price_type, p.unit
)
  p.id,
  p.date,
  p.commodity_id,
  c.name as commodity_name,
  p.market_id,
  m.name as market_name,
  p.source_id,
  p.price_type,
  p.unit,
  p.price_low,
  p.price_high,
  p.price_avg,
  p.source_pdf
from public.price p
join public.commodity c on c.id = p.commodity_id
join public.market m on m.id = p.market_id
order by
  p.commodity_id, p.market_id, p.source_id, p.price_type, p.unit,
  p.date desc, p.id desc;

revoke all on table public.latest_price_by_source from public;
grant select on table public.latest_price_by_source to anon, authenticated;

create or replace view public.historical_price_monthly
with (security_invoker = true, security_barrier = true)
as
select
  date_trunc('month', p.date)::date as month,
  p.commodity_id,
  c.name as commodity_name,
  c.category as commodity_category,
  p.market_id,
  m.name as market_name,
  m.district,
  m.province,
  p.source_id,
  p.price_type,
  p.unit,
  count(*)::bigint as observation_count,
  round(avg(coalesce(p.price_avg_numeric, p.price_avg::numeric)), 2) as average_price,
  min(coalesce(p.price_low_numeric, p.price_low::numeric)) as min_price,
  max(coalesce(p.price_high_numeric, p.price_high::numeric)) as max_price
from public.price p
join public.commodity c on c.id = p.commodity_id
join public.market m on m.id = p.market_id
group by
  date_trunc('month', p.date)::date,
  p.commodity_id, c.name, c.category,
  p.market_id, m.name, m.district, m.province,
  p.source_id, p.price_type, p.unit;

revoke all on table public.historical_price_monthly from public;
grant select on table public.historical_price_monthly to anon, authenticated;

