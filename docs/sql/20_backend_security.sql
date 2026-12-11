-- REVIEW-ONLY additive hardening. Not applied by Codex.
-- This intentionally creates no anon/authenticated policies on backend-only tables.

begin;

alter table public.source_registry enable row level security;
alter table public.source_documents enable row level security;
alter table public.ingestion_runs enable row level security;
alter table public.ingestion_errors enable row level security;

revoke all on table public.source_registry from public, anon, authenticated;
revoke all on table public.source_documents from public, anon, authenticated;
revoke all on table public.ingestion_runs from public, anon, authenticated;
revoke all on table public.ingestion_errors from public, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update on table public.source_registry to service_role;
grant select, insert, update on table public.source_documents to service_role;
grant select, insert, update on table public.ingestion_runs to service_role;
grant select, insert, update on table public.ingestion_errors to service_role;
grant usage, select on sequence public.ingestion_errors_error_id_seq to service_role;

commit;

-- Add the forecast source FK only after the preflight returns zero orphan rows.
do $$
begin
  if exists (
    select 1
    from public.forecast_predictions fp
    left join public.source_registry sr on sr.source_id = fp.source_id
    where sr.source_id is null
  ) then
    raise exception 'Cannot add FK: forecast_predictions contains unknown source_id values';
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'forecast_predictions_source_id_fkey'
      and conrelid = 'public.forecast_predictions'::regclass
  ) then
    alter table public.forecast_predictions
      add constraint forecast_predictions_source_id_fkey
      foreign key (source_id)
      references public.source_registry(source_id)
      on update cascade
      on delete restrict
      not valid;
  end if;
end $$;

-- Run validation separately in a controlled window after monitoring locks:
-- alter table public.forecast_predictions
--   validate constraint forecast_predictions_source_id_fkey;

