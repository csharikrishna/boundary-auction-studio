-- Isolated disposable Postgres only, never run against production.
begin;
do $$
declare snap jsonb:='{"state":{"version":1},"purchases":[]}'::jsonb;
begin
 if not public.reserve_auction_room_code('ARCH01') then raise exception 'first reservation failed'; end if;
 if public.reserve_auction_room_code('ARCH01') then raise exception 'duplicate reservation accepted'; end if;
 perform public.save_auction_snapshot('ARCH01','active',snap,7);
 perform public.save_auction_snapshot('ARCH01','complete','{"state":{"version":2},"purchases":[]}'::jsonb,7);
 perform public.save_auction_snapshot('ARCH01','active','{"state":{"version":999},"purchases":[]}'::jsonb,7);
 if not exists(select 1 from public.auction_rooms where room_id='ARCH01' and status='complete' and finalized_version=2 and expires_at-completed_at=interval '7 days') then raise exception 'terminal state overwritten'; end if;
 perform public.save_auction_snapshot('ACTIVE1','active',snap,7);
 -- Legacy historical archive with an already-past expiry: simulate old row before guard is applied.
 insert into public.auction_rooms(room_id,status,snapshot_json,completed_at,expires_at) values('EXPIRE1','complete',snap,now()-interval '15 days',now()-interval '1 day');
 if not public.is_auction_room_expired('EXPIRE1') then raise exception 'expiry not recognized'; end if;
 insert into public.auction_room_events(room_id,version,event_type,event_key) values('EXPIRE1',1,'TEST','test-expire-event');
 perform public.cleanup_auction_archives();
 if exists(select 1 from public.auction_rooms where room_id='EXPIRE1') or exists(select 1 from public.auction_room_events where room_id='EXPIRE1') then raise exception 'cleanup failed'; end if;
 if not exists(select 1 from public.auction_rooms where room_id='ACTIVE1') then raise exception 'active room deleted'; end if;
 if public.reserve_auction_room_code('EXPIRE1') then raise exception 'expired code reused'; end if;
 perform public.save_auction_snapshot('EXPIRE1','active',snap,7);
 insert into public.auction_room_events(room_id,version,event_type,event_key) values('EXPIRE1',2,'TEST','late-event');
 if exists(select 1 from public.auction_rooms where room_id='EXPIRE1') or exists(select 1 from public.auction_room_events where room_id='EXPIRE1') then raise exception 'expired room resurrected'; end if;
end $$;
rollback;

-- Trade RPC: same-snapshot retries are idempotent, stale/equal conflicting versions fail.
begin;
do $$
declare first jsonb:='{"state":{"roomId":"TRADEQA","version":1,"status":"active"},"purchases":[]}'::jsonb;
next_snap jsonb:='{"state":{"roomId":"TRADEQA","version":2,"status":"active"},"purchases":[{"playerId":"qa1","playerName":"Test player","teamCode":"MI","priceLakh":475,"bidCount":1}]}'::jsonb;
begin
 if not public.reserve_auction_room_code('TRADEQA') then raise exception 'reservation failed'; end if;
 perform public.save_auction_snapshot('TRADEQA','active',first,14);
 if not public.commit_trade_snapshot('TRADEQA',1,next_snap) then raise exception 'commit rejected'; end if;
 if not public.commit_trade_snapshot('TRADEQA',1,next_snap) then raise exception 'same commit retry failed'; end if;
 if public.commit_trade_snapshot('TRADEQA',1,jsonb_set(next_snap,'{purchases,0,priceLakh}','500')) then raise exception 'conflicting commit accepted'; end if;
 if public.commit_trade_snapshot('OTHER1',1,next_snap) then raise exception 'cross-room commit accepted'; end if;
 perform public.save_auction_snapshot('TRADEQA','active',jsonb_set(next_snap,'{purchases,0,priceLakh}','999'),14);
 if not exists(select 1 from public.auction_rooms where room_id='TRADEQA' and snapshot_json=next_snap) then raise exception 'equal-version ordinary writer overwrote committed trade'; end if;
 if not exists(select 1 from public.auction_purchases where room_id='TRADEQA' and player_id='qa1' and team_code='MI' and price_lakh=475) then raise exception 'atomic purchase projection missing'; end if;
end $$;
rollback;

-- Forward reconciliation protects both RPC signatures and skips unchanged purchase updates.
begin;
do $$
declare first jsonb:='{"state":{"roomId":"RECON01","version":1,"status":"active"},"purchases":[{"playerId":"qa2","playerName":"Test player","teamCode":"MI","priceLakh":475,"bidCount":1}]}'::jsonb;
 next_snap jsonb;
 before_tid tid;
 after_tid tid;
 report jsonb;
begin
 if not public.reserve_auction_room_code('RECON01') then raise exception 'reservation failed'; end if;
 perform public.save_auction_snapshot('RECON01','active',first,14);
 select ctid into strict before_tid from public.auction_purchases where room_id='RECON01' and player_id='qa2';
 next_snap:=jsonb_set(first,'{state,version}','2');
 perform public.save_auction_snapshot('RECON01','active',next_snap,14);
 select ctid into strict after_tid from public.auction_purchases where room_id='RECON01' and player_id='qa2';
 if before_tid is distinct from after_tid then raise exception 'unchanged purchase row rewritten'; end if;
 perform public.save_auction_snapshot('RECON01','active',jsonb_set(next_snap,'{purchases,0,priceLakh}','999'));
 if not exists(select 1 from public.auction_rooms where room_id='RECON01' and snapshot_json=next_snap) then raise exception 'legacy equal-version writer bypassed fence'; end if;
 next_snap:=jsonb_set(jsonb_set(next_snap,'{state,version}','3'),'{purchases,0,teamCode}',to_jsonb('CSK'::text));
 if not public.commit_trade_snapshot('RECON01',2,next_snap) then raise exception 'trade commit failed after reconciliation'; end if;
 if not exists(select 1 from public.auction_purchases where room_id='RECON01' and player_id='qa2' and team_code='CSK') then raise exception 'changed purchase not projected'; end if;
 update public.auction_rooms set updated_at=now()-interval '48 hours' where room_id='RECON01';
 report:=public.compact_auction_storage(12);
 if report->>'dryRun' is distinct from 'true' or coalesce((report->>'candidateStaleRooms')::bigint,0)<1 or report->>'deletedStaleRooms' is distinct from '0' then raise exception 'compaction not inspection-only'; end if;
 if not exists(select 1 from public.auction_rooms where room_id='RECON01' and snapshot_json=next_snap) then raise exception 'compaction deleted unfinished room'; end if;
 if not exists(select 1 from public.auction_room_codes where room_id='RECON01' and expired_at is null) then raise exception 'compaction removed reservation'; end if;
 if public.reserve_auction_room_code('RECON01') then raise exception 'room code reused'; end if;
end $$;
rollback;

-- Compact bid checkpoint must reconstruct the exact durable snapshot, reject
-- stale/conflicting versions and never modify the ownership ledger.
begin;
do $$
declare base jsonb:='{"state":{"roomId":"BIDQA01","status":"active","version":1,"paused":false,"currentAuction":{"player":{"id":"p1"},"status":"active","currentBidLakh":100},"events":[],"auctionBidCounts":{},"teams":[{"code":"CSK","purseLakh":12000}]},"purchases":[{"playerId":"p2","playerName":"Test","teamCode":"MI","priceLakh":200,"bidCount":1}],"queue":[{"id":"p1"}],"totalBids":0}'::jsonb;
 patch jsonb:='{"version":2,"currentAuction":{"player":{"id":"p1"},"status":"active","currentBidLakh":125},"events":[{"id":"b1"}],"auctionBidCounts":{"CSK":1}}'::jsonb;
 expected jsonb;
 before_tid tid;
 after_tid tid;
begin
 if not public.reserve_auction_room_code('BIDQA01') then raise exception 'reservation failed'; end if;
 if public.save_auction_snapshot_checked('BIDQA01','active',base,14)<>'stored' then raise exception 'checked base failed'; end if;
 select ctid into strict before_tid from public.auction_purchases where room_id='BIDQA01' and player_id='p2';
 expected:=jsonb_set(jsonb_set(base,'{state}',(base->'state') || patch),'{totalBids}','1');
 if not public.save_auction_bid_checkpoint('BIDQA01',1,2,patch,1) then raise exception 'compact save failed'; end if;
 if not exists(select 1 from public.auction_rooms where room_id='BIDQA01' and snapshot_json=expected) then raise exception 'compact snapshot differs from full snapshot'; end if;
 select ctid into strict after_tid from public.auction_purchases where room_id='BIDQA01' and player_id='p2';
 if before_tid is distinct from after_tid then raise exception 'compact write touched purchases'; end if;
 if public.save_auction_bid_checkpoint('BIDQA01',1,2,patch,1) then raise exception 'stale compact write accepted'; end if;
 if public.save_auction_snapshot_checked('BIDQA01','active',expected,14)<>'stored' then raise exception 'lost-response full verification failed'; end if;
 if public.save_auction_snapshot_checked('BIDQA01','active',base,14)<>'superseded' then raise exception 'old full checkpoint not fenced'; end if;
 if public.save_auction_snapshot_checked('BIDQA01','active',jsonb_set(expected,'{totalBids}','99'),14)<>'conflict' then raise exception 'equal-version conflict not rejected'; end if;
 if public.save_auction_bid_checkpoint('BIDQA01',2,3,jsonb_set(patch,'{version}','3') || '{"teams":[]}',2) then raise exception 'arbitrary state patch accepted'; end if;
 if public.save_auction_bid_checkpoint('BIDQA01',2,3,jsonb_set(jsonb_set(patch,'{version}','3'),'{currentAuction,player,id}',to_jsonb('wrong'::text)),2) then raise exception 'different lot accepted'; end if;
end $$;
rollback;

-- Disband tombstones must reject ordinary and checked snapshots, including delayed
-- writes with a larger revision. The trigger serializes against the room-code row.
begin;
do $$
declare first jsonb:='{"state":{"roomId":"DISQA01","version":1,"status":"active"},"purchases":[]}'::jsonb;
 late jsonb;
begin
 if not public.reserve_auction_room_code('DISQA01') then raise exception 'reservation failed'; end if;
 if public.save_auction_snapshot_checked('DISQA01','active',first,14)<>'stored' then raise exception 'initial save failed'; end if;
 perform public.disband_auction_room('DISQA01');
 late:=jsonb_set(first,'{state,version}','999');
 perform public.save_auction_snapshot('DISQA01','active',late,14);
 if public.save_auction_snapshot_checked('DISQA01','active',late,14)='stored' then raise exception 'disbanded checked save accepted'; end if;
 if exists(select 1 from public.auction_rooms where room_id='DISQA01') then raise exception 'disbanded room resurrected'; end if;
 if not public.is_auction_room_expired('DISQA01') then raise exception 'tombstone lost'; end if;
end $$;
rollback;

-- Atomic session removal: retries preserve exact snapshot and token ledger together.
begin;
do $$
declare first jsonb:='{"state":{"roomId":"REVQA01","status":"waiting","version":1},"purchases":[]}'::jsonb;
 candidate jsonb;
 token text:='tok_1234567890abcdef12345678';
begin
 if not public.reserve_auction_room_code('REVQA01') then raise exception 'reservation failed'; end if;
 perform public.save_auction_snapshot('REVQA01','waiting',first,14);
 candidate:=jsonb_set(first,'{state,version}','2');
 if not public.commit_room_revocation('REVQA01',1,candidate,token,'seat_example','test',now()+interval '30 days') then raise exception 'atomic revocation rejected'; end if;
 if not public.commit_room_revocation('REVQA01',1,candidate,token,'seat_example','test',now()+interval '30 days') then raise exception 'revocation retry rejected'; end if;
 if not exists(select 1 from public.auction_rooms where room_id='REVQA01' and snapshot_json=candidate) or not exists(select 1 from public.revoked_participant_sessions where token_id=token and room_id='REVQA01') then raise exception 'atomic revocation incomplete'; end if;
 if public.commit_room_revocation('REVQA01',1,jsonb_set(candidate,'{state,status}','"active"'),'tok_aaaaaaaaaaaaaaaaaaaaaaaa',null,'conflict',now()+interval '30 days') then raise exception 'conflicting revocation accepted'; end if;
 if exists(select 1 from public.revoked_participant_sessions where token_id='tok_aaaaaaaaaaaaaaaaaaaaaaaa') then raise exception 'rejected candidate revoked token'; end if;
end $$;
rollback;


-- Verify actual catalog privileges after every supported migration history.
do $$
declare relation_name text; principal text; relation_oid oid; fn record;
begin
 foreach relation_name in array array[
  'auction_rooms','auction_purchases','auction_player_overrides','player_image_overrides',
  'auction_room_events','revoked_participant_sessions','auction_room_codes'
 ] loop
  relation_oid:=to_regclass('public.'||relation_name);
  if relation_oid is null or not exists(select 1 from pg_class where oid=relation_oid and relrowsecurity) then
    raise exception 'RLS missing on %',relation_name;
  end if;
  foreach principal in array array['anon','authenticated'] loop
   if has_table_privilege(principal,relation_oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
     raise exception 'Unexpected table privilege: % on %',principal,relation_name;
   end if;
  end loop;
  if not has_table_privilege('service_role',relation_oid,'SELECT') then raise exception 'Service read privilege missing on %',relation_name; end if;
  if not exists(select 1 from pg_policies where schemaname='public' and tablename=relation_name and policyname='deny_client_access') then
    raise exception 'Explicit deny policy missing on %',relation_name;
  end if;
 end loop;
 for fn in select p.oid,p.proname,p.prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in (
   'save_auction_snapshot','save_auction_snapshot_checked','save_auction_bid_checkpoint',
   'commit_trade_snapshot','commit_room_revocation','reserve_auction_room_code',
   'is_auction_room_expired','cleanup_auction_archives','compact_auction_storage','disband_auction_room')
 loop
  if fn.prosecdef then raise exception 'Unexpected security definer: %',fn.proname; end if;
  if has_function_privilege('anon',fn.oid,'EXECUTE') or has_function_privilege('authenticated',fn.oid,'EXECUTE') then
   raise exception 'Unexpected client RPC execute: %',fn.proname;
  end if;
  if not has_function_privilege('service_role',fn.oid,'EXECUTE') then raise exception 'Service RPC privilege missing: %',fn.proname; end if;
 end loop;
 raise notice 'Database client isolation and service-role RPC privileges verified';
end $$;
