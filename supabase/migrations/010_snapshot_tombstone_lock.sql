-- Serialize snapshot creation against disband/expiry using the durable room-code row.
-- Preserve the historical trigger contract and existing completed-archive immutability.
begin;
create or replace function public.guard_auction_archive()
returns trigger language plpgsql set search_path=public,pg_temp as $$
declare tombstone timestamptz;
begin
 if tg_op='UPDATE' and old.status='complete' then return null; end if;
 insert into public.auction_room_codes(room_id) values(new.room_id) on conflict do nothing;
 select expired_at into tombstone from public.auction_room_codes where room_id=new.room_id for share;
 if not found or tombstone is not null then return null; end if;
 if new.status='complete' then
   new.completed_at=coalesce(new.completed_at,now());
   new.expires_at=coalesce(new.expires_at,new.completed_at+interval '14 days');
   new.finalized_version=coalesce((new.snapshot_json->'state'->>'version')::bigint,0);
 end if;
 return new;
end; $$;
commit;
