# Project Status — Boundary Auction Studio

<!-- boundary-docs:begin -->
This is an implementation overview, not a certification of the live deployment. Historical measurements are in the linked reports; check current CI and environment flags independently.

| Capability | Current repository implementation |
| --- | --- |
| Multiplayer auction | Authoritative server, configurable rules, versioned bid/lot updates, host controls, matchmaking and room lifecycle |
| Trading | Cash listings, negotiated offers and atomic player swaps with optional cash |
| AI rivals | Domain-neutral APB-QD decision policy, private seeds, difficulty levels and score-free portfolio planning |
| Player evidence | Offline preparation pipeline and optional provider contract; verified performance rankings remain pending |
| Voice | Optional P2P and SFU modes; default-off flags; P2P needs no additional media account |
| Web UI | Next.js responsive arena, gallery, pool, team/squad views, analytics and trading |
| Completed auctions | Archive projections, lineups and authorized PDF/XLSX exports |
| Infrastructure | Redis coordination, durable Supabase storage, cache/edge assets, telemetry and bounded resource usage |

## Limits and operational checks
- P2P voice cannot guarantee connectivity through restrictive NAT/firewalls or forcibly terminate established malicious direct media. Verify actual device/network behavior before relying on it.
- AI simulation results measure structural objectives and behavioral diversity, not empirical cricket win probability.
- Free-tier provider quotas, data rights, production environment and deployment state require separate verification.
- Source files are modularized by responsibility and must stay at or below 1,000 physical lines. `npm run verify:architecture` enforces the limit, direct portable-AI imports, runtime dependency cycles and selected direction rules. See [module contracts](docs/MODULE-CONTRACTS.md).

## Verification
Run the commands in [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md), including `npm run verify:docs`, then verify both exact-head CI workflows. See [architecture](docs/ARCHITECTURE.md), [AI](docs/ADAPTIVE-AUCTION-INTELLIGENCE.md), [voice](docs/VOICE-ENGINE.md), [trading](docs/TRADING-SYSTEM.md) and [documentation index](docs/README.md).
<!-- boundary-docs:end -->
