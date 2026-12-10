# infra

<!-- boundary-docs:begin -->
## Module ownership

Coordination, durable storage, credentials, resource telemetry, and webhook delivery.

- `roomCoordinator.ts`: Serializes per-room mutations (`localChains`, max `32`/room, `512` total), enforces distributed Redis locks (`boundary:lock:<roomId>`, 30s TTL, 1.5s acquire deadline), runs tick leases (`boundary:ticklease:<roomId>`, 8s TTL, 3s local cache), reconciles multi-tab presence, coordinates pending trade/revocation/disband barriers, and fans out Socket.IO/revocation events via `boundary:ws:fanout`.
- `redisCache.ts`: Implements Redis hot state and in-memory fallback (`LOCAL_CACHE_MAX_BYTES`, default 32 MiB, cap 96 MiB, max 500 disposable entries). In `mode === "redis"`, locks, leases, shared quotas (`consumeSharedQuota`), `commitRoomSnapshot`, `getSharedJson`, revocations, tombstones, and presence (`renewPresenceLease` / `releasePresenceLease` / `countActivePresence`) fail closed when Redis is disconnected; `subscribe()` attaches `localBus` temporarily and upgrades to Redis Pub/Sub on `ready`. Lua `snapshotFence` prevents stale or conflicting same-version overwrites.
- `supabaseStore.ts`: PostgREST HTTPS client (`3500ms` timeout, 3 attempts with `200ms`/`400ms` backoff on 5xx/429, fail-fast on 4xx). Supports checked full snapshots (`save_auction_snapshot_checked`), optional compact bid checkpoints (`ENABLE_COMPACT_BID_CHECKPOINTS=true` -> `save_auction_bid_checkpoint`, max 250 baselines, cleared on `disbandRoom`), atomic trade/revocation/disband RPCs, `loadRoomEvents` with `Number.isFinite` bounds, and `ping()` with response body cancellation. See [database schema](../../../../docs/DATABASE.md).
- `auditQueue.ts`: Per-room fair round-robin `RoomAuditQueue` + amortized O(1) `AuditQueue` for non-blocking audit event batching (max 64 items per batch, exponential backoff up to 30s per failed room).
- `bidCheckpoint.ts`: Computes SHA-256 `invariantHash` over non-bid snapshot fields so `save_auction_bid_checkpoint` only runs when lot/status/teams/settings are unchanged.
- `participantSession.ts`: Issues and verifies HMAC-SHA256 `p2` participant tokens and `r2` room-access tokens (7-day default TTL, 24h rotation threshold, `tok_<24-hex>` revocation IDs) and `scrypt1` passcode hashes (`MAX_PASSCODE_WORK = 4`). Logs a one-time production warning if `PARTICIPANT_SESSION_SECRET`, `IMPORT_ADMIN_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are all unset.
- `resourceMonitor.ts`: Tracks Render Free tier limits (512 MB RAM, warn 384 MB, critical 460 MB; 5 GB/mo default outbound estimate, event-loop p50/p95, 60-sample history).
- `webhookDelivery.ts`: SSRF-hardened HTTPS webhook delivery (`BlockList` for private/reserved IPv4/IPv6, 2s DNS timeout, 4s POST timeout, 8192 B max payload, no redirects).
- `env.ts`: Central server environment loader (`loadServerEnv`) and CORS origin evaluator (`buildCorsOriginChecker`).

## Redis key namespaces & TTLs

| Key / Pattern | Type | TTL / Lifecycle | Purpose |
| --- | --- | --- | --- |
| `boundary:room:<ROOM>` | JSON string | 6h active, 20m complete, 1h test | Fenced shared room snapshot |
| `boundary:lock:<ROOM>` | String (`ownerToken`) | 30s (`PX 30000`) | Per-room distributed mutation lock |
| `boundary:ticklease:<ROOM>` | String (`instanceId`) | 8s (`PX 8000`) | Single-owner tick & presence sweep lease |
| `boundary:trade-pending:<ROOM>` | JSON string | Cleared on commit/recovery | Durable barrier for trade / revocation / disband |
| `boundary:disbanded:<ROOM>` | String (`"1"`) | 24h (`OPEN_ROOM_TOMBSTONE_TTL_SECONDS`) | Disband tombstone blocking resurrection |
| `boundary:open_rooms` | Set | Persistent while active | Open matchmaking room IDs |
| `boundary:presence:<ROOM>:<PID>` | ZSET (`worker:conn` -> exp) | `PEXPIRE` >= 5s (default 45s) | Multi-tab/multi-worker presence leases |
| `boundary:revoked:<TOK>` | String (`"1"`) | Credential remaining TTL (>= 60s) | Revoked participant token marker |
| `boundary:revocation-index:v1` | String (`"1"`) | Persistent | Readiness marker after DB revocation preload |
| `boundary:limit:<SHA256>` | Counter | `windowMs` (`PEXPIRE`) | O(1) rate-limit window |
| `boundary:quota:<SHA256>` | Counter | `windowMs` (`PX`) | Fail-closed shared resource quota |
| `boundary:ws:fanout` | Pub/Sub channel | Ephemeral | Cross-instance WS & revocation fan-out |

See [repository architecture](../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- auditQueue.ts
- bidCheckpoint.ts
- env.ts
- participantSession.ts
- redisCache.ts
- resourceMonitor.ts
- roomCoordinator.ts
- supabaseStore.ts
- webhookDelivery.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
