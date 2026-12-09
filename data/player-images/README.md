# Player image asset index

`index.json` is a generated manifest keyed by the canonical player ID in `data/player-pool.json`. The scraper stores at most five ranked images per player and records original source, source page, license, attribution, dimensions, content hash, and local cache path.

Run `npm run images:scrape -- --limit 25` to enrich a sample, or `npm run images:scrape -- --all` for the full pool. The process is resumable; use `--force` to refresh existing records. See `docs/PLAYER-IMAGES.md` for source and licensing behaviour.

The initial manifest deliberately contains pending rows for all players. It does not invent or fabricate portraits.

<!-- boundary-docs:begin -->
## Module ownership

Source/manifest portrait data.

Individual player directories are covered collectively. Maintain provenance, rights and manifest validation.

See [repository architecture](../../docs/ARCHITECTURE.md) and [agent instructions](../../AGENTS.md).
<!-- boundary-docs:end -->
