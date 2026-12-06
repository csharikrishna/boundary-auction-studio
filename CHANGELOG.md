# Changelog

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
