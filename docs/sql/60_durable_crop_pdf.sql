-- Durable crop HITL + raw source provenance. Additive only: never touches public.price.

begin;

create table if not exists public.crop_investigation_sessions (
  session_id text primary key,
  thread_id text not null unique,
  state_version bigint not null default 1 check (state_version > 0),
  graph_node text not null,
  status text not null check (status in (
    'ACTIVE', 'WAITING_FOR_USER', 'RESUMING', 'RESOLVED',
    'PARTIALLY_RESOLVED', 'UNRESOLVED', 'EXPERT_ESCALATION', 'EXPIRED'
  )),
  serialized_state jsonb not null default '{}'::jsonb,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists crop_sessions_status_expiry_idx
  on public.crop_investigation_sessions (status, expires_at);

create table if not exists public.crop_investigation_events (
  event_id bigint generated always as identity primary key,
  session_id text not null references public.crop_investigation_sessions(session_id),
  state_version bigint not null,
  event_type text not null,
  graph_node text,
  safe_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists crop_events_session_version_idx
  on public.crop_investigation_events (session_id, state_version, created_at);

-- Data-API-backed LangGraph checkpoint saver. Payloads are serializer bytes encoded as base64.
create table if not exists public.crop_graph_checkpoints (
  thread_id text not null,
  checkpoint_ns text not null default '',
  checkpoint_id text not null,
  parent_checkpoint_id text,
  checkpoint_type text not null,
  checkpoint_payload text not null,
  metadata_type text not null,
  metadata_payload text not null,
  created_at timestamptz not null default now(),
  primary key (thread_id, checkpoint_ns, checkpoint_id)
);

create index if not exists crop_checkpoints_latest_idx
  on public.crop_graph_checkpoints (thread_id, checkpoint_ns, checkpoint_id desc);

create table if not exists public.crop_graph_writes (
  thread_id text not null,
  checkpoint_ns text not null default '',
  checkpoint_id text not null,
  task_id text not null,
  write_index integer not null,
  channel text not null,
  value_type text not null,
  value_payload text not null,
  created_at timestamptz not null default now(),
  primary key (thread_id, checkpoint_ns, checkpoint_id, task_id, write_index)
);

create index if not exists crop_graph_writes_checkpoint_idx
  on public.crop_graph_writes (thread_id, checkpoint_ns, checkpoint_id);

alter table public.source_documents add column if not exists raw_byte_size bigint;
alter table public.source_documents add column if not exists page_count integer;

alter table public.source_document_revisions add column if not exists raw_byte_size bigint;
alter table public.source_document_revisions add column if not exists page_count integer;
alter table public.source_document_revisions add column if not exists tables_extracted integer not null default 0;
alter table public.source_document_revisions add column if not exists extraction_metadata jsonb not null default '{}'::jsonb;

alter table public.document_chunks add column if not exists page_number integer;
alter table public.document_chunks add column if not exists table_title text;
alter table public.document_chunks add column if not exists table_headers jsonb;
alter table public.document_chunks add column if not exists table_row jsonb;
alter table public.document_chunks add column if not exists storage_bucket text;
alter table public.document_chunks add column if not exists storage_object_path text;

alter table public.ingestion_runs add column if not exists storage_object_path text;
alter table public.ingestion_runs add column if not exists page_count integer;
alter table public.ingestion_runs add column if not exists tables_extracted integer;

alter table public.crop_investigation_sessions enable row level security;
alter table public.crop_investigation_events enable row level security;
alter table public.crop_graph_checkpoints enable row level security;
alter table public.crop_graph_writes enable row level security;

revoke all on public.crop_investigation_sessions from anon, authenticated;
revoke all on public.crop_investigation_events from anon, authenticated;
revoke all on public.crop_graph_checkpoints from anon, authenticated;
revoke all on public.crop_graph_writes from anon, authenticated;
grant select, insert, update on public.crop_investigation_sessions to service_role;
grant select, insert on public.crop_investigation_events to service_role;
grant select, insert, update on public.crop_graph_checkpoints to service_role;
grant select, insert, update on public.crop_graph_writes to service_role;
grant usage, select on sequence public.crop_investigation_events_event_id_seq to service_role;

-- The private agriculture-sources bucket is provisioned through the Storage API,
-- not direct storage-schema SQL (restricted by current Supabase platform policy).

commit;
