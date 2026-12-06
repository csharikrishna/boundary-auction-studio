# Player image enrichment pipeline

Boundary Auction Studio includes a resumable image-discovery and local-cache worker for the 466 canonical player records.

## What it does

For each player in `data/player-pool.json`, the worker:

1. Searches Wikimedia Commons using the exact player name.
2. Reads Commons image metadata, dimensions, thumbnails, license information, creator/credit, and source-file page.
3. If fewer than five likely candidates are found, checks Wikipedia PageImages (the API request asks for free-licensed page images).
4. If fewer than five candidates are still found and `SERPAPI_KEY` is configured, optionally searches Google Images through SerpAPI. This is an external API integration, not HTML scraping of Google Search.
5. Scores candidates against the player's full name, metadata, image dimensions/aspect ratio, and cricket/portrait context. It penalizes logos, signatures, posters, jerseys, and unrelated assets.
6. Keeps up to five ranked candidates, de-duplicates them, and records source and rights metadata.
7. Downloads locally only candidates whose license is recognized as reusable, unless the operator explicitly opts into downloading unverified assets.
8. Saves progress after each player so interrupted jobs can resume.

The worker does **not** fabricate missing player portraits. Some players may have fewer than five discoverable or reusable photographs. The live gallery displays only reusable-licensed images or images explicitly downloaded by an operator after review; unverified results remain in the manifest for review and are not automatically shown to bidders. The manifest reports `complete`, `partial`, or `failed` rather than pretending every record has five images.

## Setup

Copy `.env.example` to `.env` and set a real contact string:

```dotenv
IMAGE_SCRAPER_CONTACT=you@example.com
```

Wikimedia requires an identifying User-Agent. The worker sends `BoundaryAuctionStudio/0.2.1 (<contact>) Node.js image-enrichment-worker`, limits concurrency to at most three, uses 720-pixel thumbnails to keep the player-photo cache lean, spaces API requests, and honors `Retry-After` on 429/503 responses. Do not remove these safeguards or rotate identities to evade rate limits.

Optional broader image discovery:

```dotenv
SERPAPI_KEY=your_serpapi_key
```

SerpAPI's image search results are marked with `license: Unknown`. They can appear as remote previews but are not downloaded by default. A search-engine result is not proof that an image is licensed for reuse.

## Commands

From the repository root:

```bash
# Smoke-test one named player; does not change the manifest or download files
npm run images:scrape -- --player "Virat Kohli" --dry-run

# Enrich a small batch first
npm run images:scrape -- --limit 25

# Continue processing all pending and partial players
npm run images:scrape -- --all

# Refresh complete records too
npm run images:scrape -- --all --force
```

Supported options: `--all`, `--limit N`, `--start N`, `--player NAME`, `--max-images N` (1–5), `--delay-ms N` (minimum 350 ms), `--force`, `--dry-run`, and `--include-unverified`.

The default is five images per player. Partial records are eligible for another run; complete records are skipped unless `--force` is used.

## Files and API

- Source player pool: `data/player-pool.json`
- Image manifest: `data/player-images/index.json`
- Downloaded images: `apps/web/public/player-images/<player-id>/`
- Player image endpoint: `GET /api/players/:id/images`
- Pipeline status endpoint: `GET /api/player-images/status`

The manifest records each candidate's rank, provider, title, preview URL, local URL, source page, source label, license, license URL, attribution, dimensions, SHA-256, byte count, verification flag, and download status. `complete` means the search process found the configured number of candidates; it does not mean every candidate is reusable-licensed or locally cached. Check `verifiedLicense`, `downloadStatus`, and `localUrl` separately.

The live auction player card renders a large selected image plus five thumbnail slots. Selecting a thumbnail switches the main photo. The source link and rights status are visible next to the gallery. Missing images use a player-initial fallback; broken remote image URLs are hidden from the selectable set.

## Licensing and production policy

- Wikimedia Commons files are eligible for local caching only when the returned license metadata matches a recognized reusable family (for example CC BY, CC BY-SA, CC0, public domain, GFDL, or another clearly identified free license). Always check the original file page for exact conditions.
- Wikipedia PageImages results are requested with `pilicense=free`, but the worker keeps them as remote previews until the original file license and creator attribution are verified.
- SerpAPI/Google Images results are unverified by default. They are previews only until an operator confirms reuse rights.
- `--include-unverified` or `IMAGE_ALLOW_UNVERIFIED_DOWNLOAD=true` overrides the default download guard. This is an explicit operator override, not a license grant. The operator remains responsible for confirming source terms and attribution before public/commercial deployment.
- The app should always show attribution and link to the source page. Do not strip author or license metadata.
- No attempt is made to bypass robots policies, paywalls, authentication, anti-bot controls, or access restrictions. The pipeline uses documented APIs and licensed source metadata.

For commercial use, create a human review/approval step before publishing any photo, retain license snapshots and attribution, and ask the rights holder or counsel about any unclear case.

## API policy references

- [Wikimedia API etiquette](https://www.mediawiki.org/wiki/API:Etiquette): identifies the client with a meaningful User-Agent, recommends considerate request sequencing/caching, and describes backoff behaviour.
- [Wikimedia API rate limits](https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits): documents the 2026 rate-limit framework, three-or-fewer concurrent requests recommendation, and Retry-After handling.
- [MediaWiki PageImages](https://www.mediawiki.org/wiki/Extension:PageImages/en): documents thumbnail metadata and the `pilicense=free` option used for Wikipedia fallback discovery.
- [Wikimedia API access policy](https://www.mediawiki.org/wiki/Wikimedia_APIs/Access_policy): describes client identification and reuse/licensing obligations.
