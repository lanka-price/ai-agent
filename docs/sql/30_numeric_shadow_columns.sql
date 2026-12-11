-- REVIEW-ONLY additive numeric migration. Not applied by Codex.
-- Adds no defaults, rewrites no existing values, and removes no columns.

alter table public.price
  add column if not exists price_low_numeric numeric(14,2),
  add column if not exists price_high_numeric numeric(14,2),
  add column if not exists price_avg_numeric numeric(14,2),
  add column if not exists price_change_delta_numeric numeric(14,2),
  add column if not exists previous_week_average_numeric numeric(14,2);

create or replace function public.sync_price_numeric_shadow()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.price_low_numeric := case when new.price_low is null then null else round(new.price_low::numeric, 2) end;
  new.price_high_numeric := case when new.price_high is null then null else round(new.price_high::numeric, 2) end;
  new.price_avg_numeric := round(new.price_avg::numeric, 2);
  new.price_change_delta_numeric := case when new.price_change_delta is null then null else round(new.price_change_delta::numeric, 2) end;
  new.previous_week_average_numeric := case when new.previous_week_average is null then null else round(new.previous_week_average::numeric, 2) end;
  return new;
end;
$$;

revoke all on function public.sync_price_numeric_shadow() from public, anon, authenticated;
grant execute on function public.sync_price_numeric_shadow() to service_role;

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgname = 'price_sync_numeric_shadow'
      and tgrelid = 'public.price'::regclass
      and not tgisinternal
  ) then
    create trigger price_sync_numeric_shadow
    before insert or update of price_low, price_high, price_avg, price_change_delta, previous_week_average
    on public.price
    for each row execute function public.sync_price_numeric_shadow();
  end if;
end $$;

-- Backfill separately in bounded primary-key ranges. Repeat with explicit bounds,
-- monitoring duration and replication lag; do not run an unbounded UPDATE.
-- update public.price
-- set price_low_numeric = case when price_low is null then null else round(price_low::numeric, 2) end,
--     price_high_numeric = case when price_high is null then null else round(price_high::numeric, 2) end,
--     price_avg_numeric = round(price_avg::numeric, 2),
--     price_change_delta_numeric = case when price_change_delta is null then null else round(price_change_delta::numeric, 2) end,
--     previous_week_average_numeric = case when previous_week_average is null then null else round(previous_week_average::numeric, 2) end
-- where id > :last_completed_id
--   and id <= :batch_end_id
--   and price_avg_numeric is null;

-- After the complete backfill, verify before adding/validating constraints:
-- select count(*) from public.price where price_avg_numeric is null;
