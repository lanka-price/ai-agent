-- Applied 2026-12-30, after a full backup and a row-by-row comparison of the new price tables.
drop table public.price_old;
-- Rows rejected on 2026-12-11 (made-up +/-10 ranges, weekend dates) and the log of that run.
drop table public.price_quarantine;
drop table public.price_correction_audit;
-- match_documents_* reads its filtered set twice, so Postgres scans exactly and never used these (85 MB).
-- Recreate if the corpus outgrows an exact scan, together with a rewrite of the "eligible" step:
--   create index on public.agri_documents using hnsw (embedding_gemini extensions.vector_cosine_ops);
drop index public.agri_documents_embedding_gemini_hnsw_idx;
drop index public.agri_documents_embedding_hnsw_idx;
