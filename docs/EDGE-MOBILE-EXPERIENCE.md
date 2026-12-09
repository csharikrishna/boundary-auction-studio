<!-- boundary-docs:begin -->
# Edge and mobile experience

## Ownership and data flow
Vercel serves the Next.js HTML with nonce-based CSP. The browser preconnects to configured HTTPS API/CDN origins and warms only its selected arena bundle while the authorized room snapshot is fetched directly from Render. The direct API caches successful CORS preflight permissions for up to 600 seconds (actual authorization still runs per request), and bodyless GETs avoid unnecessary JSON content-type preflights. Room creation handoff, passcode checks, signed seats and Socket.IO synchronization remain authoritative at Render. Do not proxy room reads, mutations, exports, admin routes or WebSocket/voice through shared edge caches.

Cloudflare remains asset-first: existing portraits are static assets, while missing images and the four explicitly allowlisted public route families reach the Worker. The browser routes dashboard, teams, image status and per-player image metadata to the edge; query-dependent players/purchases and all private operations remain direct. Edge failure/429/5xx opens a 30-second browser cooldown; the edge attempt has an 1.8-second timeout. Public GETs without custom cancellation can share an in-flight request in the browser, never across Worker request contexts.

## Cache and safety
- Worker uses a canonical versioned key including the configured origin. Query parameters are ignored only on these public resource paths. Credentials, unsupported methods, non-image fallback paths and JSON ranges are rejected.
- Public JSON must explicitly allow public caching, contain no Set-Cookie, have a safe Vary and fit a 512 KiB limit. Private or ambiguous responses fail closed. Origin redirects are disallowed. Origin timeout is 3.5 seconds. Fresh TTL and stale window are bounded by origin policy and route caps. A bounded per-isolate stale refresh guard avoids concurrent refreshes in the same isolate; cold misses and other PoPs can still independently reach origin. No shared cross-request fetch promises.
- The origin and Worker align image cache policy: hashed image paths use immutable caching; non-hashed/stock fallback uses one-hour caching. Range requests bypass the Worker cache and forward Range. Invalid MIME, private responses and cookies are rejected. Browser portraits try origin if the CDN fails. Asset-first responses have their own [headers](../apps/web/public/_headers); do not force all static images through the Worker.
- The [service worker](../apps/web/public/sw.js) intercepts only same-origin raster paths with no query/range. It caches successful hashed images with a declared length at most 256 KiB, up to 400 entries, seven-day age and a soft 40 MiB origin storage budget. Cross-origin CDN portraits use ordinary HTTP caching. Stock fallback is precached; no arbitrary message-based fetching. Old service-worker caches are removed on activation. A hashed immutable URL is not an immediate revocation mechanism: deleting a published photo requires asset removal, cache invalidation where available, and documenting client cache expiry.
- No additional Cloudflare service, billing activation, R2, Durable Object, paid TURN, KV or account credential is required by this PR. The existing Worker deployment still needs normal Cloudflare account access. Keep the existing Workers Free plan and asset-first routing. Free Worker calls have quotas; a 429 falls back to the origin. Verify actual account setup and limits separately.

## Mobile UX
Keep the current desktop composition. Mobile uses 44px quick navigation targets, a clearer bid dock, a subtle value animation without remounting the timer, and reduced decorative motion. Existing Web Audio cues remain locally synthesized, opt-out via mute; confirmed own bid, sale, trade and swap events can trigger short haptics when supported, visible and not reduced-motion. Native share uses the same room URL, falls back to clipboard or WhatsApp. No historical purchase replay. Low-data/2G skips image warmup, other mobile clients preload one next image at low priority (desktop three).

## Tests, operation and rollback
Run existing CI, `node --test scripts/tests/edge-worker.test.mjs`, and normal browser/voice integrations. For authorized staging or production verification, run:
```sh
node scripts/probe-edge.mjs https://EDGE_HOST https://API_HOST /player-images/PLAYER/HASHED.webp
```
This read-only probe reports HTTP status, bytes, elapsed time and cache headers, checks allowed routes, private route rejection and method rejection. It does not prove globally distributed cache hit rate. Review Cloudflare Worker request counts, cache status and Render outbound usage before/after comparable traffic; no account metrics are available in CI. Check repeat invite opening, mobile 360/390/430 widths, both themes, slow/offline network, native share, reduced motion, purchase feedback, private room entry, reconnection and CDN failures on actual devices.

Deploy only from verified main with the existing Free account. Review the Worker version in the Cloudflare dashboard; roll back to the previous healthy version if smoke checks fail. Unset NEXT_PUBLIC_CDN_URL and rebuild the frontend to route public reads/images back to origin if necessary. No deploy or provider configuration change is part of this PR.

Official references: [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/), [static asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).
<!-- boundary-docs:end -->
