-- Price storage split into three tables. One row per series and day (about 50 bytes) instead of one wide
-- row that repeated source, type, unit and file name 1.6 million times.
--
-- public.price and public.historical_prices stay available as views with the same column names, so readers
-- do not change. Writers INSERT into public.price without ON CONFLICT: the trigger replaces an existing
-- observation. (PostgREST upsert cannot target a view.)

create table public.price_series (
  series_id    integer generated always as identity primary key,
  source_id    text not null,
  commodity_id integer not null references public.commodity(id) on update cascade on delete restrict,
  market_id    integer not null references public.market(id) on update cascade on delete restrict,
  price_type   text not null,
  unit         text not null,
  unique (commodity_id, market_id, price_type, source_id, unit)
);
create index price_series_market_idx on public.price_series (market_id, price_type);

create table public.price_document (
  doc_id integer generated always as identity primary key,
  name   text not null unique
);

-- Amounts are whole cents: exact, and 4 bytes instead of 8.
create table public.price_point (
  series_id  integer not null references public.price_series(series_id) on delete restrict,
  date       date not null,
  avg_cents  integer not null check (avg_cents >= 0),
  low_cents  integer,
  high_cents integer,
  doc_id     integer references public.price_document(doc_id) on delete restrict,
  primary key (series_id, date),
  check ((low_cents is null) = (high_cents is null) and low_cents <= high_cents)
);

create index price_point_date_idx on public.price_point (date);

alter table public.price_series enable row level security;
alter table public.price_document enable row level security;
alter table public.price_point enable row level security;
create policy "Public can read price series" on public.price_series for select to anon, authenticated using (true);
create policy "Public can read price documents" on public.price_document for select to anon, authenticated using (true);
create policy "Public can read price points" on public.price_point for select to anon, authenticated using (true);
revoke all on public.price_series, public.price_document, public.price_point from anon, authenticated;
grant select on public.price_series, public.price_document, public.price_point to anon, authenticated;
grant select, insert, update, delete on public.price_series, public.price_document, public.price_point to service_role;

-- Copy. Run the price_point insert in commodity_id slices of about 200,000 rows (sorted by series, so one
-- crop's history sits together on disk), then ANALYZE.
insert into public.price_document (name) select distinct source_pdf from public.price where source_pdf is not null order by 1;
insert into public.price_series (source_id, commodity_id, market_id, price_type, unit)
select distinct source_id, commodity_id, market_id, price_type, case unit when 'Rs./kg' then 'Rs/kg' when 'Rs./Each' then 'Rs/each' when 'Rs./Nut' then 'Rs/nut' when 'Rs./Ltr' then 'Rs/l' else unit end
from public.price order by 2, 3, 4, 1, 5;
insert into public.price_point
select s.series_id, o.date, round((o.price_avg * 100)::numeric)::int, round((o.price_low * 100)::numeric)::int,
       round((o.price_high * 100)::numeric)::int, d.doc_id
from public.price o
left join public.price_series s on s.commodity_id = o.commodity_id and s.source_id = o.source_id
  and s.market_id = o.market_id and s.price_type = o.price_type and s.unit = case o.unit when 'Rs./kg' then 'Rs/kg' when 'Rs./Each' then 'Rs/each' when 'Rs./Nut' then 'Rs/nut' when 'Rs./Ltr' then 'Rs/l' else o.unit end
left join public.price_document d on d.name = o.source_pdf
order by 1, 2;
analyze public.price_series, public.price_document, public.price_point;

-- Comparison, also in slices. Must return 0 differing.
select count(*) as old_rows, count(*) filter (where p.series_id is null or d.name is distinct from o.source_pdf) as differing
from public.price o
left join public.price_series s on s.commodity_id = o.commodity_id and s.source_id = o.source_id
  and s.market_id = o.market_id and s.price_type = o.price_type and s.unit = case o.unit when 'Rs./kg' then 'Rs/kg' when 'Rs./Each' then 'Rs/each' when 'Rs./Nut' then 'Rs/nut' when 'Rs./Ltr' then 'Rs/l' else o.unit end
left join public.price_point p on p.series_id = s.series_id and p.date = o.date
  and p.avg_cents = round((o.price_avg * 100)::numeric)::int
  and p.low_cents is not distinct from round((o.price_low * 100)::numeric)::int
  and p.high_cents is not distinct from round((o.price_high * 100)::numeric)::int
left join public.price_document d on d.doc_id = p.doc_id;
