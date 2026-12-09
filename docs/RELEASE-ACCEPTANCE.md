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

At checkpoint e328c1f0f6710b174e7d3577772b327e1e56e59e the gate reported 44
browser HTTP signatures, 50 backend HTTP signatures, 6 external dispositions,
20 socket commands, 8 broadcasts, 27 frontend game-event names, and 5 pages.
Core CI passed (145 server and 40 script tests, no reported vulnerabilities).
This is a static linkage check, not proof of all dynamic routing, middleware
authorization, payload contracts or UI interactions. Runtime integration remains
required.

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

## Release gates still requiring evidence

1. Run the full existing CI and integration workflows on the release head.
2. Complete lost-ACK/reconnect edge cases and update AUD-08 only on evidence.
3. Populate offline player evidence using reviewed IPL-only data, permitted
   redistribution, explicit season cutoff and identity reconciliation. The
   optional data/player-evidence.json is absent at baseline; unknown is valid
   fallback, not evidence of historical performance. Verify generated artifact
   and deployed file placement, coverage and provenance before claiming active
   data-driven ratings. Keep real data out of runtime downloads.
4. Check credential expiry and rotation across REST, already-bound sockets,
   voice and legacy seats. Existence of helper functions alone is not proof
   of end-to-end credential renewal.
5. Verify migration 007, 010 and 011 applied status, backup/restore and safe
   rollout order before production traffic. Do not apply them automatically.
6. Verify actual production environment values and provider rollout status
   (Render, Vercel, Redis, Supabase, optional Cloudflare). No new paid services.
7. Physical Android/iOS and slow-network testing, complete multiplayer
   playtest, live resource measurements, and data/image licensing.
8. No production migration, deployment, or merge without authorization.

Use the existing operational guides for rollback and provider procedures.
Record precise checks, commit IDs and limits rather than asserting perfection.
