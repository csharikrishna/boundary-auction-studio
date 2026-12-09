<!-- boundary-docs:begin -->
# Architecture & module boundaries

Read the [documentation index](README.md) and [root agent instructions](../AGENTS.md). See [module contracts](MODULE-CONTRACTS.md) for ownership, mutation lifecycle and allowed dependencies. The repository has two application workspaces, an offline data/script layer and SQL migrations. The source tree is authoritative; the per-folder maps identify current files.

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
    Browser --> CDN["Cloudflare image assets"]
    Browser <-->|Direct WebRTC audio| Peer["Other browser"]
    Browser -. voice signaling .-> API
```

## Owners
- [Server composition](../apps/server/src/README.md), [auction domain](../apps/server/src/auction/README.md), [trading](../apps/server/src/auction/trading/README.md), [AI](../apps/server/src/auction-intelligence/README.md).
- [HTTP](../apps/server/src/http/README.md), [game sockets](../apps/server/src/ws/README.md), [infrastructure](../apps/server/src/infra/README.md), [voice](../apps/server/src/voice/README.md), [exports](../apps/server/src/exports/README.md).
- [Web routes](../apps/web/app/README.md), [components](../apps/web/components/README.md), [hooks](../apps/web/hooks/README.md), [client utilities](../apps/web/lib/README.md).
- [Data](../data/README.md), [scripts](../scripts/README.md), [migrations](../supabase/migrations/README.md).

## Critical flows
**Room mutations:** REST/socket validates caller and payload, coordinator serializes and fences the room, domain stages authoritative state, storage confirms, then committed events/deltas publish. Redis leases and snapshot versions protect concurrent writers. Trade durability and recovery require special care.

**Real-time state:** versioned bid/lot/presence deltas avoid full-room broadcasts; clients merge only compatible versions and resync on gaps. Pool caches, ETags and bounded image caches are separate concerns. The pool hook owns its cache lifecycle and the REST transport pins credentials across retries.

**AI:** public observations enter the IPL adapter, generic policy computes an action, authoritative bidding revalidates it. Strategy seeds remain private; player performance evidence must be independently validated. Offline experiments are not live inference.

**Voice:** voice signaling is separate from gameplay. P2P mode uses public STUN with direct WebRTC media; optional SFU requires explicit credentials. STUN-only connections can fail on restrictive networks. Host control of established malicious direct media is limited.

**Durability and data:** Redis holds coordinated hot state; Supabase handles configured durable persistence, archival and audit data. The seed repository and portrait assets have distinct provenance and validation rules.

## Extension boundaries
Preserve public routes, socket contracts, state authority, privacy, resource limits and recovery behavior. Prefer focused extraction over broad renaming. Keep every tracked source file at or below 1,000 physical lines (including tests and CSS). `npm run verify:architecture` checks the limit, portable-AI imports, workspace-resolved production runtime cycles, selected dependency directions and rejection of computed module loading; datasets, static assets and lockfiles are not code. See [decision records](decisions/README.md).
<!-- boundary-docs:end -->
