# Open Rooms & Simple Trading Architecture

## Overview

Open matchmaking rooms let players discover and join live public rooms in one click (`GET /api/open-rooms`, `POST /api/open-rooms/autojoin`) while keeping ordinary share-link / invite rooms completely isolated with their existing manual-host lifecycle.

## Opt-in & Discovery Contract

- **Explicit Opt-in**: `RoomSettings.isOpenMatchmaking?: boolean` (accepted on `POST /api/rooms` as `isOpenMatchmaking` or `openRoom`). Forced `false` when `isPrivate`, `isTestRoom`, `TEST`, or `STARTER`. Ordinary share-link rooms without a passcode do **not** appear in `/api/open-rooms` or `/api/open-rooms/autojoin`.
- **Cross-Instance Index**: Open matchmaking room IDs are indexed in Redis (`boundary:open_rooms` set) and backed by Supabase (`auction_rooms`) so discovery works across server instances and restarts.
- **`GET /api/open-rooms`**:
  - Returns `{ rooms: OpenRoomSummary[] }` sorted by human player count descending.
  - Each item includes `roomId`, `status` (`"waiting" | "active" | "ready"`), `players` (human count), `connectedPlayers`, `capacity`, `freeTeams`, `averagePurseLakh`, `startingPurseLakh`, `auctionMode`, `currentLot`, `isOpenMatchmaking: true`, `waitingExpiresAt`, `autoStartAt`, `paused`, `pausedReason`.
  - Excludes private, full, completed, test, expiring, and disbanded rooms.
- **`POST /api/open-rooms/autojoin`**:
  - Body: `{ managerName: string (2–24 chars), roomId?: string, participantId?: string }`.
  - Joins the best matching open room (or the specified `roomId`) atomically via `RoomCoordinator.withRoomMutation`.
  - If `roomId` is omitted and no suitable open room exists, creates a new open matchmaking room with quick-play defaults (`auctionMode: "quick"`, `bidTimerSeconds: 10`, `startingPurseLakh: 12000`, `bidIncrementLakh: 20`, `maxSquadSize: 25`, `maxOverseasPlayers: 8`, `bidIncrementMode: "ipl"`, `autoAdvanceSeconds: 3`, `aiBotsEnabled: false`, `isOpenMatchmaking: true`) and returns HTTP `201` with `created: true`.
  - Preserves existing session when called with a valid `x-participant-id` / `participantId` for that room.
  - Fair mid-auction purse rule: new mid-auction joiners on an empty team receive `min(team.purseLakh, round5(avgRemainingActivePurse))` — never creating money or resetting squads.
  - Error codes: `409` `ROOM_FULL`, `410` `ROOM_DISBANDED`, `404` `ROOM_UNAVAILABLE`, `409` `DUPLICATE_NAME`, `503` `STORAGE_UNAVAILABLE`.

## Open Room Lifecycle (Only for `isOpenMatchmaking === true`)

| Phase / Condition | Timing Constant | Behavior |
|---|---|---|
| Waiting, `< 2` humans | `OPEN_ROOM_WAIT_DISBAND_MS = 120_000` (120s) | Exposes `waitingExpiresAt`. If still `< 2` humans when elapsed, atomically disbands via `RoomCoordinator`. |
| Waiting, `>= 2` humans | `OPEN_ROOM_AUTO_START_MS = 15_000` (15s) | Clears `waitingExpiresAt`, sets `autoStartAt` (bumped to `>= now + 5s` if a late joiner enters near expiry), and auto-starts auction when elapsed. |
| Active/Ready inactivity warn | `OPEN_ROOM_INACTIVITY_WARN_MS = 120_000` (2m) | Sets `inactivityWarningAt` and `inactivityPauseAt`, emits `INACTIVITY_WARNING`. |
| Active/Ready inactivity pause | `OPEN_ROOM_INACTIVITY_PAUSE_MS = 180_000` (3m) | Pauses auction with `pausedReason: "inactivity"`. |
| Meaningful activity | — | **Only** bids and auction host actions (`start`, `resume`, `updateSettings`, `skip`, `next`) reset `lastMeaningfulActivityAt`. Reads, heartbeats, presence, and chat do **not** reset it. |
| All humans disconnected | `OPEN_ROOM_DISCONNECT_GRACE_MS = 120_000` (120s) | Sets `allDisconnectedAt` and `disbandAt`. Rejoining during grace clears both and recovers safely. Elapsing grace atomically disbands. |

## Disbanding & Durable Tombstones

- Disbanding executes under the room coordinator's distributed lock so `autojoin` / `join` vs. disband races resolve atomically.
- Connected clients receive the Socket.IO `"room:disbanded"` event (`{ roomId, reason, at }`), and subsequent `GET /api/rooms/:roomId` or `room:join` requests receive HTTP `410` / `{ ok: false, disbanded: true }`.
- Redis deletes `boundary:room:<roomId>`, removes from `boundary:open_rooms`, and writes `boundary:disbanded:<roomId>` (`OPEN_ROOM_TOMBSTONE_TTL_SECONDS = 86400`).
- Supabase migration `009_open_rooms_and_tombstones.sql` adds `public.disband_auction_room(p_room_id)`, which sets `auction_room_codes.expired_at = now()` and deletes the `auction_rooms` row so `guard_auction_archive()` / `guard_expired_event()` triggers block any delayed writes or cold restores.

## Trading & Swapping Server Authority

- All cash market and swap mutations run inside `RoomCoordinator.withTradeMutation` (distributed lock + Redis pending-trade barrier + Supabase `commit_trade_snapshot` version check).
- Optimistic revision checks (`expectedRevision`, `expectedOfferRevision`, `expectedPriceLakh`) reject stale offers/proposals; idempotent `confirm` / `accept` retries return `noop: true` without double settlement.
- Clear domain errors are returned for insufficient purse (accounting for live bid reservations), squad/overseas limits, locked/committed players, self-purchases, and closed trade windows.
