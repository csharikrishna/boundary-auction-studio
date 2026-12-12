begin read only;
-- Read-only operator and CI verification. No application rows or credentials are read.
do $$
declare relation_name text; principal text; relation_oid oid; fn record; required_rpc text;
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
  if not exists(select 1 from pg_policies where schemaname='public' and tablename=relation_name and policyname='deny_client_access' and qual='false' and with_check='false') then
    raise exception 'Explicit deny policy missing on %',relation_name;
  end if;
 end loop;
 foreach required_rpc in array array[
   'save_auction_snapshot','save_auction_snapshot_checked','save_auction_bid_checkpoint',
   'commit_trade_snapshot','commit_room_revocation','reserve_auction_room_code',
   'is_auction_room_expired','cleanup_auction_archives','compact_auction_storage','disband_auction_room'
 ] loop
  if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=required_rpc) then
   raise exception 'Required RPC missing: %',required_rpc;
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
rollback;
