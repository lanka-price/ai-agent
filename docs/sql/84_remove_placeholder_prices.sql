-- Applied 2026-12-30. Everything removed here is in the full price backup taken the same day.

-- HARTI "retail": 60 series that repeat one price on all 2,111 days from 2015 to 2026.
delete from price_point p using price_series s
where s.series_id = p.series_id and s.source_id = 'HARTI' and s.price_type = 'retail'
  and (select count(distinct x.avg_cents) from price_point x where x.series_id = s.series_id) = 1;

-- Crop names that are PDF font codes or sentence fragments, and CBSL 2020-02-19 (columns shifted, PDF unreadable).
do $$
declare junk int[];
begin
  select array_agg(id) into junk from commodity
  where name like '%(Cid:%' or id between 405 and 407 or id between 409 and 421 or id between 423 and 425;
  delete from price_point p using price_series s
  where s.series_id = p.series_id
    and ((s.source_id = 'CBSL' and p.date = '2020-02-19') or s.commodity_id = any(junk));
  delete from price_series s where not exists (select 1 from price_point p where p.series_id = s.series_id);
  delete from commodity c where c.id = any(junk || array[403, 426])
    and not exists (select 1 from price_series s where s.commodity_id = c.id)
    and not exists (select 1 from forecast_predictions f where f.commodity_id = c.id)
    and not exists (select 1 from document_chunk_commodities f where f.commodity_id = c.id)
    and not exists (select 1 from prediction f where f.commodity_id = c.id);
end $$;
