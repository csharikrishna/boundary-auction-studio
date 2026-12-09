# Release acceptance — PR #18

Baseline: main 2f166c165b8c3bc8240845b44cb99a62212da471, after PRs #16 and #17.
This is a focused integration and operational acceptance phase, not a feature
rewrite or production deployment approval.

## Contract gate

Run `npm run verify:routes` from the repository root. The check traverses actual
TypeScript HTTP wrapper calls and Express registration declarations, comparing
HTTP method plus path (dynamic parameter names are normalized). It also checks
literal game Socket.IO command/event names, internal literal Link destinations,
and registration of HTTP, socket and voice gateway modules. The six intentional
non-wrapper endpoints are explicitly documented in the script. These include
health/live, admin metrics, room event diagnostics, compact image data, player
image lookup, and administrator XLSX import. Never remove an endpoint only
because it is not used by the web wrapper.

At the current PR #18 checkpoint, `npm run verify:routes` reported 45 browser HTTP signatures, 51 backend HTTP signatures, 20 socket commands, 8 socket broadcasts, 15 voice RPCs, 8 voice broadcasts, 5 pages, 5 nav targets, and 4 edge rules.
This is a static linkage check, not proof of all dynamic routing, middleware authorization, payload contracts or UI interactions. Runtime integration remains required.

## Confirmed linkage fixes

- Auction completion passes the offline performance evidence provider into
  final rankings; previously only the optional ranking parameter and AI
  adapter were wired. Completion-path regression exercises the provider.
- Export downloads use the portable disposable request deadline, including
  body consumption and object URL cleanup; no dependency on AbortSignal.timeout.
- Socket join/resync require a newly accepted snapshot as well as an ACK.
  REST recovery does not falsely report a healthy socket subscription.
  Stale/wrong-room REST responses cannot unblock mutation commands; ambiguous
  REST errors require recovery without repeating the original mutation.
- Browser integration adds a disposable simultaneous transport/REST outage,
  missed authoritative chat and eventual recovery scenario. Initial test
  exposed a CSP-incompatible Playwright wait; the test uses locator
  assertions instead of weakening CSP. Verify exact-head integration.

## Offline player evidence & hardening results (PR #18)

- **AUD-08 / AUD-22 / AUD-24:** `recoveryAuthHardening.test.ts` verifies join/resync ACK correlation, live socket expiry revalidation, and end-to-end credential rotation across REST, Socket.IO, and Voice gateways; `coreIntegrityHardening.test.ts` verifies Redis ZSET-backed distributed presence leases (`AUD-22`) and versioned `p2`/`r2` credential rotation/revocation (`AUD-24`).
- **Offline player evidence (`data/player-evidence.json`):** Populated from Cricsheet Open Data (CC BY 4.0) across **1,243** IPL matches (seasons 2008–2026): **466** catalog players, **148** registry-matched, **83** verified evidence records, **8** ambiguous matches, and **383** unknown (`coverageRatio: 0.1781`). `catalogSha256` verification normalizes CRLF/LF line endings (`\r\n` -> `\n`) so Windows and Linux environments validate identically.
- **Performance, soak & responsive UI audit:**
  - `npm run test:load`: 5 rooms, 30 clients, 60 bids, p50 6.7ms / p95 10.6ms (537ms wall).
  - Controlled `perf-soak.mts`: `5-rooms-30p` (60 bids, p50 6.23ms / p95 7.61ms), `3-ai-rooms` (24 human bids with AI bots, p50 14.20ms / p95 20.66ms), concurrent PDF+XLSX exports (p50/p95 11.49ms, 429 admission cap on 4-way burst), and `soak-15-cycles` (heap 26.33->26.94MB / +0.61MB, 0 ghost timer handles before/after).
  - Playwright Chromium responsive audit across `360x800`, `768x1024`, and `1440x900` in both `light` and `dark` themes on Home, Live Arena, Pool, Trades, and Analytics: 0px horizontal overflow, 0 console errors, 0 page errors.

## Release gates still requiring evidence

1. Run the full existing CI and integration workflows on the exact release head.
2. Verify migration 007, 010 and 011 applied status, backup/restore and safe rollout order before production traffic. Do not apply them automatically.
3. Verify actual production environment values and provider rollout status (Render, Vercel, Redis, Supabase, optional Cloudflare). No new paid services.
4. Physical Android/iOS and slow-network testing, complete multiplayer playtest, live resource measurements, and data/image licensing.
5. No production migration, deployment, or merge without authorization.

Use the existing operational guides for rollback and provider procedures.
Record precise checks, commit IDs and limits rather than asserting perfection.
