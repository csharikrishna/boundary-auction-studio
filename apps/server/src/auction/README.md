# auction

<!-- boundary-docs:begin -->
## Module ownership

Authoritative auction domain and room lifecycle.

engine.ts orchestrates; enginePublication.ts owns versioned output and bounded webhook dispatch via injected ports; mutationSession.ts owns the exclusive synchronous candidate buffer; roomTicks.ts owns lifecycle scheduling; rules.ts and auctionActions.ts enforce rules; lotLifecycle.ts, participantLifecycle.ts and roomMaintenance.ts own transitions; roomSnapshots.ts owns export, versioned replacement, recovery and compact-queue eligibility; roomStoreBags.ts and stagedMutations.ts handle isolated state and commit/rollback; engineBroadcasts.ts and stateProjection.ts publish safe projections; poolQuery.ts serves pool views; ranking.ts is the legacy public leaderboard, not player evidence; transfers.ts delegates trade commands. Keep I/O at boundaries.

See [repository architecture](../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- actor.ts
- ai/
- auctionActions.ts
- engine.ts
- engineBroadcasts.ts
- enginePublication.ts
- engineTypes.ts
- lotLifecycle.ts
- mutationSession.ts
- participantLifecycle.ts
- poolQuery.ts
- ranking.ts
- roomMaintenance.ts
- roomSnapshots.ts
- roomStoreBags.ts
- roomTicks.ts
- rules.ts
- stagedMutations.ts
- stateProjection.ts
- trading/
- transfers.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
