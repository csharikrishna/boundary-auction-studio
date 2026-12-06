# Project Status — Boundary Auction Studio (`0.2.1`)

## Implemented & Wired

- **Frontend (`apps/web`):** Next.js 16.5 App Router with IPL Royal Blue Light Theme (default) + Obsidian Dark Mode, Desktop 360° Orbital Franchise Ring (`>=1024px`), Mobile Stage-First Arena (`<1024px`), and unified Boundary brand mark & wordmark (`public/brand/`).
- **Real-Time Auction Engine (`apps/server`):** Express 5 + Socket.IO 4.8.4 with compact `room:bid_tick` delta sync (~320 bytes), authoritative server-side bidding, host-editable timers (5s–60s), AI franchise rivals, 25-player squad cap, and 8-overseas-player limit.
- **Open Player Trade Desk:** Mid-auction player listing, live asking price editing, offers/counter-offers, and atomic cash-flow settlement.
- **Player Gallery (`/images`):** Searchable 466-player catalog with role filters (`WK`, `BAT`, `BOWL`, `AR`), **+ Add New Player**, **Edit Data** modal, live room pool sync, and WebP portrait upload/moderation (`/archive` redirects `307` -> `/images`).
- **On-Device Image Caching (< 50 MB):** 340 compressed WebP portraits (`3.45 MB` total) + stock fallback card served with `public/sw.js` (`CacheFirst`, 600-item soft cap).
- **Cloud & Persistence Infrastructure:**
  - `render.yaml`: Render API + managed Key-Value (`boundary-redis`) wired via `REDIS_URL`.
  - `vercel.json`: Next.js frontend deployment with Service Worker & immutable image headers.
  - `wrangler.jsonc` + `scripts/cloudflare-cdn-worker.mjs`: Cloudflare Workers Static Assets CDN for `/player-images/*`.
  - `supabase/migrations/001_auction_studio.sql`: Durable PostgREST sync for `auction_rooms`, `auction_purchases`, and `player_image_overrides`.
- **Modular Codebase:** All source files kept under 1,000 LOC across clean domain directories.

## Validation

- `npm run typecheck`: TypeScript check across `@boundary/server` and `@boundary/web`.
- `npm test`: Server unit tests (`apps/server/tests/*.test.ts`), image helper tests (`scripts/tests/*.test.mjs`), and image manifest verification (`scripts/verify-player-images.mjs`).
- `npm run build`: Production TypeScript compilation (`@boundary/server`) + Next.js Turbopack build (`@boundary/web`).
