-- Additive agriculture knowledge corpus for search_rag. Does not touch public.price or document_chunks.
begin;

create extension if not exists vector with schema extensions;

create table if not exists public.agri_documents (
  id bigint generated always as identity primary key,
  content text not null check (length(content) > 0),
  metadata jsonb not null default '{}'::jsonb,
  embedding extensions.vector(768) not null,
  created_at timestamptz not null default now(),
  -- Derived from the row so ingestion can never write a hash that disagrees with the content.
  content_hash text generated always as (md5(content)) stored,
  source_url text generated always as (metadata->>'source_url') stored,
  fts tsvector generated always as (to_tsvector('simple', content)) stored,
  constraint agri_documents_source_url_present check (metadata ? 'source_url'),
  constraint agri_documents_content_source_uidx unique (content_hash, source_url)
);

create index if not exists agri_documents_embedding_hnsw_idx
  on public.agri_documents using hnsw (embedding extensions.vector_cosine_ops);
create index if not exists agri_documents_fts_idx
  on public.agri_documents using gin (fts);
create index if not exists agri_documents_source_url_idx
  on public.agri_documents (source_url);
create index if not exists agri_documents_doc_type_idx
  on public.agri_documents ((metadata->>'doc_type'));
create index if not exists agri_documents_event_key_idx
  on public.agri_documents ((metadata->>'event_key')) where metadata ? 'event_key';

create table if not exists public.ingestion_state (
  source text primary key,
  last_run_at timestamptz,
  last_success_at timestamptz,
  last_stats jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Hybrid score: 0.7 x cosine similarity + 0.3 x ts_rank. Sinhala and Tamil have no text-search
-- configuration, so the lexical half uses 'simple'; the multilingual embedding carries the language.
create or replace function public.match_documents(
  query_embedding extensions.vector(768),
  query_text text,
  match_count integer default 8,
  filter jsonb default '{}'::jsonb
)
returns table (
  id bigint,
  content text,
  metadata jsonb,
  similarity double precision,
  lexical_rank double precision,
  score double precision
)
language sql
stable
security invoker
set search_path = ''
set hnsw.ef_search = 100
set hnsw.iterative_scan = 'relaxed_order'
as $$
  with params as (
    select
      nullif(filter->>'crop', '') as crop,
      nullif(filter->>'district', '') as district,
      nullif(filter->>'doc_type', '') as doc_type,
      nullif(filter->>'language', '') as language,
      case when coalesce(filter->>'published_after', '') ~ '^\d{4}-\d{2}-\d{2}'
        then (filter->>'published_after')::date end as published_after,
      plainto_tsquery('simple', coalesce(query_text, '')) as tsq,
      least(greatest(coalesce(match_count, 8), 1), 50) as k
  ), eligible as (
    select d.*
    from public.agri_documents d, params p
    where (p.crop is null or d.metadata->>'crop' = p.crop)
      and (p.district is null or d.metadata->>'district' = p.district)
      and (p.doc_type is null or d.metadata->>'doc_type' = p.doc_type)
      and (p.language is null or d.metadata->>'language' = p.language)
      and (p.published_after is null or (
        coalesce(d.metadata->>'published_date', '') ~ '^\d{4}-\d{2}-\d{2}'
        and left(d.metadata->>'published_date', 10)::date >= p.published_after
      ))
  ), semantic as (
    select e.id
    from eligible e
    order by e.embedding operator(extensions.<=>) query_embedding
    limit (select greatest(k * 8, 40) from params)
  ), lexical as (
    select e.id
    from eligible e, params p
    where e.fts @@ p.tsq
    order by ts_rank(e.fts, p.tsq) desc
    limit (select greatest(k * 4, 20) from params)
  ), candidates as (
    select id from semantic union select id from lexical
  ), scored as (
    select d.id, d.content, d.metadata,
      (1 - (d.embedding operator(extensions.<=>) query_embedding))::double precision as similarity,
      ts_rank(d.fts, p.tsq)::double precision as lexical_rank
    from candidates c
    join public.agri_documents d on d.id = c.id
    cross join params p
  )
  select s.id, s.content, s.metadata, s.similarity, s.lexical_rank,
    (0.7 * s.similarity + 0.3 * s.lexical_rank)::double precision as score
  from scored s
  order by score desc
  limit (select k from params);
$$;

alter table public.agri_documents enable row level security;
alter table public.ingestion_state enable row level security;
revoke all on public.agri_documents, public.ingestion_state from anon, authenticated;
revoke execute on function public.match_documents(extensions.vector, text, integer, jsonb) from public, anon, authenticated;
grant select, insert, update, delete on public.agri_documents, public.ingestion_state to service_role;
grant execute on function public.match_documents(extensions.vector, text, integer, jsonb) to service_role;

-- Public-read bucket for figures copied out of guides and pages; writes stay server-side.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('agri-images', 'agri-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

commit;
