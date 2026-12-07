-- Apply after 002 before deploying horizontal scaling, append-only event log, and session revocation.

-- 1. Durable append-only room event log for auditability and crash recovery.
create table if not exists public.auction_room_events (
  id bigint generated always as identity primary key,
  room_id text not null,
  version bigint not null,
  event_type text not null,
  actor_seat text,
  payload_json jsonb not null default '{}'::jsonb,
  snapshot_json jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_auction_room_events_room_ver
  on public.auction_room_events (room_id, version asc, id asc);

alter table public.auction_room_events enable row level security;
revoke all on public.auction_room_events from public, anon, authenticated;
grant select, insert, delete on table public.auction_room_events to service_role;
grant usage, select on sequence public.auction_room_events_id_seq to service_role;

create or replace function public.prevent_room_event_mutation()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'auction_room_events is append-only and cannot be updated';
end; $$;

drop trigger if exists trg_auction_room_events_immutable on public.auction_room_events;
create trigger trg_auction_room_events_immutable
  before update on public.auction_room_events
  for each row execute function public.prevent_room_event_mutation();

create or replace function public.cascade_delete_room_events()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  delete from public.auction_room_events where room_id = old.room_id;
  delete from public.revoked_participant_sessions where room_id = old.room_id;
  return old;
end; $$;

drop trigger if exists trg_auction_rooms_cascade_events on public.auction_rooms;
create trigger trg_auction_rooms_cascade_events
  after delete on public.auction_rooms
  for each row execute function public.cascade_delete_room_events();

-- 2. Per-session credential revocation ledger.
create table if not exists public.revoked_participant_sessions (
  token_id text primary key,
  room_id text not null,
  seat_id text,
  reason text not null default 'revoked',
  expires_at timestamptz not null,
  revoked_at timestamptz not null default now()
);

create index if not exists idx_revoked_sessions_room_expires
  on public.revoked_participant_sessions (room_id, expires_at desc);

alter table public.revoked_participant_sessions enable row level security;
revoke all on public.revoked_participant_sessions from public, anon, authenticated;
grant select, insert, update, delete on table public.revoked_participant_sessions to service_role;
