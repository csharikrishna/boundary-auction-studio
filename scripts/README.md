# Scripts

- `verify-seed.mjs` checks the canonical auction/player JSON counts and money reconciliation.
- `scrape-player-images.mjs` searches all 466 canonical player records, ranks up to five photo candidates, records source/licensing/attribution metadata, and caches only permitted/review-approved assets locally. See `docs/PLAYER-IMAGES.md`.
- `verify-player-images.mjs` validates the image manifest against the canonical player pool, checks five-image limits, source URLs, local paths, and file existence.
- `lib/image-ranking.mjs` contains deterministic name/context/dimension scoring and reusable-license classification; covered by `scripts/tests/image-ranking.test.mjs`.

Useful commands from the repository root:

```bash
npm run verify:data
npm run verify:routes
npm run test:images
npm run verify:images
npm run images:scrape -- --player "Virat Kohli" --dry-run
npm run images:scrape -- --limit 25
npm run images:scrape -- --all
```

<!-- boundary-docs:begin -->
## Module ownership

Offline maintenance, verification, benchmarks and release checks.

Run from the repository root. Do not run scraping or deploy commands automatically; verify licensing and environment first. AI experiments are offline, not part of live requests. probe-edge.mjs is a read-only explicit-origin smoke check; see [edge guide](../docs/EDGE-MOBILE-EXPERIENCE.md). verify-architecture.mjs checks physical line limits and direct AI-core import boundaries.

See [repository architecture](../docs/ARCHITECTURE.md) and [agent instructions](../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- benchmark-ai.ts
- benchmark-runtime.ts
- cloudflare-cdn-worker.mjs
- deploy-all.ps1
- enrich-player-profiles.mjs
- lib/
- load-test.mjs
- optimize-player-images.mjs
- prepare-player-evidence.mjs
- probe-edge.mjs
- redis-release-check.ts
- release-browser-check.py
- scrape-player-images.mjs
- tests/
- verify-architecture.mjs
- verify-docs.mjs
- verify-export-files.mjs
- verify-player-images.mjs
- verify-routes.mjs
- verify-seed.mjs
- voice-p2p-browser-check.py
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
