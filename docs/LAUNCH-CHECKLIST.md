# Product and release checklist

## Design quality

- [ ] White/light and dark themes have equivalent contrast and component polish.
- [ ] Theme preference persists per user/device and respects system preference on first visit.
- [ ] Layout works from 360px mobile width through desktop ultrawide.
- [ ] Focus states, semantic labels, keyboard operation and screen-reader announcements are complete.
- [ ] Reduced-motion preference is respected.
- [ ] Auction countdown remains readable and non-colour cues identify timer warnings/results.
- [ ] Empty, loading, offline, error and completed states are designed.

## Game rules

- [ ] Room owner can configure mode, purse, bid timer, increment and squad constraints before start.
- [ ] Room code/invite flow and member capacity work.
- [ ] A franchise can be claimed by only one active participant per room.
- [ ] Only authorized room members can bid for their assigned franchise.
- [ ] Bid increments and all limits are checked on the server.
- [ ] Bids are serialized and sales are idempotent.
- [ ] Sold, unsold, skipped and withdrawn player states are unambiguous.
- [ ] Squad constraints can be configured by auction mode.
- [ ] Host-only controls include pause, resume, next, skip and cancel with audit events.

## Reliability and security

- [ ] Authentication/session identity and authorization are implemented.
- [ ] Every state-changing request has validation and rate limiting.
- [ ] PostgreSQL transactions and unique constraints protect purchases and purse deductions.
- [ ] Room state/deadline can be restored after server restart.
- [ ] Redis adapter and worker support multi-instance deployment.
- [ ] Reconnect/resume and host migration have deterministic tests.
- [ ] Secrets and admin endpoints are protected.
- [ ] Backups, monitoring, alerting and error reporting are configured.
- [ ] Dependency and container vulnerability scans pass.

## Data and legal

- [ ] Player statistics are sourced from a licensed, attributable provider.
- [ ] Player images, logos, team marks and names are reviewed for use rights.
- [ ] The captured simulation dataset is replaced or used under an appropriate license before public launch.
- [ ] Privacy policy, terms, retention and account deletion flows are published.
- [ ] No PlayAuctionGame branding, source code or proprietary assets are copied.

## Performance / scale

- [ ] Load test with expected concurrent rooms and active bids.
- [ ] Soak test timers, WebSockets and reconnection over multiple hours.
- [ ] Test network jitter, stale clients, duplicate commands and simultaneous bids.
- [ ] Check mobile battery/render performance during a full auction.
- [ ] Establish latency and availability SLOs.
