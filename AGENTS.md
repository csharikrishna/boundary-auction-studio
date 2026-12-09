<!-- boundary-docs:begin -->
# AGENTS.md — Boundary Auction Studio

## Mission and authority
Boundary is a real-time multiplayer auction game with cricket-specific gameplay and reusable trading, voice and adaptive auction intelligence. Preserve behavior, security, performance and free-tier operation. The actual source, tests and deployed configuration are authoritative; historical reports are evidence of past runs, not guarantees.

## Start here
- [README](README.md): setup and product overview.
- [Architecture](docs/ARCHITECTURE.md): system boundaries and critical flows.
- [Module contracts](docs/MODULE-CONTRACTS.md): ownership, dependency rules, state and transaction invariants.
- [Documentation index](docs/README.md): feature, operations and security references.
- [Contributing](CONTRIBUTING.md): change and verification workflow.
- [Backend](apps/server/AGENTS.md) and [frontend](apps/web/AGENTS.md): scoped rules.

## Navigation
| Task | Owner |
| --- | --- |
| Auction rules, lifecycle and persistence staging | apps/server/src/auction |
| Reusable AI policy | apps/server/src/auction-intelligence |
| Cricket-specific AI input | apps/server/src/auction/ai |
| Trade rules | apps/server/src/auction/trading |
| HTTP and Socket.IO | apps/server/src/http and apps/server/src/ws |
| Redis, locks, Supabase and sessions | apps/server/src/infra |
| Voice signaling | apps/server/src/voice |
| Browser voice | apps/web/lib/voice and apps/web/components/voice |
| Arena UI and shared room state | apps/web/components/auction and apps/web/hooks |
| Offline datasets and experiments | data and scripts |

## Non-negotiable engineering rules
- Server authority: never trust client money, timing, ownership, permissions or an AI decision without authoritative validation.
- Keep coordinated mutations, snapshot staging, version checks, Redis fencing and durable trade commits intact. Do not downgrade a shared-storage failure to unsafe local writes.
- Preserve integer lakh currency, legal bid increments, room/lot identity, role and overseas constraints; avoid stale bids and duplicate settlement.
- Versioned deltas, bounded caches and event-driven scheduling are deliberate. Avoid repeated full snapshots, polling, unbounded queues and unnecessary Redis writes.
- Keep P2P audio off Render; no payment registration or new external AI API. Optional SFU remains explicitly configured. Document STUN limitations and protect mic consent.
- AI policies and seeds remain private; no fake player rankings, price-as-skill proxies, hidden information or fixed franchise personalities.
- Do not introduce paid services, credentials, database migrations, production activation or deployment without explicit authorization. Never commit secrets.
- Preserve desktop/mobile parity, accessibility, theme consistency, public API compatibility and existing generated Next.js agent rules.
- Prefer cohesive feature modules, explicit state ownership, narrow ports, pure calculations and one authoritative state. Do not move code merely to satisfy a line count; avoid speculative abstractions. Review runtime cycles and forbidden dependency directions. Use literal imports or explicit registries; computed module loading is rejected in production modules. Keep source-linked contract symbols and central configuration keys synchronized. Refactor by responsibility and test boundaries. Every tracked source file must be at most 1,000 physical lines (including blanks and comments); split cohesive modules instead of minifying or hiding code. Keep generic modules independent of app-specific infrastructure.

## Workflow
Read nearest README/AGENTS.md and existing tests. Inspect current main and PR head, reproduce issues, make focused changes, update owning docs and tests. Prefer existing dependencies. Record actual measurements and limitations; never invent a passed check.

From repository root (Node 22, npm 10):
```sh
npm ci
npm run verify:docs
npm run verify:architecture
npm run verify:routes
npm run verify:data
npm run typecheck
npm test
npm run test:load
npm run build
```
Both GitHub Actions workflows must pass on the exact release commit. Real device/network or provider checks are additional gates when relevant. Do not merge or deploy unless authorized.

## Documentation contract
Every tracked meaningful directory needs a README; individual portrait directories are intentionally grouped. Scoped AGENTS.md adds only local rules. Update docs when interfaces, dependencies, commands, env or invariants change. Maintain the managed documentation inventory and source-length, dependency-cycle and import boundaries using the verifiers; historical reports retain their original meaning.
<!-- boundary-docs:end -->
