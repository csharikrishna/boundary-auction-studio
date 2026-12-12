# API and realtime contract

Base URL: `http://localhost:4000`

## REST

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness check |
| GET | `/api/dashboard` | Historical auction KPIs |
| GET | `/api/teams` | Historical team summary |
| GET | `/api/players?q=&role=&set=&limit=&offset=` | Search player pool |
| GET | `/api/purchases?team=&limit=` | Historical purchases, sorted by price |
| GET | `/api/rooms/:roomId` | Current live room state |
| POST | `/api/rooms` | Create a room with custom rules |
| POST | `/api/rooms/:roomId/start` | Start a waiting room |
| POST | `/api/rooms/:roomId/bid` | Place a bid: `{ "teamCode": "PBKS" }` |
| POST | `/api/rooms/:roomId/next` | Advance after sold/unsold resolution |
| POST | `/api/admin/players` | Add a new canonical player to Player Gallery & live rooms |
| PATCH | `/api/admin/players/:playerId` | Edit player metadata, pricing & classifications live |
| POST | `/api/admin/player-images/:playerId/upload` | Upload & optimize a player portrait to WebP |
| POST | `/api/admin/import-xlsx` | Validate an uploaded workbook (`multipart/form-data`, field `file`) |

Room creation body fields are optional. Defaults: 10-second bid timer, ₹120 crore purse, ₹20 lakh increment, 25-player squad and 8 overseas-player cap.

For production, set `IMPORT_ADMIN_KEY` and send it in the `x-admin-key` header. In development, local workbook previews are allowed without the key.

## Socket.IO

Connect to `http://localhost:4000` and emit:

```ts
socket.emit("room:join", { roomId: "STARTER" });
```

Server events:

- `room:state` — authoritative room state after joins, bids, timer closure and next-player transitions.
- `room:error` — validation or room error for this socket.

Optional client command:

```ts
socket.emit("auction:bid", { roomId: "STARTER", teamCode: "PBKS" });
```

The web starter uses REST for mutations and Socket.IO for room-state synchronization. Avoid sending the same bid over REST and Socket.IO; choose one transport per user action.

## Room state shape (simplified)

```json
{
  "roomId": "STARTER",
  "status": "active",
  "settings": {
    "bidTimerSeconds": 10,
    "startingPurseLakh": 12000,
    "bidIncrementLakh": 20,
    "maxSquadSize": 25,
    "maxOverseasPlayers": 8
  },
  "currentPlayerIndex": 0,
  "currentAuction": {
    "player": { "id": "pat-cummins", "name": "Pat Cummins" },
    "status": "active",
    "currentBidLakh": 200,
    "highestTeamCode": null,
    "bidCount": 0,
    "deadlineAt": 0
  }
}
```

All price fields ending in `Lakh` are integer rupees-lakh units. Convert to crore only for display (`lakh / 100`).

## Player image enrichment

- `GET /api/players/:id/images` returns the image manifest record for a canonical player ID. Unknown players return 404; players without images return `status: pending` and an empty `images` array.
- `GET /api/player-images/status` returns manifest totals (`players`, `completed`, `withImages`, `downloaded`, `pending`, `failed`) and its last generation timestamp.

The manifest is written by `scripts/scrape-player-images.mjs`. Downloaded media is served by the Next.js static `public/player-images` directory. External preview URLs may fail or expire; the UI provides an initials fallback.

## Championship results

New rooms carry `resultPolicy: championship-v1` and a server-projected `resultPreview` before completion; finalized room snapshots and authorized archive responses include optional `result` (outcome, targets, processed lots, competing squads, leader codes, awards). Archive rankings include the stored breakdown, manager, evidence coverage, and projected scoring lineup. Older archives do not contain a championship result. Rank 0 means unranked (empty squad). No new route or access policy. See [championship results](CHAMPIONSHIP-RESULTS.md).

## Recoverable manager enrollment

The updated frontend requests `POST /api/rooms/:roomId/sessions/prepare` first (existing private-room access checks apply). Its signed, expiring credential is unclaimed and grants no manager authority. The client persists it locally before calling join or rotate with `preparedCredential`. The server validates room, expiry, revocation and existing seat ownership under the room mutation coordinator. Legacy clients may omit it.

If the response is lost, the client reads the room with the prepared credential in the normal participant header. Only server-confirmed membership permits promoting that credential. Never replay a bid, trade, join or rotation solely because a response was lost. Deploy compatible backend before the new frontend. See [recovery and PWA](PLAYER-RECOVERY-PWA.md).

## Franchise release and takeover

`POST /api/rooms/:roomId/participants/:seatId/revoke` accepts optional `{ "onlyAway": true }` for normal vacancy release. This requires the host, a server-marked disconnected target outside the 60-second grace, and no active shared presence lease. An omitted/false flag retains the existing explicit moderation contract. The target's old credential is revoked atomically with its seat. A later join may claim the vacant team; team assets and bid obligations are not reset. Direct live-room GET includes `viewerSeatId: null` for nonmembers; broadcasts still omit personalized identity.
