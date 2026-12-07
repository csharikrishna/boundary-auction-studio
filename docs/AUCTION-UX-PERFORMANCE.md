# Auction UX and room creation: first pass

Based on the live light-theme screenshots and source at 6a7958674bfd5f4577f7f4771297ede206889d57. Preserve the navy/gold identity and orbital arena. This PR is independent of experimental player intelligence PR #2.

## Creation path
The previous successful POST already returns a sanitized room state with a creator credential. Navigation immediately issued GET again and opened an unauthenticated socket before storage identity loaded. A short-lived one-shot in-memory handoff now skips that initial GET on successful create, with normal socket reconciliation and disconnected polling. Direct joins and refreshes still use the authenticated GET path. The API still owns all state and credentials. Network failures are no longer misreported as 404. No unsafe automatic retry of POST.

Recovery now runs cache and database snapshot reads concurrently, retaining version comparison and audit replay. The POST reports Server-Timing rate, recovery, mutation and total durations. Audit replay, locks and durable persistence remain intact. No database migration or production environment changes.

## UX
1200px desktop breakpoint prevents the known three-column minimum-width overflow at 1024px. Tablet bid dock continues to 1199px. Larger standard ten-team spotlight on sufficiently wide/tall displays only. Activity filters + scroll preservation, host end confirmation, safer keyboard bidding, confirmed-state bid audio/haptics, waiting-room manager counts and connection labels.

## Validation / next gates
CI is not a deployed browser or load test. Measure actual production POST /api/rooms Server-Timing and browser click-to-room render for warm/cold starts, across quick/mini/mega and private/custom rooms. Capture p50/p95 over representative staging runs; do not create synthetic rooms in live public service. Suggested warm targets: p95 POST <800ms, p95 click-to-waiting-room <1.5s on a stable connection. Verify network overhead and cold-start separately, including any hosting sleep/region mismatch. Consider idempotency keys and a single durable collision-check RPC after measuring. Test 360,390,768,1024,1200,1440,1920 widths and 10–15 teams, both themes, keyboard/modal interactions and reconnects. Visually verify larger spotlight does not overlap ring seats; preserve dense 11–15-team sizing. Next: persistent live ticker on subviews, accessible focus management, compact lobby franchise grid, bid budget preview and data-based profiles only after research approval.

Second pass: concurrent local startup reads and independent Supabase catalogue/image recovery reads (still fail closed, not lazy startup). Desktop live ticker keeps the current lot and timer visible on secondary views without enabling accidental off-stage bids. Mobile host controls are collapsible. Waiting franchise cards use available desktop width. The deployed timing and visual checks remain pending.

Reconciled current main ca3e5da33ca4e9c63cecb333392ee90f71db14b0: preserve its stable socket/ref-based rejoin behavior, also defer first socket until identity hydration and include private access on timeout resync. Load script reports mixed-format room creation duration (local in-memory only; not production latency).
