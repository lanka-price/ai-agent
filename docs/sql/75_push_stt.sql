-- Device tokens already live in push_tokens. This adds district targeting and a send log.
-- Service role only.

begin;

alter table public.push_tokens add column if not exists district text;
alter table public.push_tokens add column if not exists language text;

create table if not exists public.push_history (
  id bigint generated always as identity primary key,
  kind text not null,
  topic text,
  title text not null,
  body text not null,
  url text,
  sent integer not null default 0,
  failed integer not null default 0,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.push_history enable row level security;
revoke all on public.push_history from anon, authenticated;
grant select, insert on public.push_history to service_role;
grant usage, select on sequence public.push_history_id_seq to service_role;
grant select, insert, update on public.push_tokens to service_role;

commit;
