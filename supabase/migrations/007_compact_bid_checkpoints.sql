-- Additive transport optimization. Apply after 006; existing RPCs remain compatible.
-- A checked full save establishes a known durable baseline for compact bid-only writes.
begin;
create or replace function public.save_auction_snapshot_checked(p_room_id text,p_status text,p_snapshot jsonb,p_retention_days integer)
returns text language plpgsql security invoker set search_path=public,pg_temp as $$
declare existing jsonb;
begin
 if p_snapshot->'state'->>'roomId' is distinct from p_room_id
 or p_snapshot->'state'->>'status' is distinct from p_status
 or coalesce((p_snapshot->'state'->>'version')::bigint,0)<1 then return 'conflict'; end if;
 perform public.save_auction_snapshot(p_room_id,p_status,p_snapshot,p_retention_days);
 select snapshot_json into existing from public.auction_rooms where room_id=p_room_id;
 if existing=p_snapshot then return 'stored'; end if;
 if coalesce((existing->'state'->>'version')::bigint,0)>(p_snapshot->'state'->>'version')::bigint then return 'superseded'; end if;
 return 'conflict';
end; $$;
revoke all on function public.save_auction_snapshot_checked(text,text,jsonb,integer) from public,anon,authenticated;
grant execute on function public.save_auction_snapshot_checked(text,text,jsonb,integer) to service_role;

-- Deliberately narrow typed checkpoint contract, not arbitrary JSON patch.
-- Only bid fields can change; the entire resulting snapshot remains recoverable
-- by existing readers, exports, archives and rollback clients.
create or replace function public.save_auction_bid_checkpoint(
 p_room_id text,p_base_version bigint,p_version bigint,p_bid_state jsonb,p_total_bids bigint
) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare existing jsonb; candidate jsonb; old_version bigint; current_status text;
begin
 if p_base_version is null or p_version is null or p_total_bids is null
 or p_base_version<1 or p_version<=p_base_version or p_total_bids<0
 or jsonb_typeof(p_bid_state) is distinct from 'object'
 or (p_bid_state - array['version','currentAuction','events','auctionBidCounts']) <> '{}'::jsonb
 or coalesce((p_bid_state->>'version')::bigint,-1)<>p_version
 or jsonb_typeof(p_bid_state->'currentAuction') is distinct from 'object'
 or jsonb_typeof(p_bid_state->'events') is distinct from 'array'
 or (p_bid_state ? 'auctionBidCounts' and jsonb_typeof(p_bid_state->'auctionBidCounts') is distinct from 'object')
 then return false; end if;
 select snapshot_json,status into existing,current_status from public.auction_rooms where room_id=p_room_id for update;
 if existing is null or current_status is distinct from 'active'
 or existing->'state'->>'roomId' is distinct from p_room_id
 or existing->'state'->>'status' is distinct from 'active'
 or existing->'state'->'currentAuction'->'player'->>'id' is distinct from p_bid_state->'currentAuction'->'player'->>'id'
 or existing->'state'->'currentAuction'->>'status' is distinct from p_bid_state->'currentAuction'->>'status'
 or p_total_bids<coalesce((existing->>'totalBids')::bigint,0)
 then return false; end if;
 old_version:=coalesce((existing->'state'->>'version')::bigint,0);
 candidate:=jsonb_set(jsonb_set(existing,'{state}',((existing->'state') - array['version','currentAuction','events','auctionBidCounts']) || p_bid_state),'{totalBids}',to_jsonb(p_total_bids));
 -- Never infer exact equality from a matching version and a partial payload.
 -- A lost response falls back to the checked full save, which proves exact equality.
 if old_version<>p_base_version then return false; end if;
 -- No ownership/ledger/status changes are allowed; avoid re-upserting purchase rows.
 update public.auction_rooms set snapshot_json=candidate,updated_at=now() where room_id=p_room_id;
 return exists(select 1 from public.auction_rooms where room_id=p_room_id and snapshot_json=candidate);
end; $$;
revoke all on function public.save_auction_bid_checkpoint(text,bigint,bigint,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.save_auction_bid_checkpoint(text,bigint,bigint,jsonb,bigint) to service_role;
commit;
