# Changelog

## 0.3.0 — Final production release

- **Completed Archives, Playing XI & Secure Exports (`/archive`):** Added persistent Playing XI batting-order lineups, read-only finalized room archives (7–30 day configurable retention), PostgreSQL migration `004_auction_archive.sql` with tombstone room codes & tuning indexes, zero-dependency PDF/XLSX export workers, and portrait-rich Squad Sheet PNG downloads from both live rooms and final results.
- **Bilateral Two-Party Trading:** Enforced version-bound agreements requiring independent buyer + seller confirmations via an accessible confirmation modal before settlement, preserving original auction prices and complete historical trade records.
- **Live Auction Analytics:** Added real-time observed auction intelligence (franchise spend vs. net trade flow, top buys, role spend, contested players, sale trends, and base-price markup) separated from post-auction transfer adjustments.
- **Performance, Coordination & Audio UX:** Optimized room creation (`x-idempotency-key`, skipped remote DB lookup for random room codes), parallelized startup/recovery reads, stabilized chat scroll pinning with unread counts, prioritized active mobile franchises, and fixed Web Audio autoplay gesture unlock across desktop and mobile.

## 0.2.1 — Player image enrichment

- Added a resumable online player-photo discovery worker for all 466 canonical player records.
- Added Wikimedia Commons discovery, Wikipedia PageImages fallback, and optional Google Images discovery via SerpAPI.
- Added image relevance ranking, rights-cleared candidate prioritization, attribution/license metadata, safe local caching, file-size limits, request throttling and retry handling.
- Added a five-image selectable gallery to the active auction player card with source links, rights states, keyboard navigation, accessible selection state and missing-photo fallback.
- Improved thumbnail dimensions, attribution readability, focus-visible treatment, reduced-motion behaviour and mobile layout.
- Added image pipeline docs, UX decision log, reference gallery and verification script.
- Reconciled the historical seed at 466 players, 231 sold, 55 reached-unsold and 180 not reached.

## 0.2.0 — Initial development foundation

- Added Next.js frontend, Node.js/Express API, Socket.IO demo auction engine, seed data, ExcelJS validation, Prisma schema, Docker Compose and reference screenshots.
