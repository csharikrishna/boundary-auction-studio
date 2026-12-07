# Production hardening rollout

This branch addresses the security, realtime, persistence, performance and auction-integrity audit against main d86a596492359636dec38f990cfed4adb8096006.

## Changes

- Multi-instance coordination (`RoomCoordinator`): Redis per-room distributed locks (`boundary:lock:<roomId>`) with Redis snapshot version barriers before mutations and write-through before unlock, short-TTL tick leases (`boundary:ticklease:<roomId>`) so only one node advances timers/AI bids, and Redis Pub/Sub WebSocket fan-out across instances.
- Durable append-only event log (`public.auction_room_events`, immutable `BEFORE UPDATE` trigger) with automatic trailing-event crash recovery replay in `restoreRoom` and `GET /api/rooms/:roomId/events`.
- Per-session revocation (`public.revoked_participant_sessions` + Redis + WebSocket immediate disconnect on `POST /sessions/logout` and `POST /participants/:seatId/revoke`), optional private passcode-protected rooms (`scrypt1` salted hashes, `POST /unlock`, HMAC `r1` access tokens), and nonce-based Content Security Policy (`apps/web/proxy.ts` + strict API CSP).
- Signed, server-issued, room-bound participant credentials; REST and Socket.IO enforce ownership and room binding. Internal engine calls require explicit system actors. Creator enrollment is atomic for clients supplying creator details.
- Webhooks are restricted to supported Discord/Slack HTTPS endpoints, with DNS validation, pinned TLS connections, no redirects, bounded timeouts and payloads. Public room state omits webhook URLs.
- Admin authorization precedes multipart buffering. Upload concurrency, archive expansion, image dimensions and pixel count are bounded. Sharp is mandatory. Image approval is not proof of license.
- Database RLS and version-aware transactional room/purchase persistence, retries, queue health, recovery from newer cached state, durable catalog and image overrides.
- Bid price/player identity checks, reserved leading bid funds and squad/overseas capacity, corrected trade accounting, closed-auction offer cleanup and immutable current/sold player eligibility.
- Reconnect state recovery, multi-tab presence, no unsafe duplicate REST replay, pool query cache keyed to pool revision, stale search result suppression, lower timer/render cost and trade-aware purse display.
- Redis rate limits with bounded local fallback, per-participant socket throttling, secure random room codes, socket/room capacity, proxy and origin configuration, security headers.
- CI runs seed verification, type checking, automated tests, production builds and high-severity dependency audit. Workbook preview validates the actual bundled fixture and flags inconsistencies without activating uploaded data.

## Deployment checklist

1. Back up the database and apply migration `002_production_integrity.sql` after migration 001 using the Supabase SQL editor or the project's migration procedure. Verify RLS and service-role access in staging.
2. Configure a stable, private `PARTICIPANT_SESSION_SECRET` and a private `IMPORT_ADMIN_KEY`. Do not expose either through NEXT_PUBLIC variables. Set explicit trusted frontend origins; validate proxy hop settings for the hosting topology. Keep preview origins disabled unless deliberately required.
3. Deploy matching server and web versions together. Signed credentials replace legacy browser-generated IDs; complete existing auctions before rollout or create fresh rooms. Existing legacy custom image bytes not present in durable storage may need manual re-upload.
4. Smoke-test room creation, guest enrollment, bids, trades, reconnection across multiple tabs, admin image upload, webhook delivery, persistence restoration and mobile layouts in staging.
5. Check health endpoints and storage queue metrics. Do not run multiple independent auction engine instances against the same rooms.

## Deliberate limitations / follow-up

- Room state remains readable by room code; private rooms require a separate access-control product decision. Credentials are bearer tokens stored in browser local storage; per-token revocation/rotation and stronger session storage are follow-up work.
- The engine is single-authority, not a distributed consensus system. Redis rate limits and transactional snapshots do not provide multi-writer coordination or a crash-proof append-only event log. Abrupt termination can still lose in-flight unpersisted changes.
- CI is not evidence of a live Supabase migration, production DNS/webhook delivery, sustained load, real-browser E2E behavior or comprehensive penetration testing. Those are rollout gates. Security headers are a baseline, not a complete CSP rollout.
- Workbook import is a bounded read-only preview for the supported auction workbook schema; unsupported ZIP/XML variants intentionally fail closed. No external formulas are evaluated.
