# Runtime Optimization, Resource Telemetry & Auction Experience

Baseline: `main` (`5dd075ae4bb53f58a3e07d77c1e8679f2c856239`)
Initial PR #7: `3ab94fc6a9bfc862e55bd6a4e7e45d4f1ac74808`

## Measured Benchmark Comparison (Local Node 22 / Windows)

| Metric | Original `main` | Initial PR #7 | Final Optimized | Improvement |
| :--- | :--- | :--- | :--- | :--- |
| Pool Query (`order`, 466 rows, 1500 iters) | `1761.9 ms` | `333.4 ms` | `54.1 ms` | **32.6x faster** vs `main` (`6.2x` vs initial PR #7) |
| Pool Query (`name`, 466 rows, 1500 iters) | `2627.5 ms` | `1151.7 ms` | `863.1 ms` | **3.0x faster** vs `main` (`25%` vs initial PR #7) |
| Redis Unchanged Snapshot Read | `225,221 B` | `0 B` | `0 B` | **100% unchanged read savings** |
| `/pool` HTTP Refresh (Unchanged `poolVersion`) | Full JSON (`10.3 KB`) | Full JSON (`15.0 KB`) | `304 Not Modified` (`0 B` body) | **ETag `304` eliminates repeat payload** |
| `getState` (`sanitizePublicState`, 500 runs) | Full `structuredClone` | Full `structuredClone` | Shallow structural sharing | **`p50 = 0.026 ms`, `p95 = 0.057 ms`, `p99 = 0.109 ms`** |
| Multi-room Load Test (5 rooms, 30 clients, 60 bids) | — | Wall `652 ms`, bid `p50 = 10.2 ms` | Wall `593 ms`, bid `p50 = 9.3 ms` | **9% faster wall time & lower latency** |
| 50-Room Stress (600 franchises, 150 concurrent bids) | — | — | `p50 = 0.173 ms`, `p95 = 0.248 ms`, `p99 = 0.745 ms` | **RSS `83.5 MB` (~16% of Render 512 MB), EL p95 `0 ms`** |

## Key Optimizations Implemented
1. **Indexed Player Pool Queries (`apps/server/src/auction/poolQuery.ts`):**
   - Module-level `WeakMap<Player, { search: string; mask: number }>` precomputes each player's lowercased search index and category bitmask once per `Player` object across all rooms, eliminating repeated string concatenation, lowercasing, and regex checks during pool scans.
   - Added `capped` (`all` / `capped` / `uncapped`) filtering combined cleanly with `origin` (`domestic` / `overseas`), `category`, `set`, `status`, `ids`, and `q`.
2. **Low-Allocation State Projection (`apps/server/src/auction/engine.ts`):**
   - Replaced full `structuredClone(state)` in `sanitizePublicState` with targeted shallow cloning for mutable subtrees (`settings`, `currentAuction`, `teams` wrappers + `squad`/`playingXI` arrays, `participants`, `chat`, `transfers` + `offers`, `swaps`), safely sharing read-only `Player` / `Purchase` / `upcomingPlayers` / `events` objects.
3. **HTTP `/pool` ETag `304 Not Modified` (`apps/server/src/http/roomRoutes.ts`):**
   - Computes weak `ETag` from `roomId`, `poolVersion`, and normalized query parameters so unchanged `/pool` refreshes return `304 Not Modified` (`0` JSON bytes).
4. **Resource Telemetry & Render Free Tier Guard (`apps/server/src/infra/resourceMonitor.ts`):**
   - Tracks CPU %, RSS/Heap RAM, `monitorEventLoopDelay` (`p50`/`p95`), HTTP incoming/outgoing bytes, Socket.IO broadcast bytes, active rooms, and connected sockets in a bounded 60-sample rolling buffer.
   - Evaluates usage against **Render Free Tier limits** (`512 MB` RAM, `100 GB/month` outbound bandwidth, CPU / event-loop delay thresholds) and emits actionable **Cloudflare offload recommendations** (`CDN_BASE_URL` R2/Worker for `/player-images/*`, edge caching on `/api/players`, `/api/teams`, `/api/dashboard`).
   - Summary telemetry exposed on `/health`; full rolling history + Render/Cloudflare diagnostics exposed on admin-authenticated `GET /api/admin/metrics`.
5. **Frontend Bundle Splitting, Pool UI/UX & Audio (`apps/web/`):**
   - Lazy-loaded secondary room views (`PoolBrowserPanel`, `TradeDeskPanel`, `AuctionAnalyticsPanel`, `SquadsPanel`, `TeamsOverviewPanel`, `LeaderboardPanel`, `SettingsPanel`) via `next/dynamic` (`ssr: false`) in `DesktopArenaView.tsx` and `MobileArenaView.tsx`.
   - Upgraded `PoolBrowserPanel.tsx` with a Current Auction Set progress hero card (`View current set`, `Browse sets (45)` collapsible directory), `Capped`/`Uncapped` chips, combined Origin + Role filters, and mobile-first responsive styling.
   - Expanded Web Audio synthesized cues (`outbid`, `auctionStart`, `auctionEnd`, `newLot`, `counterOffer`, `swapCompleted`, `trade`, `tradeAlert`, `set`, `bid`, `myBid`, `sold`, `unsold`, `tick`, `welcome`, `select`) with strict reconnect baseline suppression, throttling, and node disconnection.

## Trade-offs & Remaining Operational Gates
- **Client `Pool` caching vs ETag:** `useAuctionRoom` caches by `poolVersion` locally and HTTP `/pool` returns `ETag` `304` for repeat network fetches.
- **No fabricated U19 labels:** The seed dataset does not include verified age or DOB metadata; no U19 classification is synthesized.
- **Staging verification:** Multi-node Redis eviction/failover and long-duration production Render/Cloudflare bandwidth measurements remain operational staging gates before scaling beyond one Render instance.
