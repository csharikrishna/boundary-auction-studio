# Implementation guide

This guide describes the intended path from the local starter to a complete multiplayer auction product.

## 1. Local development loop

1. Use Node.js 22+ and npm 10+.
2. Copy `.env.example` to `.env` in the repository root. The API reads this file.
3. Run `npm install` from the repository root.
4. Run `npm run verify:data` to validate the bundled canonical snapshot.
5. Run `npm run dev` to start the API on port 4000 and Next.js on port 3000.
6. Open `http://localhost:3000`; the dashboard connects to the `STARTER` room.
7. Start a demo auction, select a franchise, place bids and inspect the squad/purse updates.

The frontend defaults to `http://localhost:4000`. To override it, create `apps/web/.env.local` with `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SOCKET_URL` values. Never put secrets in a `NEXT_PUBLIC_` variable.

## 2. Data model boundaries

Keep these concepts separate:

- **Player master record:** relatively stable player attributes and auction metadata.
- **Historical auction snapshot:** captured outcome data for analysis only.
- **Live room:** new draft state, starting purse, current player, timer and room rules.
- **Live bid:** append-only action with actor, team, amount, sequence and timestamp.
- **Purchase:** final sale record after the server closes bidding.

Do not seed a new live team's squad from historical purchases. The current demo room intentionally starts with empty squads and fresh purses.

## 3. Auction invariants

Enforce these rules inside the backend/domain layer and repeat them in database transactions when persistence is added:

1. At most one current player is open per room.
2. A bid is accepted only while the auction is active and before its server deadline.
3. The server computes the bid amount. Never accept a client-supplied amount as authoritative.
4. The first accepted bid equals the base price; later bids increase by the room's configured increment.
5. A team cannot bid beyond its available purse.
6. A team cannot exceed its squad-size or overseas-player cap.
7. A player can be purchased at most once per room.
8. Exactly one terminal outcome is recorded: sold or unsold.
9. A purchase updates the team's purse, spend and squad exactly once.
10. Advancing the queue is allowed only after the current player is finalized.

For production, persist bids and sales in a single database transaction and use an idempotency key for client commands. Add a unique constraint for `(roomId, playerId)` purchases.

## 4. Realtime contract

The browser joins a room with `room:join`. The server sends a complete authoritative `room:state` snapshot. Subsequent server-side transitions broadcast the new snapshot to all sockets in that room.

Recommended production extension:

- `room:join` — authenticated membership join.
- `room:state` — complete current state snapshot.
- `room:error` — non-sensitive validation error.
- `auction:bid:request` — client command with command ID and team selection.
- `auction:bid:accepted` — acknowledgement with bid sequence.
- `auction:event` — append-only event notification.

Do not trust socket payloads for `roomId`, membership, team ownership, bid amount, timer or host permissions. Resolve those from authenticated server-side session data.

## 5. Build order

### Milestone A — Room lifecycle

- Add guest/session identity and signed tokens.
- Create/join room by code and invite URL.
- Add ready state, room capacity and team reservation.
- Add host-only room controls.

Acceptance criteria: two separate browsers can create/join the same room, choose different teams and see the same room state.

### Milestone B — Durable auction engine

- Persist via Supabase (`supabase/migrations/001_auction_studio.sql`) and Redis (`REDIS_URL`).
- Persist rooms, queue order, bids, purchases and events.
- Move timer expiry to a durable worker or recoverable scheduler.
- Add reconnect snapshot and host migration.

Acceptance criteria: restart the API during a live auction; the room can recover without duplicate sales or lost accepted bids.

### Milestone C — Full game UX

- Build lobby, room settings, community, squad and results screens.
- Add mobile-first auction layout and keyboard controls.
- Add reduced-motion preference and accessible focus states.
- Add player search, role filters and team comparison.

Acceptance criteria: users can run a full auction without using API tools or refreshing the browser.

### Milestone D — AI and simulation

- Add automated franchise agents with transparent strategy profiles.
- Add a separately sourced cricket-statistics table.
- Build a role-aware player-value estimator; keep confidence and provenance visible.
- Add replay/simulation tools without mixing synthetic results into historical data.

Acceptance criteria: simulated teams obey all constraints and every recommendation is explainable from available inputs.

## 6. Test checklist before public launch

- [ ] Simultaneous bids for the same player are serialized correctly.
- [ ] Bid arriving at/after deadline is rejected and the player is finalized once.
- [ ] Disconnect/reconnect preserves the same room state.
- [ ] Two API instances broadcast the same state through Redis adapter.
- [ ] API restart recovers the auction deadline and accepted bids.
- [ ] Duplicate request IDs do not create duplicate purchases.
- [ ] A team cannot exceed purse, squad or overseas constraints.
- [ ] No two teams can purchase the same player.
- [ ] Host disconnect transfers authority exactly once.
- [ ] Load, soak and browser compatibility tests pass.
- [ ] Privacy, data rights and branding review is complete.
