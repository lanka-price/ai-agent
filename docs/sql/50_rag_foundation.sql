-- Additive Lanka Price document/RAG foundation. Does not touch public.price.
create extension if not exists vector with schema extensions;

alter table public.source_registry
  add column if not exists canonical_base_url text,
  add column if not exists source_type text,
  add column if not exists ingestion_policy text not null default 'APPROVED',
  add column if not exists updated_at timestamptz not null default now();

alter table public.source_documents
  add column if not exists canonical_url text,
  add column if not exists title text,
  add column if not exists language text,
  add column if not exists content_type text,
  add column if not exists fetch_status text not null default 'PENDING',
  add column if not exists retrieved_at timestamptz,
  add column if not exists storage_bucket text,
  add column if not exists storage_path text,
  add column if not exists active_revision_id text,
  add column if not exists updated_at timestamptz not null default now();

create table if not exists public.source_document_revisions (
  revision_id text primary key,
  document_id varchar not null references public.source_documents(document_id) on delete cascade,
  revision_number integer not null check (revision_number > 0),
  content_hash text not null,
  extracted_text text not null,
  content_type text not null,
  title text,
  language text check (language is null or language in ('si', 'ta', 'en', 'mixed')),
  published_at timestamptz,
  retrieved_at timestamptz not null,
  raw_storage_bucket text,
  raw_storage_path text,
  created_at timestamptz not null default now(),
  unique (document_id, revision_number),
  unique (document_id, content_hash)
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'source_documents_active_revision_id_fkey'
      and conrelid = 'public.source_documents'::regclass
  ) then
    alter table public.source_documents
      add constraint source_documents_active_revision_id_fkey
      foreign key (active_revision_id)
      references public.source_document_revisions(revision_id)
      deferrable initially deferred;
  end if;
end $$;

create table if not exists public.document_chunks (
  chunk_id text primary key,
  document_id varchar not null references public.source_documents(document_id) on delete cascade,
  revision_id text not null references public.source_document_revisions(revision_id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0),
  text text not null check (length(text) > 0),
  token_count integer check (token_count is null or token_count > 0),
  content_hash text not null,
  language text check (language is null or language in ('si', 'ta', 'en', 'mixed')),
  embedding extensions.vector(768) not null,
  embedding_model text not null,
  embedding_version text not null,
  source_organization text,
  source_type text,
  published_at timestamptz,
  retrieved_at timestamptz not null,
  title text,
  url text not null,
  section_heading text,
  metadata jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  search_vector tsvector generated always as (
    to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(section_heading, '') || ' ' || text)
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (document_id, revision_id, chunk_index, content_hash)
);

create table if not exists public.document_chunk_commodities (
  chunk_id text not null references public.document_chunks(chunk_id) on delete cascade,
  commodity_id integer not null references public.commodity(id),
  primary key (chunk_id, commodity_id)
);

create table if not exists public.document_chunk_markets (
  chunk_id text not null references public.document_chunks(chunk_id) on delete cascade,
  market_id integer not null references public.market(id),
  primary key (chunk_id, market_id)
);

alter table public.ingestion_runs
  add column if not exists event_id text,
  add column if not exists source_id varchar,
  add column if not exists document_id varchar,
  add column if not exists stage text,
  add column if not exists error_code text,
  add column if not exists error_message text,
  add column if not exists content_hash text,
  add column if not exists chunks_created integer not null default 0,
  add column if not exists embeddings_created integer not null default 0,
  add column if not exists updated_at timestamptz not null default now();

alter table public.ingestion_errors
  add column if not exists error_code text,
  add column if not exists document_id varchar,
  add column if not exists safe_details jsonb not null default '{}'::jsonb;

create unique index if not exists ingestion_runs_event_id_uidx
  on public.ingestion_runs(event_id) where event_id is not null;
create index if not exists source_document_revisions_document_id_idx
  on public.source_document_revisions(document_id);
create index if not exists document_chunks_document_revision_idx
  on public.document_chunks(document_id, revision_id);
create index if not exists document_chunks_active_published_idx
  on public.document_chunks(source_organization, published_at desc) where active;
create index if not exists document_chunks_language_idx
  on public.document_chunks(language) where active;
create index if not exists document_chunks_search_idx
  on public.document_chunks using gin(search_vector);
create index if not exists document_chunks_embedding_hnsw_idx
  on public.document_chunks using hnsw (embedding extensions.vector_cosine_ops) where active;
create index if not exists document_chunk_commodities_commodity_idx
  on public.document_chunk_commodities(commodity_id, chunk_id);
create index if not exists document_chunk_markets_market_idx
  on public.document_chunk_markets(market_id, chunk_id);
create index if not exists ingestion_errors_run_id_idx
  on public.ingestion_errors(run_id);

create or replace function public.search_document_chunks_hybrid(
  query_text text,
  query_embedding extensions.vector(768),
  match_count integer default 10,
  filter_source_organizations text[] default null,
  filter_commodity_ids integer[] default null,
  filter_market_ids integer[] default null,
  filter_languages text[] default null,
  filter_published_from timestamptz default null,
  filter_published_to timestamptz default null
)
returns table (
  chunk_id text,
  document_id varchar,
  chunk_text text,
  vector_similarity double precision,
  lexical_rank double precision,
  combined_score double precision,
  source_organization text,
  source_type text,
  title text,
  url text,
  language text,
  published_at timestamptz,
  retrieved_at timestamptz,
  metadata jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  with lexical_query as (
    select to_tsquery(
      'simple',
      array_to_string(tsvector_to_array(to_tsvector('simple', query_text)), ' | ')
    ) as value
  ), eligible as (
    select c.*
    from public.document_chunks c
    where c.active
      and not (
        c.metadata->>'contentKind' = 'table_row'
        and c.text !~ E'Column [0-9]+:[ \\t]*[^ \\t\\r\\n]'
      )
      and (filter_source_organizations is null or c.source_organization = any(filter_source_organizations))
      and (filter_languages is null or c.language = any(filter_languages))
      and (filter_published_from is null or c.published_at >= filter_published_from)
      and (filter_published_to is null or c.published_at <= filter_published_to)
      and (filter_commodity_ids is null or exists (
        select 1 from public.document_chunk_commodities cc
        where cc.chunk_id = c.chunk_id and cc.commodity_id = any(filter_commodity_ids)
      ))
      and (filter_market_ids is null or exists (
        select 1 from public.document_chunk_markets cm
        where cm.chunk_id = c.chunk_id and cm.market_id = any(filter_market_ids)
      ))
  ), lexical as (
    select e.chunk_id,
           row_number() over (order by ts_rank_cd(e.search_vector, (select value from lexical_query)) desc) as rank,
           ts_rank_cd(e.search_vector, (select value from lexical_query))::double precision as score
    from eligible e
    where e.search_vector @@ (select value from lexical_query)
    order by score desc
    limit least(greatest(match_count * 4, 20), 200)
  ), semantic as (
    select e.chunk_id,
           row_number() over (order by e.embedding OPERATOR(extensions.<=>) query_embedding) as rank,
           (1 - (e.embedding OPERATOR(extensions.<=>) query_embedding))::double precision as score
    from eligible e
    order by e.embedding OPERATOR(extensions.<=>) query_embedding
    limit least(greatest(match_count * 4, 20), 200)
  ), fused as (
    select coalesce(l.chunk_id, s.chunk_id) as chunk_id,
           l.score as lexical_score,
           s.score as vector_score,
           (coalesce(1.0 / (60 + l.rank), 0) + coalesce(1.0 / (60 + s.rank), 0))::double precision as rrf_score
    from lexical l full outer join semantic s using (chunk_id)
  )
  select c.chunk_id, c.document_id, c.text, f.vector_score, f.lexical_score,
         f.rrf_score, c.source_organization, c.source_type, c.title, c.url,
         c.language, c.published_at, c.retrieved_at, c.metadata
  from fused f join public.document_chunks c using (chunk_id)
  order by f.rrf_score desc, f.vector_score desc nulls last
  limit least(greatest(match_count, 1), 50);
$$;

alter table public.source_registry enable row level security;
alter table public.source_documents enable row level security;
alter table public.source_document_revisions enable row level security;
alter table public.document_chunks enable row level security;
alter table public.document_chunk_commodities enable row level security;
alter table public.document_chunk_markets enable row level security;
alter table public.ingestion_runs enable row level security;
alter table public.ingestion_errors enable row level security;

revoke all on public.source_registry, public.source_documents,
  public.source_document_revisions, public.document_chunks,
  public.document_chunk_commodities, public.document_chunk_markets,
  public.ingestion_runs, public.ingestion_errors from anon, authenticated;
revoke execute on function public.search_document_chunks_hybrid(
  text, extensions.vector, integer, text[], integer[], integer[], text[], timestamptz, timestamptz
) from public, anon, authenticated;

grant usage on schema public, extensions to service_role;
grant select, insert, update on public.source_registry, public.source_documents,
  public.source_document_revisions, public.document_chunks,
  public.document_chunk_commodities, public.document_chunk_markets,
  public.ingestion_runs, public.ingestion_errors to service_role;
grant usage, select on sequence public.ingestion_errors_error_id_seq to service_role;
grant execute on function public.search_document_chunks_hybrid(
  text, extensions.vector, integer, text[], integer[], integer[], text[], timestamptz, timestamptz
) to service_role;
