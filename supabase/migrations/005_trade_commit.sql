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
