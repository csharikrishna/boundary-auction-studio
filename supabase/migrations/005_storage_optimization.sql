-- Apply after 004. Eliminates completed-room event log bloat automatically
-- and adds bounded stale-room compaction to stay well within Supabase 500 MB limits.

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
 if p_status='complete' then
   -- Finalized snapshot is safely stored in auction_rooms + auction_purchases; prune intermediate checkpoints.
   delete from public.auction_room_events where room_id=p_room_id and event_type<>'AUCTION_COMPLETED';
 end if;
end; $$;
revoke all on function public.save_auction_snapshot(text,text,jsonb,integer) from public,anon,authenticated;
grant execute on function public.save_auction_snapshot(text,text,jsonb,integer) to service_role;

create or replace function public.compact_auction_storage(p_stale_hours integer default 12)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 pruned_events bigint:=0;
 deleted_stale integer:=0;
 stale_ids text[];
begin
 delete from public.auction_room_events e
 using public.auction_rooms r
 where e.room_id=r.room_id and r.status='complete' and e.event_type<>'AUCTION_COMPLETED';
 get diagnostics pruned_events=row_count;

 select array_agg(room_id) into stale_ids
 from public.auction_rooms
 where status<>'complete' and updated_at < now() - make_interval(hours=>greatest(1,p_stale_hours));

 if stale_ids is not null then
   delete from public.auction_rooms where room_id=any(stale_ids) and status<>'complete';
   get diagnostics deleted_stale=row_count;
   delete from public.auction_room_codes where room_id=any(stale_ids) and expired_at is null;
 end if;

 return jsonb_build_object('prunedCompletedEvents',pruned_events,'deletedStaleRooms',deleted_stale);
end; $$;
revoke all on function public.compact_auction_storage(integer) from public,anon,authenticated;
grant execute on function public.compact_auction_storage(integer) to service_role;
