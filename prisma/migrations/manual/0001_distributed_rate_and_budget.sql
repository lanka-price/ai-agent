-- NOT YET APPLIED TO PRODUCTION.
--
-- This migration is additive and reviewed-ready (a new table + a new function, no changes to any
-- existing table), but per prisma/schema.prisma's own header policy ("Schema changes require a
-- separately reviewed additive migration" / "Never use migrate reset or db push against
-- production"), it must be applied deliberately by whoever has migration authority for the live
-- Supabase project, not run automatically by application code or by an agent session. Until this
-- is applied, src/api/distributed-store.ts falls back to the existing in-process rate
-- limiter/provider budget (see that file's policy comment) — this is a disclosed, intentional
-- fallback, not a silent gap.
--
-- Purpose: a single atomic fixed-window counter, shared across all Lanka Price API instances, used
-- for BOTH distributed public rate limiting (src/api/distributed-store.ts's SupabaseRateLimiter)
-- and the distributed provider-call budget (SupabaseProviderBudgetStore) — one small table serves
-- both, keyed generically, rather than two near-identical schemas.

create table if not exists shared_counter (
  key text primary key,
  window_start timestamptz not null,
  count integer not null default 0,
  updated_at timestamptz not null default now()
);

-- Atomically increments the counter for `p_key`, resetting it if the current fixed window
-- (`p_window_ms` milliseconds since `window_start`) has elapsed, and returns the resulting count.
-- Single UPSERT with `count = count + 1` inside the same statement — no read-then-write race: two
-- concurrent callers against the same key are serialized by Postgres's own row-level lock on the
-- upsert target, so neither can observe a stale count and both increments are always reflected.
create or replace function increment_shared_counter(p_key text, p_window_ms bigint, p_limit integer)
returns integer
language plpgsql
as $$
declare
  v_count integer;
begin
  insert into shared_counter (key, window_start, count, updated_at)
  values (p_key, now(), 1, now())
  on conflict (key) do update
    set count = case
          when now() - shared_counter.window_start >= make_interval(secs => p_window_ms / 1000.0)
            then 1
          else shared_counter.count + 1
        end,
        window_start = case
          when now() - shared_counter.window_start >= make_interval(secs => p_window_ms / 1000.0)
            then now()
          else shared_counter.window_start
        end,
        updated_at = now()
  returning count into v_count;
  return v_count;
end;
$$;

-- Housekeeping only (not required for correctness — increment_shared_counter self-resets a key's
-- own window on next use regardless of how stale it is). Run periodically if table growth from
-- long-abandoned keys (e.g. one-off sessionIds) becomes a concern.
-- delete from shared_counter where updated_at < now() - interval '7 days';
