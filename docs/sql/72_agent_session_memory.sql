-- Durable farmer conversation memory: the in-process conversation focus (src/graphs/farmer/
-- conversation.ts, 30-minute TTL) and research case (src/graphs/farmer/research-case.ts,
-- 60-minute TTL) survive a deploy or crash, so a farmer mid-conversation never has the agent
-- forget their crop, market, or open case after `systemctl restart lankaprice-agent`.
--
-- Additive only: one new table, no changes to existing tables. Access is server-side only
-- (service-role key, behind the Express API), the same trust model as crop_investigation_sessions
-- (docs/sql/60_durable_crop_pdf.sql). Rows are short-lived: written while a conversation is
-- active, and deleted by the daily agent-session-memory-cleanup Inngest function once untouched
-- for two days (the longest TTL inside a row is 60 minutes, so a two-day-untouched row is
-- certainly expired). A row also disappears as soon as a session's next turn finds nothing left
-- to remember (persist deletes the row when both snapshots are gone).
--
-- "case" is a reserved SQL word, so the research-case payload column is named research_case.

begin;

create table if not exists public.agent_session_memory (
  session_id text primary key,
  focus jsonb,
  focus_expires_at timestamptz,
  research_case jsonb,
  research_case_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Cleanup path: the daily job deletes rows whose updated_at is older than two days, so it only
-- needs a leading index on updated_at.
create index if not exists agent_session_memory_updated_at_idx
  on public.agent_session_memory (updated_at);

comment on table public.agent_session_memory is
  'Read-through/write-through persistence for the farmer agent''s in-process conversation focus and research case. One row per session; payloads are validated JSON snapshots with their own absolute expiry timestamps. Server-side access only.';

grant select, insert, update, delete on public.agent_session_memory to service_role;

commit;
