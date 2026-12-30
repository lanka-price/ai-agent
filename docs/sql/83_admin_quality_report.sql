-- Admin data-quality report: prices are read once, grouped by source and day, instead of five times.
create or replace function public.get_admin_data_quality_report()
returns jsonb language sql stable security definer set search_path = 'public' as $$
  with days as materialized (
    select s.source_id, p.date, count(*) as n,
      count(*) filter (where p.avg_cents <= 0) as invalid,
      count(*) filter (where p.low_cents > p.high_cents) as inverted,
      count(*) filter (where p.avg_cents > 5000000) as extreme
    from price_point p join price_series s using (series_id)
    group by 1, 2
  )
  select jsonb_build_object(
    'generatedAt', now(),
    'tableCounts', jsonb_build_object(
      'commodities', (select count(*) from commodity),
      'markets', (select count(*) from market),
      'prices', (select coalesce(sum(n), 0)::bigint from days),
      'forecasts', (select count(*) from forecast_predictions),
      'sourceDocuments', (select count(*) from source_documents),
      'documentChunks', (select count(*) from document_chunks),
      'ingestionRuns', (select count(*) from ingestion_runs),
      'ingestionErrors', (select count(*) from ingestion_errors),
      'scraperLogs', (select count(*) from scraper_logs)
    ),
    'freshnessBySource', coalesce((select jsonb_agg(row_to_json(t)) from (
      select source_id, min(date) as min_date, max(date) as max_date, sum(n)::bigint as total_rows,
        (current_date - max(date)) as days_behind
      from days group by source_id order by max_date desc
    ) t), '[]'::jsonb),
    'monthlyCoverage2026', coalesce((select jsonb_agg(row_to_json(t)) from (
      select source_id, to_char(date, 'YYYY-MM') as month, count(*) as days_with_data,
        sum(n)::bigint as price_rows, min(date) as first_day, max(date) as last_day
      from days where date >= '2026-01-01'
      group by source_id, to_char(date, 'YYYY-MM') order by month desc, source_id
    ) t), '[]'::jsonb),
    'priceAnomalies', (select jsonb_build_object(
      'invalidAvg', coalesce(sum(invalid), 0)::bigint,
      'invertedRange', coalesce(sum(inverted), 0)::bigint,
      'extremeOutlier', coalesce(sum(extreme), 0)::bigint,
      'futureDates', coalesce(sum(n) filter (where date > current_date), 0)::bigint) from days),
    'corruptedCommodities', coalesce((select jsonb_agg(row_to_json(t)) from (
      select c.id, c.name, c.category, (
        select count(*) from price_series s join price_point p using (series_id) where s.commodity_id = c.id
      ) as price_rows
      from commodity c
      where c.name ilike '%cid:%' or c.name ilike '%N.A.%' or c.name ~ E'\\n'
        or c.name ~ '[<>$_~`\\|]' or length(trim(c.name)) <= 2
      order by price_rows desc limit 30
    ) t), '[]'::jsonb),
    'recentIngestionRuns', coalesce((select jsonb_agg(row_to_json(t)) from (
      select run_id, source, mode, status, stage, started_at, finished_at, updated_at, error_code, error_message,
        chunks_created, embeddings_created, page_count, tables_extracted
      from ingestion_runs order by updated_at desc nulls last limit 20
    ) t), '[]'::jsonb),
    'recentIngestionErrors', coalesce((select jsonb_agg(row_to_json(t)) from (
      select error_id, run_id, source, document_url, stage, error_code, error_message, logged_at
      from ingestion_errors order by logged_at desc limit 20
    ) t), '[]'::jsonb),
    'recentScraperLogs', coalesce((select jsonb_agg(row_to_json(t)) from (
      select id, run_id, source, mode, target_date, status, documents_found, rows_extracted, rows_inserted,
        duplicates_skipped, duration_ms, error_message, log_lines, triggered_by, started_at, finished_at
      from scraper_logs order by started_at desc limit 25
    ) t), '[]'::jsonb)
  )
$$;
