-- Apply after 001 before deploying this branch.
alter table public.auction_rooms enable row level security;
alter table public.auction_purchases enable row level security;
alter table public.player_image_overrides enable row level security;
revoke all on public.auction_rooms, public.auction_purchases, public.player_image_overrides from public, anon, authenticated;

create or replace function public.save_auction_snapshot(p_room_id text, p_status text, p_snapshot jsonb)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare accepted text;
begin
  insert into public.auction_rooms(room_id,status,snapshot_json,updated_at)
    values(p_room_id,p_status,p_snapshot,now())
    on conflict(room_id) do update set status=excluded.status,snapshot_json=excluded.snapshot_json,updated_at=now()
    where coalesce((auction_rooms.snapshot_json->'state'->>'version')::bigint,0) <= coalesce((excluded.snapshot_json->'state'->>'version')::bigint,0)
    returning room_id into accepted;
  if accepted is null then return; end if;
  insert into public.auction_purchases(room_id,player_id,player_name,team_code,price_lakh,bid_count,payload_json)
    select p_room_id,p->>'playerId',p->>'playerName',p->>'teamCode',(p->>'priceLakh')::integer,(p->>'bidCount')::integer,p
    from jsonb_array_elements(coalesce(p_snapshot->'purchases','[]'::jsonb)) as p
    on conflict(room_id,player_id) do update set player_name=excluded.player_name,team_code=excluded.team_code,
      price_lakh=excluded.price_lakh,bid_count=excluded.bid_count,payload_json=excluded.payload_json;
end; $$;
revoke all on function public.save_auction_snapshot(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.save_auction_snapshot(text,text,jsonb) to service_role;

-- Durable catalog and media overrides (small optimized WebP assets only).
alter table public.player_image_overrides add column if not exists assets_json jsonb not null default '{}'::jsonb;
create table if not exists public.auction_player_overrides (
  player_id text primary key,
  player_json jsonb not null
);
alter table public.auction_player_overrides enable row level security;
revoke all on public.auction_player_overrides from public, anon, authenticated;
grant all on public.auction_player_overrides to service_role;
