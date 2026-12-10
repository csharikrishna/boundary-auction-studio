# Boundary — Auction Studio

![Boundary — Auction Studio](apps/web/public/brand/boundary-wordmark.webp)

A real-time multiplayer IPL-style cricket franchise auction web application built with **Next.js 16.5**, **Express 5**, **Socket.IO**, **Redis**, **Supabase**, and **Cloudflare / Vercel / Render** cloud deployment support.

## Highlights

- **Next.js 16.5.0 + React 19** broadcast war room with IPL Royal Blue Light Theme (default) + Obsidian Dark Mode, Desktop 360° Orbital Franchise Ring (`>=1024px`), and Mobile Stage-First Arena (`<1024px`).
- **Node.js 22+ / Express 5 / Socket.IO 4.8.4** with compact ~320-byte `room:bid_tick` delta sync, live host-editable bid timers (5s–60s), and adaptive AI franchise rivals.
- **Open Player Trade Desk:** Franchises can list signed players mid-auction, edit asking prices live, negotiate offers/counters, and settle atomic cash flows. Direct player-for-player swaps may include cash.
- **Adaptive AI Rivals:** Private seeded policies, difficulty tiers, constrained portfolio planning, and offline-derived Cricsheet IPL historical evidence (`181/466` verified players across 2008–2026 under `ODC-By 1.0`) with zero external AI APIs.
- **Public Matchmaking & Lifecycle (`/open-rooms`):** Opt-in open rooms with one-click `"Find me a room"` autojoin, atomic seat assignment, fair mid-auction purse rules, 120s empty-room auto-disband, inactivity pause, and durable tombstones.
- **Optional Voice:** Card-free P2P WebRTC (default) with public STUN, independent mic/speaker/deafen lifecycles, channel isolation, and explicit microphone consent; optional SFU remains configurable. No audio is routed through Render. Restricted networks may fail without TURN.
- **466-Player Pool & Player Gallery (`/images`):** Searchable 466-player pool with role breakdowns (WK, Batsmen, Bowlers, All-Rounders), 8 overseas-player cap enforcement, and a full **Player Gallery** to add new players, edit player data, and upload/manage portraits.
- **On-Device Image Caching (< 50 MB):** 340 compressed WebP portraits (`3.45 MB` total) cached persistently on device via `public/sw.js` (`CacheFirst`) and optional Cloudflare CDN (`wrangler.jsonc`).
- **Completed Archives, Playing XI & Exports (`/archive`):** Persistent Playing XI lineups with batting order, read-only finalized auction archives (14-day default retention, 7–30 days configurable), and authorized PDF/XLSX exports.
- **Production Cloud Ready:** `render.yaml` (API + managed Redis), `vercel.json` (Next.js frontend), `wrangler.jsonc` (Cloudflare edge media CDN), `docker-compose.yml`, and `supabase/migrations/` (see the full ordered migration history).

## Start here

For development and coding agents, read [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md) and the [documentation index](docs/README.md). Module READMEs describe ownership and invariants. Run `npm run verify:docs` and `npm run verify:architecture` after changes. The architecture gate enforces a 1,000-physical-line maximum for tracked source files.

Read these first:

1. [`PROJECT-STATUS.md`](PROJECT-STATUS.md) — current capabilities, architecture status, and validation results.
2. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — modular monorepo folder structure and real-time caching topology.
3. [`docs/API.md`](docs/API.md) — REST endpoints and Socket.IO event contracts.
4. [`docs/CLOUD-DEPLOYMENT.md`](docs/CLOUD-DEPLOYMENT.md) — production deployment guide for **Vercel**, **Render + Redis**, **Cloudflare CDN**, and **Supabase**.
5. [`docs/UI_SYSTEM.md`](docs/UI_SYSTEM.md) — IPL Royal Blue Light Theme (default), Obsidian Dark Mode, typography, and responsive UI rules.
6. [`docs/IMPLEMENTATION_GUIDE.md`](docs/IMPLEMENTATION_GUIDE.md) — development workflow, auction invariants, and test checklist.
7. [`data/README.md`](data/README.md) and [`DATA-LICENSE.md`](DATA-LICENSE.md) — dataset contents, record counts, caveats, and provenance.
8. [`docs/PLAYER-IMAGES.md`](docs/PLAYER-IMAGES.md) and [`docs/PLAYER-IMAGE-UX.md`](docs/PLAYER-IMAGE-UX.md) — portrait pipeline, source/rights policy, and Player Gallery UX.
9. [`docs/FINAL-RELEASE.md`](docs/FINAL-RELEASE.md) — final release stabilization, archive retention, exports, and rollout gates.

## Quick start

### Requirements

- Node.js 22 or newer
- npm 10 or newer
- Docker Desktop only if you want to start the optional PostgreSQL/Redis services

### Run locally

On Windows, run `START-WINDOWS.bat` from File Explorer or a terminal. It copies `.env.example` when needed, installs dependencies and starts both services.

```bash
# 1. Copy environment settings (Windows PowerShell: Copy-Item .env.example .env)
cp .env.example .env

# 2. Install all workspace dependencies
npm install

# 3. Verify the bundled seed data
npm run verify:data
npm test

# 4. Start API + web app together
npm run dev
```

Open:

- Web app: http://localhost:3000
- API health: http://localhost:4000/health
- API dashboard data: http://localhost:4000/api/dashboard
- Demo room state: http://localhost:4000/api/rooms/STARTER

The web interface connects to the `STARTER` room automatically. Choose a franchise from the team selector, press **Start demo auction**, then use **Bid**. The server owns the bid value and timer. On expiry the player is marked sold or unsold; press **Next player** to continue.

The web app defaults to the local API URL, so no extra frontend environment file is required for local development. To override it, create `apps/web/.env.local` using `apps/web/.env.example`. Never store secrets in `NEXT_PUBLIC_*` variables.

### Verification & release gates

```bash
npm run verify:docs
npm run verify:architecture
npm run verify:routes
npm run verify:data
npm run verify:evidence
npm run verify:images
npm run typecheck
npm test
npm run test:load
npm run test:soak
npm run build
```

For production readiness checks, see [`docs/CLOUD-DEPLOYMENT.md`](docs/CLOUD-DEPLOYMENT.md) (`npm run verify:production -- --live` and `npm run test:production-smoke`).

### Player Gallery & image enrichment (`/images`)

The repository ships with **340 compressed WebP portraits** (`3.45 MB` total in `apps/web/public/player-images/`) plus a stock fallback card, cached persistently on-device via `apps/web/public/sw.js` (`CacheFirst`).

You can also add new players, edit player metadata, and upload or replace portraits directly in the **Player Gallery** (`/images`), or run the CLI enrichment scripts:

```bash
# Set IMAGE_SCRAPER_CONTACT in .env first (email or project URL)
npm run images:scrape -- --player "Virat Kohli" --dry-run
npm run images:scrape -- --limit 25
npm run images:optimize
npm run verify:images
```

See [`docs/PLAYER-IMAGES.md`](docs/PLAYER-IMAGES.md) for source/rights rules and manifest details.

### Cloud & Redis / Supabase setup

- **Local Docker (PostgreSQL + Redis):**
  ```bash
  docker compose up -d
  ```
- **Production Cloud:** Deploy the Next.js frontend on **Vercel** (`vercel.json`), the Express + Socket.IO API & managed **Redis** on **Render** (`render.yaml`), edge image assets on **Cloudflare Workers** (`wrangler.jsonc`), and durable room/purchase/archive persistence on **Supabase** (see the full ordered migration history in `supabase/migrations/`). See [`docs/CLOUD-DEPLOYMENT.md`](docs/CLOUD-DEPLOYMENT.md) and [`docs/FINAL-RELEASE.md`](docs/FINAL-RELEASE.md).

## Project structure

```text
.
├── apps/
│   ├── web/                 # Next.js 16.5 frontend, Light/Dark themes, Orbital & Mobile Arenas, sw.js
│   └── server/              # Express 5 API, Socket.IO 4.8.4, AuctionEngine, Redis & Supabase stores
├── data/                    # Canonical 466-player snapshot, image manifest & purchase seeds
├── docs/                    # Architecture, API/WS contracts, Cloud Deployment, UI System & Player Images
├── scripts/                 # Dataset verification, WebP optimizer, scraper & Cloudflare CDN worker
├── supabase/migrations/     # Durable SQL schema (auction_rooms, auction_purchases, image overrides)
├── render.yaml              # Render API + managed Key-Value (Redis) blueprint
├── vercel.json              # Vercel build, Service Worker & immutable image cache rules
├── wrangler.jsonc           # Cloudflare Workers Static Assets CDN config
├── docker-compose.yml       # Local PostgreSQL + Redis
└── .env.example
```

## Important design boundaries

1. **Authoritative server:** Browser clients request bids; the API calculates the amount and validates purse and configured squad and overseas limits (defaults 25 and 8).
2. **Money representation:** Backend amounts are integer ₹ lakh. Convert to crore for display by dividing by 100.
3. **Compact WebSocket deltas:** Active bids broadcast ~320-byte `room:bid_tick` packets instead of full room snapshots; out-of-order versions trigger an automatic `room:join` resync.
4. **Data rights:** Verify player image attributions and dataset rights before commercial/public launch. See [`DATA-LICENSE.md`](DATA-LICENSE.md).

## Tech stack

- **Frontend:** Next.js `16.5.0`, React `19`, TypeScript, Service Worker (`public/sw.js`)
- **Backend:** Node.js `>=22`, Express `5`, Socket.IO `4.8.4`, Sharp, `ioredis`
- **Database / Cache:** Redis (`REDIS_URL`, `noeviction`), Supabase PostgREST (`supabase/migrations/001`–`011`)
- **Cloud / Edge:** Vercel (`vercel.json`), Render (`render.yaml`), Cloudflare Workers (`wrangler.jsonc`)

<!-- boundary-docs:begin -->
See [agent instructions](AGENTS.md), [contributing](CONTRIBUTING.md) and [documentation index](docs/README.md).
<!-- boundary-docs:end -->
