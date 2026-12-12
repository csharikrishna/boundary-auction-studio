# Cloud Architecture & Deployment Wiring

Boundary Auction Studio is structured for clean separation across **Vercel**, **Render**, **Cloudflare**, **Redis**, and **Supabase**:

1. **Frontend (Vercel — `apps/web`)**
   - Uses `vercel.json` and `apps/web/next.config.ts` with immutable edge cache headers on `/player-images/*`.
   - Set environment variables in Vercel:
     - `NEXT_PUBLIC_API_URL=https://your-api.onrender.com`
     - `NEXT_PUBLIC_SOCKET_URL=https://your-api.onrender.com`
     - `NEXT_PUBLIC_CDN_URL=https://cdn.your-domain.com` (optional Cloudflare image proxy / R2 custom domain)

2. **Backend & WebSocket Engine + Redis (Render — `apps/server`)**
   - Deploy using `render.yaml` (`healthCheckPath: /health`), which provisions **both** `boundary-auction-api` (`@boundary/server`) and `boundary-redis` (`type: keyvalue`, wired automatically into `REDIS_URL`).
   - Set environment variables:
     - `NODE_ENV=production`
     - `FRONTEND_ORIGIN=https://your-app.vercel.app`
     - `CORS_ALLOW_VERCEL_PREVIEWS=false` (explicitly allowlist trusted preview origins if needed)
     - `IMPORT_ADMIN_KEY=<strong-random-secret>`

3. **Cloudflare Image Cache (`wrangler.jsonc`)**
   - Deploy the edge media CDN directly with `npx wrangler deploy` (uses `wrangler.jsonc` + `scripts/cloudflare-cdn-worker.mjs` to serve `apps/web/public/player-images/*` globally with CORS & immutable cache headers), then set `NEXT_PUBLIC_CDN_URL` on Vercel to your Worker URL or custom domain.
   - All portraits are compressed to `<= 320x384` WebP (`~3.45 MB` total across 340 assets + `4.8 KB` stock placeholder) with content-hashed filenames and `Cache-Control: public, max-age=31536000, immutable` + `CDN-Cache-Control: public, max-age=31536000, immutable`.

4. **Redis Hot Cache (`REDIS_URL`)**
   - Set `REDIS_URL` (Upstash / Render Key-Value / Docker Redis) on `@boundary/server`.
   - Caches serialized live room snapshots (`boundary:room:<ROOM_ID>`, 6h TTL) and compact image manifest (`boundary:images:compact`). Memory-only mode is for development; production requires an explicit Redis endpoint and does not silently start without configured storage.

5. **Supabase Persistent Storage (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`)**
   - Apply migrations `001`–`011` in order in the Supabase SQL Editor (or CLI):
     - `001_auction_studio.sql`, `002_production_integrity.sql`, `003_scaling_security_events.sql`, `004_auction_archive.sql`, `005_storage_optimization.sql`, `005_trade_commit.sql`, `006_snapshot_integrity_reconciliation.sql`, `007_compact_bid_checkpoints.sql`, `008_rls_policies_and_security_hardening.sql`, `009_open_rooms_and_tombstones.sql`, `010_snapshot_tombstone_lock.sql`, `011_atomic_room_revocation.sql`.
   - **Rollout requirements:**
     - `007_compact_bid_checkpoints.sql`: **Required before deploying `@boundary/server`** when Supabase is enabled, because `supabaseStore.ts` unconditionally calls `save_auction_snapshot_checked` (`save_auction_bid_checkpoint` remains gated behind `ENABLE_COMPACT_BID_CHECKPOINTS=false`). Additive and rollback-safe.
     - `010_snapshot_tombstone_lock.sql`: Replaces `guard_auction_archive()` in-place to lock `auction_room_codes` `FOR SHARE` and block resurrection of disbanded/expired rooms. Backwards-compatible and rollback-safe.
     - `011_atomic_room_revocation.sql`: Adds `commit_room_revocation(...)` RPC used by `supabaseStore.commitRevocationSnapshot`; apply before deploying `@boundary/server` when Supabase is enabled. Additive and rollback-safe.
   - Non-blocking background sync saves live room states (`auction_rooms`), sold lots (`auction_purchases`), and admin portrait overrides (`player_image_overrides`). Rooms are automatically restored on demand if the Render backend restarts.


## Operator preflight (PR #19)

Run from a trusted operator workstation with Node 22 and the existing dependencies
installed. Supply the target environment explicitly using a protected local env
file or environment variables. Never commit it or paste its values into a report.

- Configuration only: `npm run verify:production` (reads process environment, not `.env` automatically)
- Protected local environment file: `node --env-file=/secure/path/production.env scripts/verify-production.mjs --live`
- Explicit read-only probes: `npm run verify:production -- --live`
- Exit codes: 0 all automated checks pass with no manual dispositions; 1 at
  least one failed check; 2 required manual verification remains or invalid CLI
  usage. Warnings alone do not fail the command.
- The checker never writes to Redis or Supabase, invokes mutation RPCs, creates
  rooms, applies migrations or follows redirects. Redis INFO may be restricted
  by providers; confirm noeviction manually if unavailable. OpenAPI RPC discovery
  confirms exposure, not applied migration contents, SQL privileges, backups or
  transactional semantics. Hosted Socket.IO handshake remains a separate test.
- The existing authorized admin metrics endpoint includes player evidence diagnostics and persistence backlog; the live preflight checks that the hosted evidence is active and versioned. The live CLI hashes the local release artifact and fails if the hosted artifact differs. Run `npm run verify:evidence` first to validate the local artifact.
- Read-only probes can wake a sleeping backend. Run on demand, not as a keepalive.
- Before production promotion, verify a restorable backup, the actual schema
  and migration order, provider configuration, deployed commit identities,
  rollback compatibility, and smoke tests with separate operator authorization.


## Explicit disposable-room smoke check

After backups, required migrations and read-only preflight are verified, an
authorized operator may execute one private test auction against the direct API:

`npm run test:production-smoke -- --execute --origin https://YOUR-API --confirm https://YOUR-API`

Use the real API origin in both flags. Never target an existing room. The tool
creates one random private test room, validates access isolation, two participant
sessions, WebSocket bidding/reconnect, completion and authenticated export
signatures. It disconnects all sockets. Existing test-room TTL handles expiry
(up to one hour); no public deletion route is added. No durable archive recovery,
trade persistence, physical-device or hosted capacity claims follow from this
non-durable smoke. If a mutation response is lost, the tool stops without retry.
Use a separate authorized staging exercise for durable transactions and restart
recovery. No production smoke is run automatically by CI.

PR #21 changes the evidence default and AI policy implementation. Before rolling out, stop admitting new rooms and drain existing active auctions; do not run mixed backend revisions while admitting rooms. The previous evidence artifact is retained for compatible snapshot recovery, not a guarantee that old policy implementations or old catalogue versions remain executable. Verify `npm run verify:evidence` and hosted artifact digest after deployment.

PR #26 production startup requires distinct dedicated session/admin secrets (at least 32 characters), explicit HTTPS frontend and Supabase origins, and Redis coordination. Run configuration preflight before rollout; do not rotate existing secrets without draining rooms and a recovery plan. Compression concurrency 32 failed populated REST acceptance; production admits only default 4. The read-only live preflight now probes denied foreign origins, anonymous admin access, frontend CSP/frame headers, release-stamp no-store, and denied private/authenticated Worker requests. Real provider credentials and backup/device checks remain operator-only.

For database authorization verification on the actual deployed PostgreSQL instance, run the read-only `scripts/tests/production-db-privileges.sql` from a trusted SQL console using the operator role. It runs inside `BEGIN READ ONLY` / `ROLLBACK`, inspects catalog grants, RLS/deny policies and required RPC existence only, and returns no application rows. Do not run the mutation-bearing `archive-retention.sql` fixture against production. A successful privilege check does not prove backup recoverability or exact migration contents.
