-- Run after 80_price_series.sql has copied the rows and its comparison query returned 0 differing.
begin;
lock table public.price in share row exclusive mode;
do $$ begin
  if (select count(*) from public.price) <> (select count(*) from public.price_point) then
    raise exception 'price_point is not a full copy of price';
  end if;
end $$;

drop view public.historical_prices;
drop view public.v_clean_prices;
alter table public.price rename to price_old; -- dropped by 82_price_cleanup.sql once checked
alter publication supabase_realtime drop table public.price_old; -- nothing listens to it

-- id is built from series and day, so it is stable and needs no storage.
create view public.price with (security_invoker = true) as
select s.series_id::bigint * 100000 + (p.date - date '2000-01-01') as id,
       p.date, s.commodity_id, s.market_id,
       p.low_cents / 100::float8 as price_low,
       p.high_cents / 100::float8 as price_high,
       p.avg_cents / 100::float8 as price_avg,
       d.name as source_pdf, s.source_id, s.price_type, s.unit
from public.price_point p
join public.price_series s using (series_id)
left join public.price_document d using (doc_id);

create view public.historical_prices with (security_invoker = true) as
select p.id, p.date, p.commodity_id, c.name as commodity_name, c.category as commodity_category, p.unit,
       p.market_id, m.name as market_name, m.district, m.province, p.price_type,
       p.price_low, p.price_high, p.price_avg, p.source_id, p.source_pdf
from public.price p
join public.commodity c on c.id = p.commodity_id
join public.market m on m.id = p.market_id;

create view public.v_clean_prices with (security_invoker = true) as
select p.id, p.date, p.source_id, p.commodity_id, c.canonical_name as commodity_name, c.category,
       p.market_id, m.name as market_name, m.district, p.price_type, p.unit, p.price_low, p.price_high, p.price_avg
from public.price p
join public.commodity c on c.id = p.commodity_id
join public.market m on m.id = p.market_id
where c.quality_status = 'CLEAN' and p.price_avg > 0 and extract(isodow from p.date) <= 5;

create function public.price_view_write() returns trigger
language plpgsql set search_path = '' as $$
declare
  sid integer;
  did integer;
  new_unit text;
begin
  if tg_op = 'DELETE' then
    delete from public.price_point where series_id = old.id / 100000 and date = old.date;
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.date, new.commodity_id, new.market_id, new.source_id, new.price_type, new.unit)
     is distinct from (old.date, old.commodity_id, old.market_id, old.source_id, old.price_type, old.unit) then
    raise exception 'Only price and source_pdf can be updated; delete and insert to move an observation.';
  end if;

  new.source_id := coalesce(new.source_id, 'HARTI');
  new.price_type := coalesce(new.price_type, 'wholesale');
  new_unit := coalesce(new.unit, 'Rs/kg');
  -- One spelling per unit, so one crop never splits into two series.
  new.unit := case lower(new_unit) when 'rs./kg' then 'Rs/kg' when 'rs./each' then 'Rs/each'
                                   when 'rs./nut' then 'Rs/nut' when 'rs./ltr' then 'Rs/l' else new_unit end;

  select series_id into sid from public.price_series
  where commodity_id = new.commodity_id and market_id = new.market_id and price_type = new.price_type
    and source_id = new.source_id and unit = new.unit;
  if sid is null then
    insert into public.price_series (source_id, commodity_id, market_id, price_type, unit)
    values (new.source_id, new.commodity_id, new.market_id, new.price_type, new.unit)
    on conflict (commodity_id, market_id, price_type, source_id, unit) do update set unit = excluded.unit
    returning series_id into sid;
  end if;

  if new.source_pdf is not null then
    select doc_id into did from public.price_document where name = new.source_pdf;
    if did is null then
      insert into public.price_document (name) values (new.source_pdf)
      on conflict (name) do update set name = excluded.name
      returning doc_id into did;
    end if;
  end if;

  insert into public.price_point (series_id, date, avg_cents, low_cents, high_cents, doc_id)
  values (sid, new.date, round((new.price_avg * 100)::numeric), round((new.price_low * 100)::numeric),
          round((new.price_high * 100)::numeric), did)
  on conflict (series_id, date) do update
    set avg_cents = excluded.avg_cents, low_cents = excluded.low_cents,
        high_cents = excluded.high_cents, doc_id = excluded.doc_id;
  new.id := sid::bigint * 100000 + (new.date - date '2000-01-01');
  return new;
end $$;
revoke execute on function public.price_view_write() from public, anon, authenticated;
grant execute on function public.price_view_write() to service_role;

create trigger price_view_write instead of insert or update or delete on public.price
for each row execute function public.price_view_write();

revoke all on public.price, public.historical_prices, public.v_clean_prices from anon, authenticated;
grant select on public.price, public.historical_prices to anon, authenticated, service_role;
grant select on public.v_clean_prices to service_role;
grant insert, update, delete on public.price to service_role;

-- App home screen in one request: the latest day a market published, and the day before it.
create function public.market_board(p_market_id integer, p_price_type text default 'wholesale')
returns setof public.price
language sql stable set search_path = '' as $$
  with series as materialized (
    select series_id from public.price_series where market_id = p_market_id and price_type = p_price_type
  ), latest as materialized (
    select max(l.date) as date from series s,
      lateral (select date from public.price_point where series_id = s.series_id order by date desc limit 1) l
  ), previous as materialized (
    select max(l.date) as date from series s, latest,
      lateral (select date from public.price_point where series_id = s.series_id and date < latest.date
               order by date desc limit 1) l
  )
  select pr.* from public.price pr
  where pr.market_id = p_market_id and pr.price_type = p_price_type
    and pr.date in ((select date from latest), (select date from previous))
$$;

-- Markets with prices since a date, optionally for one crop or without some categories.
create function public.active_markets(p_since date, p_commodity_id integer default null, p_price_type text default 'wholesale')
returns table (market_id integer)
language sql stable set search_path = '' as $$
  select distinct s.market_id
  from public.price_series s join public.commodity c on c.id = s.commodity_id
  where s.price_type = p_price_type
    and (s.commodity_id = p_commodity_id or (p_commodity_id is null and coalesce(c.category, '') <> 'Fish'))
    and exists (select 1 from public.price_point p where p.series_id = s.series_id and p.date >= p_since)
$$;
revoke execute on function public.market_board(integer, text), public.active_markets(date, integer, text) from public;
grant execute on function public.market_board(integer, text), public.active_markets(date, integer, text)
  to anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
