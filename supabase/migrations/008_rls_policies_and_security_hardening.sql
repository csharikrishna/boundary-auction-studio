-- Forward security hardening:
-- 1. Restrict Supabase-managed event-trigger function public.rls_auto_enable() from anon/authenticated RPC execution.
-- 2. Add explicit deny-all client RLS policies across service_role-only tables so RLS intent is explicit.
begin;

do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke all on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end $$;

drop policy if exists deny_client_access on public.auction_player_overrides;
create policy deny_client_access on public.auction_player_overrides for all to anon, authenticated using (false) with check (false);

drop policy if exists deny_client_access on public.auction_purchases;
create policy deny_client_access on public.auction_purchases for all to anon, authenticated using (false) with check (false);

drop policy if exists deny_client_access on public.auction_room_codes;
create policy deny_client_access on public.auction_room_codes for all to anon, authenticated using (false) with check (false);

drop policy if exists deny_client_access on public.auction_room_events;
create policy deny_client_access on public.auction_room_events for all to anon, authenticated using (false) with check (false);

drop policy if exists deny_client_access on public.auction_rooms;
create policy deny_client_access on public.auction_rooms for all to anon, authenticated using (false) with check (false);

drop policy if exists deny_client_access on public.player_image_overrides;
create policy deny_client_access on public.player_image_overrides for all to anon, authenticated using (false) with check (false);

drop policy if exists deny_client_access on public.revoked_participant_sessions;
create policy deny_client_access on public.revoked_participant_sessions for all to anon, authenticated using (false) with check (false);

commit;
