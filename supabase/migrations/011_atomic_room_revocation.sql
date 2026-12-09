-- Durable room-seat removal and session revocation are one idempotent transaction.
begin;
create or replace function public.commit_room_revocation(
 p_room_id text,p_expected_version bigint,p_snapshot jsonb,p_token_id text,p_seat_id text,p_reason text,p_expires_at timestamptz
) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare existing jsonb; current_status text; candidate_version bigint;
begin
 candidate_version:=coalesce((p_snapshot->'state'->>'version')::bigint,-1);
 if p_snapshot->'state'->>'roomId' is distinct from p_room_id
 or p_snapshot->'state'->>'status' not in ('waiting','active','ready')
 or candidate_version<>p_expected_version+1 or p_token_id !~ '^tok_[a-f0-9]{24}$'
 or p_expires_at is null then return false; end if;
 perform 1 from public.auction_room_codes where room_id=p_room_id and expired_at is null for update;
 if not found then return false; end if;
 select snapshot_json,status into existing,current_status from public.auction_rooms where room_id=p_room_id for update;
 if current_status='complete' then return false; end if;
 if existing is distinct from p_snapshot then
   if coalesce((existing->'state'->>'version')::bigint,0)>p_expected_version then return false; end if;
   perform public.save_auction_snapshot(p_room_id,p_snapshot->'state'->>'status',p_snapshot,14);
   if not exists(select 1 from public.auction_rooms where room_id=p_room_id and snapshot_json=p_snapshot) then return false; end if;
 end if;
 insert into public.revoked_participant_sessions(token_id,room_id,seat_id,reason,expires_at)
 values(p_token_id,p_room_id,p_seat_id,p_reason,p_expires_at)
 on conflict(token_id) do update set expires_at=greatest(revoked_participant_sessions.expires_at,excluded.expires_at)
 where revoked_participant_sessions.room_id=excluded.room_id;
 if not found then raise exception 'Revocation token belongs to another room'; end if;
 return true;
end; $$;
revoke all on function public.commit_room_revocation(text,bigint,jsonb,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.commit_room_revocation(text,bigint,jsonb,text,text,text,timestamptz) to service_role;
commit;
