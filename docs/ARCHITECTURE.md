<!-- boundary-docs:begin -->
# Architecture & module boundaries

Read the [documentation index](README.md), [database schema](DATABASE.md), and [root agent instructions](../AGENTS.md). See [module contracts](MODULE-CONTRACTS.md) for ownership, mutation lifecycle and allowed dependencies. The repository has two application workspaces, an offline data/script layer and SQL migrations. The source tree is authoritative; the per-folder maps identify current files.

## System topology

```mermaid
flowchart TD
    Browser["Next.js browser client"] -->|REST and Socket.IO| API["Express and Socket.IO"]
    API --> Coordinator["Room coordinator"]
    Coordinator --> Engine["Auction domain"]
    Engine --> Mutation["Mutation session and staged commits"]
    Engine --> Snapshots["Snapshot lifecycle and recovery"]
    Engine --> Publication["Versioned publication ports"]
    Engine --> AI["IPL adapter and generic AI"]
    Engine --> Trade["Trading domain"]
    Coordinator --> Redis["Redis hot state and leases"]
    Coordinator --> DB["Supabase durable storage"]
    Browser --> CDN["Cloudflare Worker and image assets"]
    Browser <-->|Direct WebRTC audio| Peer["Other browser"]
    Browser -. voice signaling .-> API
```

## 1. Five-tier data architecture

```mermaid
flowchart LR
    T1["Tier 1: Browser State (React hooks, poolValidators LRU, SW cache)"]
    T2["Tier 2: Cloudflare Edge (Worker public JSON cache + R2/Assets images)"]
    T3["Tier 3: Render Node (AuctionEngine in-memory rooms + RoomAuditQueue)"]
    T4["Tier 4: Redis Hot State (Locks, tick/presence leases, snapshots, tombstones, pub/sub)"]
    T5["Tier 5: Supabase Postgres (auction_rooms, purchases, events, revocations, room_codes)"]
    T1 -->|"Private REST / WS"| T3
    T1 -->|"Public GET /edge-api/* and /player-images/*"| T2
    T2 -->|"Cache miss / revalidate"| T3
    T3 -->|"Fenced locks, leases, snapshots"| T4
    T3 -->|"Checked RPCs and async audit batch"| T5
```

## 2. Request & media routing (Browser -> Cloudflare -> Render -> Redis -> Supabase)

```mermaid
flowchart TD
    B["Browser Client"] -->|"edgeRequest (public paths, credentials: omit)"| CF["Cloudflare CDN Worker"]
    B -->|"request / Socket.IO (with p2, r2 headers)"| RN["Render Express + Socket.IO"]
    CF -->|"HIT / STALE (within TTL)"| B
    CF -->|"MISS / BYPASS (strip auth, 3.5s/4s timeout)"| RN
    CF -->|"403 if auth headers present"| B
    RN -->|"RoomCoordinator lock + Lua snapshotFence"| RD["Redis (Upstash / ioredis)"]
    RN -->|"PostgREST HTTPS (service_role, 3.5s timeout)"| SB["Supabase PostgreSQL"]
```

## 3. Mutation & persistence sequence

```mermaid
sequenceDiagram
    participant C as Client
    participant T as HTTP / Socket Gateway
    participant RC as RoomCoordinator
    participant E as AuctionEngine
    participant R as Redis
    participant S as Supabase

    C->>T: Command (p2, expected version/revision)
    T->>RC: withRoomMutation(roomId, fn, opts)
    RC->>R: SET boundary:lock:roomId token PX 30000 NX
    R-->>RC: Lock acquired
    RC->>R: readRoomForMutation (pending barrier + newer snapshot)
    RC->>T: authorize() (participant + revocation check)
    RC->>E: prepareBidMutation / prepareTradeMutation / prepareGeneralMutation
    alt Trade or Revocation (durable barrier)
        RC->>R: markPendingTrade(boundary:trade-pending:roomId)
        RC->>S: commit_trade_snapshot / commit_room_revocation
        S-->>RC: true
    end
    RC->>R: commitRoomSnapshot (Lua lock + version + tombstone fence)
    RC->>E: commitPrepared*(prepared)
    RC->>R: clearPendingTrade (if durable barrier)
    RC->>R: DEL boundary:lock:roomId (if owner matches)
    E-->>C: Versioned delta / room:state (via Socket.IO + Redis pub/sub)
```

## 4. Distributed lock & fencing

```mermaid
flowchart TD
    Start["Mutation arrives at RoomCoordinator"] --> Chain["Per-room localChains FIFO (max 32/room, 512 total)"]
    Chain --> Lock["Acquire Redis SET NX PX 30000 (1.5s deadline, 15-80ms backoff)"]
    Lock -->|Failed| Busy["Reject: Room temporarily busy"]
    Lock -->|Acquired| Fence1["Check boundary:disbanded:roomId + pending barrier"]
    Fence1 --> Fence2["Sync shared snapshot if Redis version > local version"]
    Fence2 --> Stage["Stage candidate in MutationSession (synchronous)"]
    Stage --> CommitR["Redis Lua commitRoomSnapshot: verify NOT disbanded AND lock == owner AND snapshotFence(old, new)"]
    CommitR -->|Rejected| Rollback["Restore pre-candidate state; throw conflict"]
    CommitR -->|Accepted| CommitE["Install state in AuctionEngine and publish deltas"]
    CommitE --> Release["Lua DEL lock only if GET == ownerToken"]
```

## 5. Cold recovery & crash reconciliation

```mermaid
flowchart TD
    Req["Request hits node without room in memory"] --> Lock["recoverMissingRoom acquires boundary:lock:roomId"]
    Lock --> Barrier{"Pending barrier in boundary:trade-pending:roomId?"}
    Barrier -->|Disband| RecDisband["Run supabase.disbandRoom + commitRoomDisband; throw disbanded"]
    Barrier -->|Trade / Revocation| RecTx["Compare Supabase snapshot vs pending; commit or clear barrier"]
    Barrier -->|None| CheckRedis{"Snapshot in Redis?"}
    CheckRedis -->|Yes| HydrateR["Hydrate AuctionEngine from Redis snapshot"]
    CheckRedis -->|No| CheckDB["Load auction_rooms or latest auction_room_events checkpoint from Supabase"]
    CheckDB --> Replay["Replay trailing auction_room_events (version > snapshot.version)"]
    Replay --> WriteR["commitRoomSnapshot to Redis (6h active / 20m complete TTL)"]
    WriteR --> HydrateR
```

## 6. Disband & tombstone sequence

```mermaid
sequenceDiagram
    participant H as Host Client
    participant RC as RoomCoordinator
    participant R as Redis
    participant S as Supabase
    participant E as AuctionEngine

    H->>RC: Disband open room
    RC->>R: Acquire boundary:lock:roomId
    RC->>R: markPendingTrade(kind: "disband")
    RC->>S: RPC disband_auction_room(roomId)
    Note over S: Upserts auction_room_codes.expired_at = now() and deletes auction_rooms
    S-->>RC: Confirmed
    RC->>S: Clear compact bid baseline cache
    RC->>R: commitRoomDisband (SET boundary:disbanded:roomId EX 86400, DEL room/pending, SREM open_rooms)
    RC->>E: commitPreparedGeneral (evict room + emit room:disbanded)
    E-->>H: room:disbanded (clients stop polling)
    Note over S: trg_guard_auction_archive & trg_guard_expired_event block any delayed writes
```

## 7. Credential & security boundaries

```mermaid
flowchart TD
    Browser["Browser (localStorage: p2, sessionStorage: r2)"] -->|"x-participant-id, x-room-access"| Origin["Render Origin API"]
    Browser -->|"GET /edge-api/* (credentials: omit)"| Edge["Cloudflare Worker"]
    Edge -->|"403 if Authorization/Cookie/x-participant-id/x-room-access/x-admin-key"| Browser
    Origin -->|"HMAC-SHA256 verify + tok_24hex revocation check"| Auth["participantSession + RoomCoordinator"]
    Auth -->|"Read/write boundary:revoked:tok_* & index"| Redis["Redis"]
    Origin -->|"HTTPS PostgREST with SUPABASE_SERVICE_ROLE_KEY"| DB["Supabase (RLS + deny_client_access for anon/authenticated)"]
    DB -->|"SECURITY INVOKER RPCs (service_role only)"| Tables["7 Public Tables"]
```

## 8. Cache isolation & invalidation

```mermaid
flowchart LR
    subgraph BrowserTier["Browser Tab Isolation"]
        PoolLRU["poolValidators (max 48 entries, 2 MiB, keyed by origin+path+headers)"]
        SW["Service Worker (boundary-player-images-v4, max 400 imgs / 40 MiB, blocks auth headers)"]
    end
    subgraph EdgeTier["Cloudflare Shared Cache"]
        CFKey["keyFor(url, origin): strips query, sets __boundary_cache=v5"]
        CFValid["cacheable(): 200 + public + safe Vary (accept-encoding, origin) + !redirected + <=512KiB JSON / <=2MiB image"]
    end
    PoolLRU -->|"Evict on 401/403/404/410"| Invalidate1["Clear stale private validator"]
    CFValid -->|"Origin 401/403/404/410 or invalid"| Invalidate2["cache.delete(key) + fail()"]
    EdgeTier -->|"429 Retry-After (30-120s) or 4xx/5xx"| Cooldown["apiTransport route-family cooldown -> direct origin fallback"]
```

## 9. Failure & recovery paths

```mermaid
flowchart TD
    RedisDown["Redis Disconnected (mode=redis)"] -->|"Locks, leases, quotas, presence, tombstones"| FailClosed["Fail closed: reject mutations & presence; no local writer split-brain"]
    RedisDown -->|"Pub/Sub subscribe()"| LocalBus["Temporary localBus + auto-upgrade on client ready"]
    EdgeDown["Cloudflare 429 / 5xx / 1.8s timeout"] -->|"Cooldown (30-120s)"| DirectOrigin["apiTransport falls back to direct Render origin"]
    SupabaseErr["Supabase 429 / 5xx / 3.5s timeout"] -->|"checkedFetch"| RetryDB["3 attempts (200ms, 400ms backoff); 4xx fails fast"]
    TradeAmbig["Trade commit HTTP error / timeout"] -->|"Check stored snapshot"| Reconcile{"Exact match in DB?"}
    Reconcile -->|Yes| FinishTrade["Commit Redis + Engine; clear pending barrier"]
    Reconcile -->|No| BlockRoom["Keep boundary:trade-pending barrier; next node recovers"]
```

## Owners
- [Server composition](../apps/server/src/README.md), [auction domain](../apps/server/src/auction/README.md), [trading](../apps/server/src/auction/trading/README.md), [AI](../apps/server/src/auction-intelligence/README.md).
- [HTTP](../apps/server/src/http/README.md), [game sockets](../apps/server/src/ws/README.md), [infrastructure](../apps/server/src/infra/README.md), [voice](../apps/server/src/voice/README.md), [exports](../apps/server/src/exports/README.md).
- [Web routes](../apps/web/app/README.md), [components](../apps/web/components/README.md), [hooks](../apps/web/hooks/README.md), [client utilities](../apps/web/lib/README.md).
- [Data](../data/README.md), [scripts](../scripts/README.md), [migrations](../supabase/migrations/README.md), [database schema](DATABASE.md).

## Critical flows
**Room mutations:** REST/socket validates caller and payload, coordinator serializes and fences the room, domain stages authoritative state, storage confirms, then committed events/deltas publish. Redis leases and snapshot versions protect concurrent writers. Trade durability and recovery require special care.

**Real-time state:** versioned bid/lot/presence deltas avoid full-room broadcasts; clients merge only compatible versions and resync on gaps. Pool caches, ETags and bounded image caches are separate concerns. The pool hook owns its cache lifecycle and the REST transport pins credentials across retries.

**AI:** public observations enter the IPL adapter, generic policy computes an action, authoritative bidding revalidates it. Strategy seeds remain private; player performance evidence must be independently validated. Offline experiments are not live inference.

**Voice:** voice signaling is separate from gameplay. P2P mode uses public STUN with direct WebRTC media; optional SFU requires explicit credentials. STUN-only connections can fail on restrictive networks. Host control of established malicious direct media is limited.

**Durability and data:** Redis holds coordinated hot state; Supabase handles configured durable persistence, archival and audit data. The seed repository and portrait assets have distinct provenance and validation rules.

## Extension boundaries
Preserve public routes, socket contracts, state authority, privacy, resource limits and recovery behavior. Prefer focused extraction over broad renaming. Keep every tracked source file at or below 1,000 physical lines (including tests and CSS). `npm run verify:architecture` checks the limit, portable-AI imports, workspace-resolved production runtime cycles, selected dependency directions and rejection of computed module loading; datasets, static assets and lockfiles are not code. See [decision records](decisions/README.md).
<!-- boundary-docs:end -->
