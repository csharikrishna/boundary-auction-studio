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

## Next measured optimization gates

- Reduce external snapshot payload size with pinned immutable catalogue references and a lossless, versioned snapshot schema. Validate migration and replay across old and new versions before rollout.
- Evaluate bounded bid-only checkpoint coalescing or compact durable incremental updates. Do not widen the acknowledged-state recovery-loss window without an explicit durability design and failure tests.
- Replace unnecessary full-state WebSocket broadcasts with typed versioned deltas, preserving complete resync and correct authorization.
- Evaluate safe event batching, compression and reconnect behavior with real clients and isolated infrastructure.
- Use 5 GB as a hard planning constraint for the Hobby workspace, not an assertion that unlimited live games fit within it.
