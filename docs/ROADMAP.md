# Build roadmap

## Phase 0 — Starter foundation (included)
- [x] Next.js app shell with light/dark theme switch
- [x] Node.js Express API
- [x] Socket.IO room-state connection
- [x] In-memory deterministic auction state machine
- [x] Server-side purse, squad and overseas checks
- [x] Player/purchase/team seed data from the supplied capture
- [x] Excel workbook upload parser and reconciliation preview
- [x] Reference UI screenshots and documentation

## Phase 1 — Identity and room lifecycle
- [ ] Real user accounts or anonymous guest identity with signed session tokens
- [ ] Create/join room, invite links, room visibility and capacity
- [ ] Team reservation and duplicate franchise-claim rules
- [ ] Host permissions and lobby-ready state
- [ ] Disconnect grace period and automatic host migration

## Phase 2 — Production auction engine
- [ ] PostgreSQL transaction for each bid and sale
- [ ] Append-only bid/event log and idempotency keys
- [ ] Distributed deadline worker and recovery after process restart
- [ ] Redis Socket.IO adapter and room presence
- [ ] Configurable increments, nomination, accelerated rounds and tie handling
- [ ] Auction pause/resume/cancel and host controls

## Phase 3 — Squad intelligence
- [ ] Role and overseas composition constraints
- [ ] Minimum squad size and budget feasibility checks
- [ ] Squad cards, player filters and squad export
- [ ] Team comparison, roster gaps and spend curves

## Phase 4 — AI and simulation
- [ ] Configurable automated franchises
- [ ] Bidder strategies: conservative, role-needs, star-chaser, purse-aware
- [ ] Independent player-value model built from sourced cricket statistics
- [ ] Advisor explanations with uncertainty and transparent feature contributions
- [ ] Auction simulation and replay mode

## Phase 5 — Product readiness
- [ ] Load, soak and reconnect tests
- [ ] Abuse/rate-limit controls, anti-bot and audit logging
- [ ] Observability, dashboards, alerts and backups
- [ ] Accessibility, keyboard support and reduced-motion option
- [ ] Privacy policy, terms, data provenance and brand review

Do not market the local starter as production-ready until the persistence, concurrency, security and recovery work above is complete.
