-- Open matchmaking room tombstone & discovery support.
-- Marks disbanded open rooms in auction_room_codes (expired_at = now()) and removes
-- their active snapshot row so delayed writes or cold restores cannot resurrect them.
begin;

create or replace function public.disband_auction_room(p_room_id text)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if p_room_id !~ '^[A-Z0-9-]{4,16}$' then
    return;
  end if;
  insert into public.auction_room_codes(room_id, expired_at)
  values (p_room_id, now())
  on conflict (room_id) do update
    set expired_at = coalesce(public.auction_room_codes.expired_at, now());
  delete from public.auction_rooms where room_id = p_room_id;
end;
$$;

revoke all on function public.disband_auction_room(text) from public, anon, authenticated;
grant execute on function public.disband_auction_room(text) to service_role;

commit;
