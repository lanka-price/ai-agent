-- Moves agri_documents.embedding to Cohere embed-multilingual-v3.0 (1024-d).
--
-- The Gemini vectors are kept in embedding_gemini (vector(768)) with their HNSW index. The new
-- embedding column starts empty; scripts/reembed-corpus.ts fills it.
--
-- match_documents keeps its signature and routes on the query vector: 1024-d searches embedding,
-- 768-d searches embedding_gemini. The live service can stay on Gemini while the backfill runs
-- and the Cohere corpus is checked. Deploy the application that writes Gemini vectors to
-- embedding_gemini before applying this, or Gemini ingestion writes will fail.
--
-- A later cleanup migration drops embedding_gemini and the 768-d branch after sign-off.

begin;

-- Loads pgvector in this session; until then the hnsw.* settings below are unknown and need superuser.
select '[1]'::extensions.vector;

set local lock_timeout = '10s';

do $$
begin
  if (
    select format_type(atttypid, atttypmod) from pg_attribute
    where attrelid = 'public.agri_documents'::regclass and attname = 'embedding' and not attisdropped
  ) like '%vector(768)' then
    alter table public.agri_documents rename column embedding to embedding_gemini;
    alter index if exists public.agri_documents_embedding_hnsw_idx rename to agri_documents_embedding_gemini_hnsw_idx;
    alter table public.agri_documents alter column embedding_gemini drop not null;
  end if;
end
$$;

alter table public.agri_documents add column if not exists embedding extensions.vector(1024);

alter table public.agri_documents drop constraint if exists agri_documents_embedding_present;
alter table public.agri_documents add constraint agri_documents_embedding_present
  check (embedding is not null or embedding_gemini is not null);

drop index if exists public.agri_documents_embedding_hnsw_idx;
create index agri_documents_embedding_hnsw_idx
  on public.agri_documents using hnsw (embedding extensions.vector_cosine_ops);

create or replace function public.match_documents_cohere(
  query_embedding extensions.vector(1024),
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
      least(greatest(coalesce(match_count, 8), 1), 50) as k
  ), corpus as (
    select greatest(count(*), 1)::double precision as n from public.agri_documents
  ), words as (
    select w.word
    from unnest(tsvector_to_array(to_tsvector('simple', left(coalesce(query_text, ''), 1000)))) as w(word)
    where char_length(w.word) >= 2
      -- Question and filler words are rare in guides, so IDF would otherwise rank them highest.
      and w.word <> all (array[
        'කොහොමද', 'කොහොම', 'මොනවද', 'මොකද', 'මොකක්ද', 'ඇයි', 'කවදාද', 'කවදා', 'කොතැනද', 'කොහෙද', 'කීයද',
        'කරන්නේ', 'කරන්න', 'කරනවා', 'කරන්නෙ', 'පුළුවන්ද', 'තියෙනවා', 'තියෙන්නේ', 'වෙන්නේ', 'මට', 'මගේ', 'අපේ',
        'ඕනෑ', 'ඕනේ', 'දැනගන්න', 'කියන්න', 'කියලා', 'සහ', 'හා', 'වල', 'වලට', 'නම්', 'ගැන',
        'எப்படி', 'என்ன', 'ஏன்', 'எப்போது', 'எங்கே', 'எவ்வாறு', 'செய்வது', 'எனது', 'என்',
        'how', 'what', 'why', 'when', 'where', 'which', 'who', 'do', 'does', 'can', 'should', 'could', 'would',
        'my', 'me', 'we', 'our', 'the', 'and', 'for', 'with', 'from', 'about', 'into', 'are', 'is', 'to', 'of', 'in', 'on', 'it'
      ])
    limit 16
  ), terms as (
    select q.tsq, (select count(*) from public.agri_documents d where d.fts @@ q.tsq)::double precision as df
    from words w
    cross join lateral (
      select case
        when char_length(w.word) >= 7 then to_tsquery('simple', quote_literal(left(w.word, char_length(w.word) - 2)) || ':*')
        when char_length(w.word) >= 5 then to_tsquery('simple', quote_literal(left(w.word, char_length(w.word) - 1)) || ':*')
        else to_tsquery('simple', quote_literal(w.word))
      end as tsq
    ) q
    where q.tsq::text <> ''
  ), weighted as (
    select t.tsq, ln((c.n - t.df + 0.5) / (t.df + 0.5) + 1) as idf
    from terms t, corpus c
    where t.df > 0 and t.df <= c.n / 2
  ), lexicon as (
    select coalesce(sum(w.idf), 0) as total,
      to_tsquery('simple', string_agg('(' || w.tsq::text || ')', ' | ')) as any_term
    from weighted w
  ), eligible as (
    select d.*
    from public.agri_documents d, params p
    where d.embedding is not null
      and (p.crop is null or d.metadata->>'crop' = p.crop)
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
    from eligible e, lexicon l
    where l.total > 0 and e.fts @@ l.any_term
    order by (select sum(w.idf) from weighted w where e.fts @@ w.tsq) desc
    limit (select greatest(k * 4, 20) from params)
  ), candidates as (
    select id from semantic union select id from lexical
  ), scored as (
    select d.id, d.content, d.metadata,
      (1 - (d.embedding operator(extensions.<=>) query_embedding))::double precision as similarity,
      case when l.total > 0
        then coalesce((select sum(w.idf) from weighted w where d.fts @@ w.tsq), 0) / l.total
        else 0
      end::double precision as lexical_rank
    from candidates c
    join public.agri_documents d on d.id = c.id
    cross join lexicon l
  )
  select s.id, s.content, s.metadata, s.similarity, s.lexical_rank,
    (0.7 * s.similarity + 0.3 * s.lexical_rank)::double precision as score
  from scored s
  order by score desc
  limit (select k from params);
$$;

create or replace function public.match_documents_gemini(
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
      least(greatest(coalesce(match_count, 8), 1), 50) as k
  ), corpus as (
    select greatest(count(*), 1)::double precision as n from public.agri_documents
  ), words as (
    select w.word
    from unnest(tsvector_to_array(to_tsvector('simple', left(coalesce(query_text, ''), 1000)))) as w(word)
    where char_length(w.word) >= 2
      -- Question and filler words are rare in guides, so IDF would otherwise rank them highest.
      and w.word <> all (array[
        'කොහොමද', 'කොහොම', 'මොනවද', 'මොකද', 'මොකක්ද', 'ඇයි', 'කවදාද', 'කවදා', 'කොතැනද', 'කොහෙද', 'කීයද',
        'කරන්නේ', 'කරන්න', 'කරනවා', 'කරන්නෙ', 'පුළුවන්ද', 'තියෙනවා', 'තියෙන්නේ', 'වෙන්නේ', 'මට', 'මගේ', 'අපේ',
        'ඕනෑ', 'ඕනේ', 'දැනගන්න', 'කියන්න', 'කියලා', 'සහ', 'හා', 'වල', 'වලට', 'නම්', 'ගැන',
        'எப்படி', 'என்ன', 'ஏன்', 'எப்போது', 'எங்கே', 'எவ்வாறு', 'செய்வது', 'எனது', 'என்',
        'how', 'what', 'why', 'when', 'where', 'which', 'who', 'do', 'does', 'can', 'should', 'could', 'would',
        'my', 'me', 'we', 'our', 'the', 'and', 'for', 'with', 'from', 'about', 'into', 'are', 'is', 'to', 'of', 'in', 'on', 'it'
      ])
    limit 16
  ), terms as (
    select q.tsq, (select count(*) from public.agri_documents d where d.fts @@ q.tsq)::double precision as df
    from words w
    cross join lateral (
      select case
        when char_length(w.word) >= 7 then to_tsquery('simple', quote_literal(left(w.word, char_length(w.word) - 2)) || ':*')
        when char_length(w.word) >= 5 then to_tsquery('simple', quote_literal(left(w.word, char_length(w.word) - 1)) || ':*')
        else to_tsquery('simple', quote_literal(w.word))
      end as tsq
    ) q
    where q.tsq::text <> ''
  ), weighted as (
    select t.tsq, ln((c.n - t.df + 0.5) / (t.df + 0.5) + 1) as idf
    from terms t, corpus c
    where t.df > 0 and t.df <= c.n / 2
  ), lexicon as (
    select coalesce(sum(w.idf), 0) as total,
      to_tsquery('simple', string_agg('(' || w.tsq::text || ')', ' | ')) as any_term
    from weighted w
  ), eligible as (
    select d.*
    from public.agri_documents d, params p
    where d.embedding_gemini is not null
      and (p.crop is null or d.metadata->>'crop' = p.crop)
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
    order by e.embedding_gemini operator(extensions.<=>) query_embedding
    limit (select greatest(k * 8, 40) from params)
  ), lexical as (
    select e.id
    from eligible e, lexicon l
    where l.total > 0 and e.fts @@ l.any_term
    order by (select sum(w.idf) from weighted w where e.fts @@ w.tsq) desc
    limit (select greatest(k * 4, 20) from params)
  ), candidates as (
    select id from semantic union select id from lexical
  ), scored as (
    select d.id, d.content, d.metadata,
      (1 - (d.embedding_gemini operator(extensions.<=>) query_embedding))::double precision as similarity,
      case when l.total > 0
        then coalesce((select sum(w.idf) from weighted w where d.fts @@ w.tsq), 0) / l.total
        else 0
      end::double precision as lexical_rank
    from candidates c
    join public.agri_documents d on d.id = c.id
    cross join lexicon l
  )
  select s.id, s.content, s.metadata, s.similarity, s.lexical_rank,
    (0.7 * s.similarity + 0.3 * s.lexical_rank)::double precision as score
  from scored s
  order by score desc
  limit (select k from params);
$$;

create or replace function public.match_documents(
  query_embedding extensions.vector,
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
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  dims integer := extensions.vector_dims(query_embedding);
begin
  if dims = 1024 then
    return query select * from public.match_documents_cohere(query_embedding, query_text, match_count, filter);
  elsif dims = 768 then
    return query select * from public.match_documents_gemini(query_embedding, query_text, match_count, filter);
  else
    raise exception 'EMBEDDING_DIMENSION_MISMATCH: expected 1024 or 768, received %', dims;
  end if;
end
$$;

-- Backfill writes: fills only empty Cohere vectors, so a repeated batch changes nothing.
create or replace function public.set_agri_embeddings(items jsonb)
returns integer
language sql
volatile
security invoker
set search_path = ''
as $$
  with updated as (
    update public.agri_documents d
    set embedding = (i.embedding)::extensions.vector(1024)
    from jsonb_to_recordset(items) as i(id bigint, embedding text)
    where d.id = i.id and d.embedding is null
    returning d.id
  )
  select count(*)::integer from updated;
$$;

revoke execute on function public.match_documents(extensions.vector, text, integer, jsonb) from public, anon, authenticated;
revoke execute on function public.match_documents_cohere(extensions.vector, text, integer, jsonb) from public, anon, authenticated;
revoke execute on function public.match_documents_gemini(extensions.vector, text, integer, jsonb) from public, anon, authenticated;
revoke execute on function public.set_agri_embeddings(jsonb) from public, anon, authenticated;
grant execute on function public.match_documents(extensions.vector, text, integer, jsonb) to service_role;
grant execute on function public.match_documents_cohere(extensions.vector, text, integer, jsonb) to service_role;
grant execute on function public.match_documents_gemini(extensions.vector, text, integer, jsonb) to service_role;
grant execute on function public.set_agri_embeddings(jsonb) to service_role;

notify pgrst, 'reload schema';

commit;
