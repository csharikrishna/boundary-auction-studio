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
