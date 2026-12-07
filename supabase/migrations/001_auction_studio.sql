-- Boundary Auction Studio — Supabase Postgres persistence schema
-- Run once in Supabase SQL Editor when enabling SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY

create table if not exists public.auction_rooms (
  room_id text primary key,
  status text not null default 'waiting',
  snapshot_json jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_auction_rooms_updated_at
  on public.auction_rooms (updated_at desc);

create table if not exists public.auction_purchases (
  id bigint generated always as identity primary key,
  room_id text not null references public.auction_rooms(room_id) on delete cascade,
  player_id text not null,
  player_name text not null,
  team_code text not null,
  price_lakh integer not null,
  bid_count integer not null default 1,
  payload_json jsonb not null,
  sold_at timestamptz not null default now(),
  unique (room_id, player_id)
);

create index if not exists idx_auction_purchases_room_team
  on public.auction_purchases (room_id, team_code, price_lakh desc);

create table if not exists public.player_image_overrides (
  player_id text primary key,
  player_name text not null,
  record_json jsonb not null,
  updated_at timestamptz not null default now()
);

grant usage on schema public to service_role;
grant all privileges on table public.auction_rooms, public.auction_purchases, public.player_image_overrides to service_role;
grant usage, select on all sequences in schema public to service_role;
