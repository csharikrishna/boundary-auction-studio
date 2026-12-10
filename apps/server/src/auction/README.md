# auction

<!-- boundary-docs:begin -->
## Module ownership

Authoritative auction domain and room lifecycle.

engine.ts orchestrates; enginePublication.ts owns versioned output and bounded webhook dispatch via injected ports; mutationSession.ts owns the exclusive synchronous candidate buffer; roomTicks.ts owns lifecycle scheduling; rules.ts and auctionActions.ts enforce rules; lotLifecycle.ts, participantLifecycle.ts and roomMaintenance.ts own transitions; roomSnapshots.ts owns export, versioned replacement, recovery and compact-queue eligibility; roomMutationStore.ts provides room-scoped candidate capabilities; roomStoreBags.ts owns map-level storage operations; stagedMutations.ts coordinates candidate execution and deferred outputs without map access; engineBroadcasts.ts and stateProjection.ts publish safe projections; poolQuery.ts serves pool views; ranking.ts retains legacy scoring and deterministic lineup selection; resultPolicy.ts owns format-aware championship scoring and final outcome; transfers.ts delegates trade commands. Keep I/O at boundaries.

## Invariants and extension

Only the facade owns the room and ledger maps. MutationSession owns one candidate buffer; staged commands must restore scheduling/activity metadata on failure and cannot publish before shared confirmation. RoomSnapshots owns compact-queue eligibility: do not omit a custom queue on recovery. EnginePublication accepts application ports, not raw maps or network adapters. Domain helpers must not import HTTP, socket or infrastructure implementations.

See [module contracts](../../../../docs/MODULE-CONTRACTS.md), [repository architecture](../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../AGENTS.md).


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
- resultPolicy.ts
- roomMaintenance.ts
- roomMutationStore.ts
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
