-- Admin dashboard audit log, daily usage counters, and corpus stats.
-- Service role only. Apply through the reviewed additive-migration path.

begin;

create table if not exists public.admin_actions (
  id bigint generated always as identity primary key,
  actor text not null,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  result text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.api_usage_daily (
  day date not null,
  provider text not null,
  metric text not null,
  count bigint not null default 0 check (count >= 0),
  updated_at timestamptz not null default now(),
  primary key (day, provider, metric)
);

create or replace function public.bump_api_usage(p_provider text, p_metric text, p_delta integer default 1)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_provider is null or p_metric is null or p_delta is null or p_delta < 1 then
    return;
  end if;
  insert into public.api_usage_daily(day, provider, metric, count)
  values ((timezone('utc', now()))::date, p_provider, p_metric, p_delta)
  on conflict (day, provider, metric)
  do update set count = public.api_usage_daily.count + excluded.count, updated_at = now();
end;
$$;

create or replace function public.admin_corpus_stats()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'total', (select count(*) from public.agri_documents),
    'untagged', (select count(*) from public.agri_documents where coalesce(metadata->>'crop','') = ''),
    'tagged_images', (select count(*) from public.agri_documents where jsonb_typeof(metadata->'image_urls') = 'array' and jsonb_array_length(metadata->'image_urls') > 0),
    'by_doc_type', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select coalesce(metadata->>'doc_type','unknown') as k, count(*) as n from public.agri_documents group by 1) s),
    'by_source', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select coalesce(metadata->>'source_name','unknown') as k, count(*) as n from public.agri_documents group by 1) s),
    'by_crop', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select coalesce(nullif(metadata->>'crop',''),'untagged') as k, count(*) as n from public.agri_documents group by 1) s),
    'by_language', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select coalesce(metadata->>'language','unknown') as k, count(*) as n from public.agri_documents group by 1) s),
    'vectors', jsonb_build_object(
      'gemini_filled', (select count(*) from public.agri_documents where embedding_gemini is not null),
      'cohere_filled', (select count(*) from public.agri_documents where embedding is not null)
    )
  );
$$;

alter table public.admin_actions enable row level security;
alter table public.api_usage_daily enable row level security;
revoke all on public.admin_actions, public.api_usage_daily from anon, authenticated;
grant select, insert on public.admin_actions to service_role;
grant select, insert, update on public.api_usage_daily to service_role;
grant usage, select on sequence public.admin_actions_id_seq to service_role;
revoke all on function public.bump_api_usage(text, text, integer) from public, anon, authenticated;
revoke all on function public.admin_corpus_stats() from public, anon, authenticated;
grant execute on function public.bump_api_usage(text, text, integer) to service_role;
grant execute on function public.admin_corpus_stats() to service_role;

commit;
