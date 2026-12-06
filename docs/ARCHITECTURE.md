# Architecture & Folder Structure

Boundary Auction Studio uses a modular monorepo layout engineered for crisp visual fidelity on Desktop & Mobile, low-latency real-time bidding, durable cloud optionality, and zero-bloat modules (every source file under ~900 LOC).

## Repository Layout

```text
.
├── apps/
│   ├── server/src/
│   │   ├── index.ts                # HTTP + Socket.IO server entrypoint, static image mounts & lifecycle
│   │   ├── types.ts                # Authoritative RoomState, Player, Purchase, BidTickDelta, Trade types
│   │   ├── auction/
│   │   │   ├── engine.ts           # Core stateful room lifecycle, bid timing, lot finalization & events
│   │   │   ├── rules.ts            # Franchise defaults, IPL dynamic bid tiers, queue builder, pool categories
│   │   │   ├── poolQuery.ts        # Stats aggregation, cached pool filtering, image sync & AI bidding helper
│   │   │   ├── transfers.ts        # Open player listing, live price editing, offers, counters & cash flow
│   │   │   └── ranking.ts          # Balanced Best-XI scoring & post-auction franchise leaderboard
│   │   ├── media/
│   │   │   └── imageManifest.ts    # Player-to-portrait lookup, WebP upload optimization & moderation state
│   │   ├── http/
│   │   │   ├── roomRoutes.ts       # Cached catalog APIs, room creation, bidding & live timer settings
│   │   │   ├── tradeRoutes.ts      # REST endpoints for open player sales, price edits & negotiation
│   │   │   ├── imageRoutes.ts      # Admin gallery media review, search & multipart portrait uploads
│   │   │   ├── playerAdminRoutes.ts # Add new player & edit player data endpoints with live room sync
│   │   │   └── utils.ts            # Shared route async error guards & Excel cell parsers
│   │   ├── infra/
│   │   │   ├── env.ts              # Env parsing & CORS allowlist (with Vercel preview regex support)
│   │   │   ├── redisCache.ts       # ioredis client with transparent in-memory TTL fallback
│   │   │   └── supabaseStore.ts    # PostgREST persistence store for rooms & purchases
│   │   └── ws/
│   │       └── socketGateway.ts    # Room join/leave, compact room:bid_tick deltas, chat & trade events
│   │
│   └── web/
│       ├── public/
│       │   ├── sw.js               # Persistent on-device CacheFirst worker for /player-images/ (<50 MB cap)
│       │   ├── brand/              # Boundary brand mark & wordmark WebP assets
│       │   └── player-images/      # Optimized WebP portraits (~3.45 MB total) + stock fallback card
│       ├── app/styles/             # Modular CSS skins (light IPL Royal Blue default + obsidian dark mode)
│       ├── hooks/
│       │   ├── useAuctionRoom.ts   # Single shared state controller, SWR pool cache & haptic/audio triggers
│       │   ├── useAuctionSocket.ts # Socket.IO transport + lightweight bidTick delta merge + REST fallback
│       │   └── useMediaQuery.ts    # Responsive split between Desktop 360° Arena and Mobile Feed
│       ├── lib/
│       │   ├── api.ts              # Typed REST client + Cloudflare CDN image resolution helpers
│       │   ├── squadUtils.ts       # Role counts (WK/BAT/BOWL/AR), safe max calculation & formatting
│       │   └── teams.ts            # IPL franchise colors, abbreviations & money formatters
│       └── components/
│           ├── RoomLobby.tsx       # Single-screen room setup + dual mobile iOS wheel / desktop sliders
│           ├── ImageReviewPanel.tsx # Player Gallery search, role filters, portrait & player data studio
│           ├── PlayerEditorModal.tsx # Add New Player & Edit Player Data modal inside Player Gallery
│           ├── BidTimerControl.tsx # Host-editable 5s–60s timer (slider on desktop, iOS drum on mobile)
│           ├── ScrollWheelPicker.tsx
│           ├── ServiceWorkerRegistrar.tsx
│           └── auction/
│               ├── DesktopArenaView.tsx    # 3-column desktop broadcast shell (>=1024px)
│               ├── MobileArenaView.tsx     # Stage-first vertical shell + floating thumb dock (<1024px)
│               ├── OrbitalTableStage.tsx   # Mathematical superellipse 3D franchise desks
│               ├── MobileStageCard.tsx     # Mobile active lot card + auctioneer bar + franchise ring
│               ├── LotResultBanner.tsx     # Shared SOLD/UNSOLD gavel stamp, confetti & 3s advance bar
│               ├── TradeDeskPanel.tsx      # Open sales, price editing, counter-offers & cash flow log
│               ├── TeamInspectorPanel.tsx  # Inline franchise inspector & 1-tap Sell shortcuts
│               ├── SquadsAndTeamsPanel.tsx # Expandable squads, team overview cards, rules & rankings
│               ├── TeamInsightModal.tsx    # Deep squad modal (WK, BAT, BOWL, AR & 8 overseas cap)
│               └── PlayerDossierModal.tsx  # Detailed player card & Excel valuation metrics
├── data/                           # Canonical 466-player snapshot, image index & purchase seeds
├── docs/                           # Architecture, API/WS contracts & cloud deployment guide
├── render.yaml                     # Render API + managed Key-Value (Redis) blueprint
├── vercel.json                     # Vercel Next.js build, Service Worker & immutable image cache rules
├── wrangler.jsonc                  # Cloudflare Workers Static Assets CDN deployment config
└── supabase/migrations/            # PostgreSQL schema for durable persistence
```

## Real-Time Networking & Caching Topology

1. **Compact WebSocket Bid Deltas (`room:bid_tick`)**: Active bids emit only `{ roomId, version, serverNow, currentBidLakh, nextBidLakh, highestTeamCode, bidCount, deadlineAt, totalBids, topEvent }` (~320 bytes) rather than resending full 466-player / 250-squad snapshots on every click. Out-of-order packets automatically trigger a clean `room:join` resync.
2. **Preload Deduplication + Persistent Device Image Cache (`sw.js`)**:
   - The client deduplicates upcoming portrait preloads by stable `playerId:url` keys instead of per-bid object references.
   - `public/sw.js` caches `/player-images/*.webp` and stock fallback assets in Cache Storage (`boundary-player-images-v1`, capped at 600 items — ~3.5–15 MB well under 50 MB) so players can run 100+ auctions with near-zero repeated media network traffic.
3. **API & Cloud Storage Seams**:
   - `/api/dashboard`, `/api/teams`, `/api/players`, and `/api/purchases` attach `Cache-Control` + `stale-while-revalidate` headers and short-TTL Redis/memory caching.
   - Room pool queries inside `AuctionEngine` are memoized per `room.version` and invalidated automatically on bid, transfer, or portrait updates.
   - Live room snapshots persist non-blockingly into Redis (hot state) and Supabase PostgREST (`001_auction_studio.sql`).
