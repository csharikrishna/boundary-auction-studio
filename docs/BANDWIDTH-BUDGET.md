# Boundary bandwidth budget and operational verification

## Provider accounting

Render's outbound bandwidth documentation (https://render.com/docs/outbound-bandwidth) lists 5 GB/month for Hobby workspaces, including outbound HTTP, WebSocket, and service-initiated public-network traffic. Same-region private-network traffic is not counted. Verify the workspace's actual billing allowance before deployment. The application default is 5 GB; set RENDER_OUTBOUND_MONTHLY_GB only to the verified workspace budget.

ResourceMonitor counts logical HTTP and WebSocket payloads and outgoing Supabase request bodies (including retries). It does not measure TLS/HTTP framing, compressed wire bytes, external Redis traffic, or all provider-billed bytes. Its lifetime average projection is indicative and resets on process restart; the Render billing dashboard is authoritative.

## Routes and network ownership

- Vercel: application bundles and public frontend assets.
- Cloudflare Worker: bundled player-image assets and exact allowlisted public API routes. Set NEXT_PUBLIC_CDN_URL to the deployed Worker URL and confirm actual browser requests use it. CDN_BASE_URL by itself does not configure the browser.
- Render: private room state, commands, Socket.IO, personalized exports. Never enable shared caching for these routes or force caching for no-store/private responses.
- Redis: use the same-region Render internal connection string. Confirm the deployed URL is internal; do not log credentials. Keep noeviction for correctness-critical coordination state.
- Supabase: public-network requests consume Render egress. Keep durable financial settlement, audit history and recoverability intact.

The Worker Cache API is data-center-local, not tiered (https://developers.cloudflare.com/workers/runtime-apis/cache/). A cache MISS or image fallback can reach Render. Check X-Edge-Cache and origin metrics, not simply whether the request hostname is Cloudflare. Cloudflare proxying alone does not remove origin bytes.

## Deployment checks (not executed against production)

1. In browser DevTools, inspect image/API hosts; confirm repeated public asset requests are edge HITs where eligible. Test a cold edge location, too.
2. Confirm NEXT_PUBLIC_CDN_URL and CDN_BASE_URL without exposing secrets. Confirm internal Redis networking and actual service quotas.
3. Compare Render outbound breakdown for HTTP, WebSocket, and service-initiated traffic before and after identical isolated auctions; compare actual billing usage across equivalent periods.
4. Record application logical bytes by category, snapshot sizes, full-state broadcast count, clients per room, conditional pool 304 ratio and reconnect polling volume.
5. Verify no private API data is stored in the edge cache. Check unauthorized/revoked clients, stale versions, duplicate settlements, Redis and DB outages, and reconnects.
6. Deploy only after CI, rollback and recovery gates pass. Do not stress or clear production.

## Implemented compact persistence (migration 007)

Apply 006 and 007 through an authorized, backed-up migration rollout before enabling `ENABLE_COMPACT_BID_CHECKPOINTS=true` on Render. The flag defaults off to preserve deployment compatibility. Existing full snapshot RPCs remain available for rollback. Disable the flag to return to legacy full uploads; do not drop the additive database functions during rollback.

The new checked full RPC establishes an exact durable baseline. A typed bid checkpoint sends the version, current auction, events, bid counters and total bid count only when the fingerprint of every other snapshot field is unchanged. PostgreSQL locks the existing row, validates the base version and lot, and reconstructs a full JSONB snapshot. A rejected or ambiguous compact request falls back to a checked full write; an equal-version conflicting full write is not reported as successful. This does not change snapshot cadence, weaken durable trades, or remove historical player provenance.

CI at df47b92 measured a Mega fixture full request body of 226,090 bytes versus 1,275 bytes for an eligible compact request (99.44% smaller, about 177x). This is a mocked transport request-body measurement, not actual provider-billed bytes or total-auction bandwidth. The migration matrix and real isolated Redis workflow passed at that commit. Measure the actual compact eligibility ratio, fallback frequency, and bytes per complete auction after isolated deployment.

Audit events now support FIFO batches of at most 32 entries with a 512 KiB target payload budget. A single larger head entry is still attempted rather than dropped. A failed batch falls back to its idempotent head. The audit admission budget defaults to 16 MiB logical payload bytes; it is not a hard RSS limit.

Unchanged private room and pool GETs can use conditional requests. Room validators hash the authorized representation excluding only the clock; the fresh server clock is exposed via a header. Cache data is browser-tab-local, bounded, and credential-scoped. Never use shared edge caching for either endpoint.

## Redis correctness-critical keys

| Namespace | Purpose | Lifetime / policy |
|---|---|---|
| boundary:room:* | Shared recoverable snapshot | Existing room TTL; do not evict for disposable caches |
| boundary:lock:* | Distributed room mutex | Existing 30-second lease, ownership-checked release |
| boundary:ticklease:* | Tick ownership | Existing short lease |
| boundary:trade-pending:* | Durable trade recovery barrier | No TTL; clear only after recovery/commit confirmation |
| boundary:revoked:* | Session revocation marker | Retain at least durable remaining TTL; never shorten a newer marker |
| boundary:revocation-index:v1 | Durable index readiness | No TTL; missing marker triggers fenced restoration |
| boundary:revocation-index:restore-lock | Revocation rebuild ownership | 30-second lease; readiness written only after all batches |
| boundary:limit:* | Request rate limit | Fixed window expiry |
| boundary:ws:fanout | Pub/Sub channel | Transient, not durable replay |

The atomic room pre-read combines the pending trade marker and version lookup without weakening either fence. Revocation recovery refuses negative authorization decisions while the index is missing and durable recovery cannot complete. Verify real Redis memory, rejected writes, connection buffers, key counts, and private networking before choosing capacity limits. Existing participant credential lifetime/retention policy requires a separate security review.

## Remaining measured optimization gates

- Validate actual production configuration, backup/restore, recovery loss window and provider egress breakdown. No destructive production tests.
- Reduce full-state Socket.IO fan-out further with typed events and replay only after publication correctness is proven for all lifecycle paths, including automated bids.
- Profile snapshot serialization CPU, Redis memory and key overhead, dirty snapshot bytes, and browser rendering; evaluate compression only with real workload measurements.
- Test slow clients, spectator-only rooms, reconnect storms, cross-worker failures, and long-duration real socket load.
- Verify Cloudflare actual hit ratio, origin fallback and 5 GB workspace consumption. Do not treat the measured compact payload ratio as a total monthly bandwidth guarantee.
- Keep the PR in draft until unresolved correctness gates pass and the rollout is authorized.

## Edge and transport release gates (Wrangler 4.171.1)

- Wrangler is pinned for the deploy script and CI dry-run. Use `npx --yes wrangler@4.171.1 deploy --dry-run --outdir .wrangler-dry-run` for a non-deploying local check. CI has an independent edge job with no production credentials.
- Bundled player images now follow Cloudflare's asset-first path; `/edge-api/*` invokes the Worker first. Static `_headers` set seven-day browser caching and CORS/CORP. The Worker handles missing assets and public API requests; these can still reach Render. Direct static assets need not carry `X-Edge-Cache`, so check the actual asset response/Cloudflare analytics rather than expecting a Worker HIT on every image.
- Public allowlisted endpoints do not use query arguments. Canonicalize both cache and upstream URLs, version the Worker Cache API key, and do not populate a GET entry with HEAD or Range responses. Credentials and private routes are never eligible. Local Cache API remains data-center-local, unlike bundled asset delivery.
- Scheduled origin probes are disabled by default and the cron trigger is removed. This avoids synthetic traffic and accepts normal Render cold starts. An explicitly authorized operator who needs a probe must configure its schedule and opt in; the lightweight `/health/live` HEAD endpoint avoids dependency probes. Render's existing readiness check remains unchanged.
- Socket.IO remains pinned to 4.8.4 (both server and client). WebSocket-first tries the polling transport if the initial transport fails. Reconnect attempts use randomized bounded delays (up to 15 seconds), generation-scoped join acknowledgements, and no automatic mutation retry on an ambiguous acknowledgement. Engine.IO ping/timeout settings are 25s/20s; compression is enabled above 2 KiB with a concurrency limit of four and no cross-message context takeover. These are conservative configuration choices, not measured latency or wire-byte claims.
- Local idle eviction now checks whether a socket (including a spectator) remains in the room. Cross-node spectator lifecycle and slow-consumer stress testing are still required.

**Deployment sequence:** verify CI for the exact PR head; back up and apply additive migrations in staging; test compact writes and fallback, browser transport fallback and socket resync; compare real Render egress and Cloudflare cache analytics for an equivalent auction. Only after approval, deploy the Worker and backend/frontend with verified environment variables. Do not treat a Wrangler dry-run as a production deploy or a green CI run as an end-to-end bandwidth guarantee.

## Coordinated mutation pipeline and chat delta isolation

- All coordinated general room mutations (`createRoom`, `joinRoom`, `start`, `pause`, `resume`, `next`, `skip`, `endAuction`, `postChat`, `updateSettings`, `addExpansionTeam`, `setPlayingXI`, `tickRoom`, `pauseIdleRoom`) now execute through `AuctionEngine.prepareGeneralMutation` and `RoomCoordinator.withRoomMutation`, staging state changes and deferring `update`, `chat`, `purchase`, `bidTick`, `auditEvent`, `persist`, and outbound webhooks until Redis (`commitRoomSnapshot`) and durable `complete` persistence succeed.
- Failed or unconfirmed storage writes leave authoritative in-memory room state untouched and prevent phantom WebSocket broadcasts or duplicate unlocked Redis writes (`sharedCommitted = true`).
- `postChat` increments room version and persists without broadcasting a full `room:state` snapshot over WebSockets, delivering only the lightweight `room:chat` payload.
- Lot announcements, player finalizations (`soldPurchase` delta), pauses/resumes, timer updates (`room:lot_delta`), and connection presence changes (`room:presence`) emit typed deltas (~0.3–4.5 KB vs 48–120+ KB full `room:state`) synchronized via room version checks and automatic `room:resync` fallback on version gaps. Periodic audit milestone snapshots run every 100 versions alongside lifecycle boundaries.
- Idle active-room auto-pause from `runTickCycle` routes through `withRoomMutation` + `pauseIdleRoom` under the room's distributed lock.
- Periodic/transport snapshots in coordinated mutations, persistence flushes, and milestone audit events omit the redundant deterministic static `queue` (`~218 KB` in Mega mode) whenever no custom catalogue edit was applied to that room, cutting non-bid Redis/Supabase snapshot payloads by ~73% while `hydrateRoomSnapshot` / `applySnapshotInternal` reconstructs the identical `queue` from `auctionMode`.
- Frontend `GET` requests in `apps/web/lib/api.ts` deduplicate concurrent identical in-flight fetches, and `scripts/deploy-all.ps1` refuses to push/deploy from any branch other than `main`.
