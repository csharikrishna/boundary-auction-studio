# Scripts

- `verify-seed.mjs` checks the canonical auction/player JSON counts and money reconciliation.
- `scrape-player-images.mjs` searches all 466 canonical player records, ranks up to five photo candidates, records source/licensing/attribution metadata, and caches only permitted/review-approved assets locally. See `docs/PLAYER-IMAGES.md`.
- `verify-player-images.mjs` validates the image manifest against the canonical player pool, checks five-image limits, source URLs, local paths, and file existence.
- `lib/image-ranking.mjs` contains deterministic name/context/dimension scoring and reusable-license classification; covered by `scripts/tests/image-ranking.test.mjs`.

Useful commands from the repository root:

```bash
npm run verify:data
npm run test:images
npm run verify:images
npm run images:scrape -- --player "Virat Kohli" --dry-run
npm run images:scrape -- --limit 25
npm run images:scrape -- --all
```
