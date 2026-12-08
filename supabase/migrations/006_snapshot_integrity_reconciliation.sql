-- Forward reconciliation of both historical 005 migrations.
-- Do not rename or reapply either 005 on an existing database.
-- Install after 004 and at least one historical 005; also works after both.
-- No data cleanup is performed by this migration.
begin;
-- Reject conflicting equal-version ordinary snapshot writes, not only trade RPCs.
create or replace function public.save_auction_snapshot(p_room_id text,p_status text,p_snapshot jsonb,p_retention_days integer)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare accepted text; days integer:=greatest(7,least(30,p_retention_days));
begin
 insert into public.auction_rooms(room_id,status,snapshot_json,updated_at,completed_at,expires_at)
 values(p_room_id,p_status,p_snapshot,now(),case when p_status='complete' then now() end,case when p_status='complete' then now()+make_interval(days=>days) end)
 on conflict(room_id) do update set status=excluded.status,snapshot_json=excluded.snapshot_json,updated_at=now(),completed_at=excluded.completed_at,expires_at=excluded.expires_at
 where auction_rooms.status<>'complete' and (coalesce((auction_rooms.snapshot_json->'state'->>'version')::bigint,0)<coalesce((excluded.snapshot_json->'state'->>'version')::bigint,0) or auction_rooms.snapshot_json=excluded.snapshot_json)
 returning room_id into accepted;
 if accepted is null then return; end if;
 insert into public.auction_purchases(room_id,player_id,player_name,team_code,price_lakh,bid_count,payload_json)
 select p_room_id,p->>'playerId',p->>'playerName',p->>'teamCode',(p->>'priceLakh')::integer,(p->>'bidCount')::integer,p from jsonb_array_elements(coalesce(p_snapshot->'purchases','[]'::jsonb)) p
 on conflict(room_id,player_id) do update set player_name=excluded.player_name,team_code=excluded.team_code,price_lakh=excluded.price_lakh,bid_count=excluded.bid_count,payload_json=excluded.payload_json
 where (auction_purchases.player_name,auction_purchases.team_code,auction_purchases.price_lakh,auction_purchases.bid_count,auction_purchases.payload_json)
 is distinct from (excluded.player_name,excluded.team_code,excluded.price_lakh,excluded.bid_count,excluded.payload_json);
 if p_status='complete' then
   delete from public.auction_room_events where room_id=p_room_id and event_type<>'AUCTION_COMPLETED';
 end if;
end; $$;
revoke all on function public.save_auction_snapshot(text,text,jsonb,integer) from public,anon,authenticated;
grant execute on function public.save_auction_snapshot(text,text,jsonb,integer) to service_role;

-- Additive trade commit boundary. Apply before deploying the trade finalization backend.
-- Existing snapshot RPC remains available for ordinary auction writes.
create or replace function public.commit_trade_snapshot(p_room_id text,p_expected_version bigint,p_snapshot jsonb)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare existing jsonb; current_status text; candidate_version bigint;
begin
 candidate_version:=coalesce((p_snapshot->'state'->>'version')::bigint,-1);
 if p_snapshot->'state'->>'roomId' is distinct from p_room_id
 or p_snapshot->'state'->>'status' not in ('active','ready')
 or candidate_version<>p_expected_version+1 then return false; end if;
 -- Serialize first-write and existing-room commits against the durable reservation.
 perform 1 from public.auction_room_codes where room_id=p_room_id and expired_at is null for update;
 if not found then return false; end if;
 select snapshot_json,status into existing,current_status from public.auction_rooms where room_id=p_room_id for update;
 if current_status='complete' then return false; end if;
 if existing=p_snapshot then return true; end if;
 if coalesce((existing->'state'->>'version')::bigint,0)>p_expected_version then return false; end if;
 perform public.save_auction_snapshot(p_room_id,p_snapshot->'state'->>'status',p_snapshot,14);
 return exists(select 1 from public.auction_rooms where room_id=p_room_id and snapshot_json=p_snapshot);
end; $$;
revoke all on function public.commit_trade_snapshot(text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.commit_trade_snapshot(text,bigint,jsonb) to service_role;

-- Keep rollback clients on the same version fence instead of the old 002 implementation.
create or replace function public.save_auction_snapshot(p_room_id text,p_status text,p_snapshot jsonb)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 perform public.save_auction_snapshot(p_room_id,p_status,p_snapshot,14);
end; $$;
revoke all on function public.save_auction_snapshot(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.save_auction_snapshot(text,text,jsonb) to service_role;

-- A database timestamp alone does not establish that an unfinished room is abandoned.
-- Preserve the historical RPC signature, but make it a non-destructive inspection.
-- Existing archive retention is separately managed by cleanup_auction_archives().
create or replace function public.compact_auction_storage(p_stale_hours integer default 12)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare candidates bigint;
begin
 select count(*) into candidates from public.auction_rooms
 where status<>'complete' and updated_at<now()-make_interval(hours=>greatest(1,p_stale_hours));
 return jsonb_build_object('dryRun',true,'candidateStaleRooms',candidates,
   'prunedCompletedEvents',0,'deletedStaleRooms',0);
end; $$;
revoke all on function public.compact_auction_storage(integer) from public,anon,authenticated;
grant execute on function public.compact_auction_storage(integer) to service_role;
commit;
