# Scripts

- `verify-seed.mjs` checks the canonical auction/player JSON counts and money reconciliation.
- `scrape-player-images.mjs` searches all 466 canonical player records, ranks up to five photo candidates, records source/licensing/attribution metadata, and caches only permitted/review-approved assets locally. See `docs/PLAYER-IMAGES.md`.
- `verify-player-images.mjs` validates the image manifest against the canonical player pool, checks five-image limits, source URLs, local paths, and file existence.
- `lib/image-ranking.mjs` contains deterministic name/context/dimension scoring and reusable-license classification; covered by `scripts/tests/image-ranking.test.mjs`.

Useful commands from the repository root:

```bash
npm run verify:data
npm run verify:routes
npm run benchmark:runtime
npm run test:images
npm run verify:images
npm run images:scrape -- --player "Virat Kohli" --dry-run
npm run images:scrape -- --limit 25
npm run images:scrape -- --all
```

<!-- boundary-docs:begin -->
## Module ownership

Offline maintenance, verification, benchmarks, edge worker, and release checks.

`npm run test:soak` runs 100 coordinated lifecycle cycles with local memory-only storage and post-GC resource samples. For a 30-minute local run use `npm run test:soak -- --cycles 900 --seconds 1800`. This verifies lifecycle cleanup and measures retained heap, not hosted network/storage capacity. Tombstones remain until their TTL by design.

`npm run test:production-smoke` requires explicit execution and origin confirmation; creates only one private non-durable QA room. See [deployment](../docs/CLOUD-DEPLOYMENT.md).

`npm run verify:production` checks operator-supplied production configuration without network access by default; `-- --live` explicitly enables read-only probes. See [deployment](../docs/CLOUD-DEPLOYMENT.md).

`npm run test:load -- --rooms 1 --participants 2 --bids 12` and `npm run test:load:100` exercise local memory-only fixtures, bound to loopback. Larger workloads model distinct room source IPs through the fixture-only trusted loopback proxy; production rate limits and configuration are unchanged. Reports include accepted/rejected bid acknowledgements, p99, heap/RSS and event-loop delay. These are short synthetic workloads, not hosted capacity or leak certification.

`npm run benchmark:compare-load -- /path/to/installed-baseline 3` alternates three same-machine baseline/head pairs per 30/100-client workload, checks complete bid acceptance, reports paired median p95, p99 and resource samples. Uses a 35% relative and 2/3 ms absolute paired-delta gate (both must be exceeded), plus 50/75 ms median ceilings; 4/8 ms are optimization targets, not hosted guarantees. Requires identical lockfile and workload script. PR CI compares its base commit; use a prior known-good checkout for investigations. A dependency/workload change needs an explicitly updated comparison protocol, not a silently invalid comparison.

`npm run benchmark:profile-load` (or `-- --rooms 10 --participants 10 --bids 12`) runs the unchanged load fixture with isolated method probes. Reports per-bid wall time for transport/preauthorization, queue, lock, shared reads, under-lock authorization, staging excluding snapshot clone, clone, shared write, commit/broadcast, unlock, response delivery and an unattributed residual. Slowest 5% means are computed from the same samples; never sum separate phase percentiles. Probe overhead and local scheduling are included. Memory-only measurements are not Redis or production WAN measurements.

`npm run benchmark:runtime` measures the current pool query and full/compact snapshot sizes without an untracked baseline import. Compare separate clean checkouts using the same Node version, dataset, hardware and workload; do not report a speedup from unrelated samples.

- `cloudflare-cdn-worker.mjs`: Cloudflare Worker edge cache for allowlisted public JSON routes (`/edge-api/teams`, `/edge-api/dashboard`, `/edge-api/player-images/status`, `/edge-api/players/:id/images`) and `/player-images/*` assets. Enforces `403` on auth headers (`Authorization`, `Cookie`, `x-admin-key`, `x-participant-id`, `x-room-access`), safe `Vary` (`accept-encoding`, `origin`), no redirects (`redirect: "error"` + `r.redirected`), bounded streaming (`MAX_JSON_BYTES = 512 KiB`, `MAX_IMAGE_BYTES = 2 MiB` via `readBounded`), and immediate `cache.delete(key)` on `401`/`403`/`404`/`410` or invalid origin responses. Covered by `scripts/tests/edge-worker.test.mjs`.
- `probe-edge.mjs`: Read-only explicit-origin smoke check for deployed edge worker routes; see [edge guide](../docs/EDGE-MOBILE-EXPERIENCE.md).
- `verify-architecture.mjs`: Checks the 1,000-line physical cap, portable-AI import isolation, workspace-resolved production runtime cycles, dependency directions, and rejection of computed module loading.
- `verify-docs.mjs`: Validates required directory READMEs, managed relative links, module inventories, environment-example keys, and [module contracts](../docs/MODULE-CONTRACTS.md) source symbols.
- `verify-routes.mjs`: Validates HTTP, Socket.IO, Voice, Navigation, and Edge CDN route contracts.

Run from the repository root. Do not run scraping or deploy commands automatically; verify licensing and environment first. AI experiments are offline, not part of live requests.

See [repository architecture](../docs/ARCHITECTURE.md) and [agent instructions](../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- benchmark-ai.ts
- benchmark-runtime.ts
- cloudflare-cdn-worker.mjs
- compare-load.mjs
- deploy-all.ps1
- enrich-player-profiles.mjs
- lib/
- lifecycle-soak.ts
- load-test.mjs
- optimize-player-images.mjs
- prepare-player-evidence.mjs
- probe-edge.mjs
- production-smoke.mjs
- profile-load.mjs
- redis-release-check.ts
- release-browser-check.py
- scrape-player-images.mjs
- stamp-web-release.mjs
- tests/
- transport-process-load.mjs
- transport-qualification.mjs
- verify-architecture.mjs
- verify-docs.mjs
- verify-export-files.mjs
- verify-player-evidence.ts
- verify-player-images.mjs
- verify-production.mjs
- verify-routes.mjs
- verify-seed.mjs
- voice-p2p-browser-check.py
<!-- module-inventory:end -->
<!-- boundary-docs:end -->

Transport diagnostic (PR only): compare production-equivalent compression, level 1, higher threshold and uncompressed reference, with selected transport combinations, using disposable worktrees and CI Redis. Captures server CPU, memory, event loop, reconnect, REST, and WebSocket TCP bytes. Reports 500 ms latency failures without aborting the other variants; no candidate is authorized for merge until exact-head performance and correctness qualification. This is not a production benchmark.

The follow-up compression sweep preserves the 2 KiB baseline and varies thresholds 3–7 KiB and concurrency limits 8/16/32 separately, using the same four workload configurations and byte accounting. No new runtime defaults until evidence establishes a useful latency/bandwidth trade-off.

Selected runtime candidate: `WS_COMPRESSION_CONCURRENCY` defaults to 4, supports 8/16/32 and preserves the 2048-byte threshold and no-context-takeover settings. Exact-head fixture imports the production helper; compares default memory mode (4) and explicitly selected Redis mode (32), with five matched rounds. Diagnostic acceptance checks tail latency, REST, reconnection, wall time, CPU, RSS and egress; failed acceptance blocks production enablement, not measurement collection. This is not a claim of deployment readiness.

Selected transport qualification runs the full exact PR checkout against the disposable baseline checkout. It also checks server event-loop tail delay; opt-in compression remains disabled by default if diagnostic acceptance fails.
