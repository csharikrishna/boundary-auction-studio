-- Apply after 003 and before final-release backend. No public grants.
alter table public.auction_rooms add column if not exists completed_at timestamptz;
alter table public.auction_rooms add column if not exists expires_at timestamptz;
alter table public.auction_rooms add column if not exists finalized_version bigint;
update public.auction_rooms set completed_at=updated_at,expires_at=updated_at+interval '14 days',finalized_version=coalesce((snapshot_json->'state'->>'version')::bigint,0) where status='complete' and completed_at is null;
create index if not exists idx_auction_archive_expiry on public.auction_rooms(expires_at) where status='complete';
create table if not exists public.auction_room_codes(room_id text primary key, expired_at timestamptz);
alter table public.auction_room_codes enable row level security;
revoke all on public.auction_room_codes from public, anon, authenticated;
grant select,insert,update on public.auction_room_codes to service_role;
insert into public.auction_room_codes(room_id) select room_id from public.auction_rooms on conflict do nothing;
insert into public.auction_room_codes(room_id) select distinct room_id from public.auction_room_events on conflict do nothing;
create or replace function public.reserve_auction_room_code(p_room_id text) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 if p_room_id !~ '^[A-Z0-9-]{4,16}$' then return false; end if;
 insert into public.auction_room_codes(room_id) values(p_room_id) on conflict do nothing;
 return found;
end; $$;
revoke all on function public.reserve_auction_room_code(text) from public,anon,authenticated;
grant execute on function public.reserve_auction_room_code(text) to service_role;
-- Guard old writers as well as new ones. Completed snapshots are immutable.
create or replace function public.guard_auction_archive() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if exists(select 1 from public.auction_room_codes where room_id=new.room_id and expired_at is not null) then return null; end if;
 if tg_op='UPDATE' and old.status='complete' then return null; end if;
 insert into public.auction_room_codes(room_id) values(new.room_id) on conflict do nothing;
 if new.status='complete' then
   new.completed_at=coalesce(new.completed_at,now());
   new.expires_at=coalesce(new.expires_at,new.completed_at+interval '14 days');
   new.finalized_version=coalesce((new.snapshot_json->'state'->>'version')::bigint,0);
 end if;
 return new;
end; $$;
drop trigger if exists trg_guard_auction_archive on public.auction_rooms;
create trigger trg_guard_auction_archive before insert or update on public.auction_rooms for each row execute function public.guard_auction_archive();
-- New overload preserves old deployment rollback compatibility.
create or replace function public.save_auction_snapshot(p_room_id text,p_status text,p_snapshot jsonb,p_retention_days integer)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare accepted text; days integer:=greatest(7,least(30,p_retention_days));
begin
 insert into public.auction_rooms(room_id,status,snapshot_json,updated_at,completed_at,expires_at)
 values(p_room_id,p_status,p_snapshot,now(),case when p_status='complete' then now() end,case when p_status='complete' then now()+make_interval(days=>days) end)
 on conflict(room_id) do update set status=excluded.status,snapshot_json=excluded.snapshot_json,updated_at=now(),completed_at=excluded.completed_at,expires_at=excluded.expires_at
 where auction_rooms.status<>'complete' and coalesce((auction_rooms.snapshot_json->'state'->>'version')::bigint,0)<=coalesce((excluded.snapshot_json->'state'->>'version')::bigint,0)
 returning room_id into accepted;
 if accepted is null then return; end if;
 insert into public.auction_purchases(room_id,player_id,player_name,team_code,price_lakh,bid_count,payload_json)
 select p_room_id,p->>'playerId',p->>'playerName',p->>'teamCode',(p->>'priceLakh')::integer,(p->>'bidCount')::integer,p from jsonb_array_elements(coalesce(p_snapshot->'purchases','[]'::jsonb)) p
 on conflict(room_id,player_id) do update set player_name=excluded.player_name,team_code=excluded.team_code,price_lakh=excluded.price_lakh,bid_count=excluded.bid_count,payload_json=excluded.payload_json;
end; $$;
revoke all on function public.save_auction_snapshot(text,text,jsonb,integer) from public,anon,authenticated;
grant execute on function public.save_auction_snapshot(text,text,jsonb,integer) to service_role;
alter table public.auction_room_events add column if not exists event_key text unique;
create or replace function public.guard_expired_event() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 perform 1 from public.auction_room_codes where room_id=new.room_id for share;
 if exists(select 1 from public.auction_room_codes where room_id=new.room_id and expired_at is not null) then return null; end if;
 return new;
end; $$;
drop trigger if exists trg_guard_expired_event on public.auction_room_events;
create trigger trg_guard_expired_event before insert on public.auction_room_events for each row execute function public.guard_expired_event();
create or replace function public.cleanup_auction_archives() returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare ids text[];
begin
 select array_agg(room_id) into ids from (select room_id from public.auction_rooms where status='complete' and expires_at<=now() order by expires_at limit 100 for update skip locked) q;
 if ids is null then return '[]'::jsonb; end if;
 update public.auction_room_codes set expired_at=now() where room_id=any(ids);
 delete from public.auction_rooms where room_id=any(ids) and status='complete' and expires_at<=now();
 return to_jsonb(ids);
end; $$;
revoke all on function public.cleanup_auction_archives() from public,anon,authenticated;
grant execute on function public.cleanup_auction_archives() to service_role;

create or replace function public.is_auction_room_expired(p_room_id text) returns boolean language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(select 1 from public.auction_room_codes where room_id=p_room_id and expired_at is not null)
 or exists(select 1 from public.auction_rooms where room_id=p_room_id and status='complete' and expires_at<=now());
$$;
revoke all on function public.is_auction_room_expired(text) from public,anon,authenticated;
grant execute on function public.is_auction_room_expired(text) to service_role;

-- Performance tuning indexes for checkpoint recovery, room status monitoring, and revocation preload.
create index if not exists idx_auction_room_events_checkpoints on public.auction_room_events(room_id, version desc, id desc) where snapshot_json is not null;
create index if not exists idx_revoked_sessions_expires on public.revoked_participant_sessions(expires_at desc);
create index if not exists idx_auction_rooms_status_updated on public.auction_rooms(status, updated_at desc);
