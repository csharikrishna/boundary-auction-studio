<!-- boundary-docs:begin -->
# Module contracts and change guide

This is the current modular-monolith design. Keep the two deployables and existing public HTTP/socket interfaces stable. Split by ownership and reason to change, not by an arbitrary number of files. The 1,000-line cap is a guardrail, not a substitute for cohesive design.

## Backend ownership

| Module | Owns | Does not own |
| --- | --- | --- |
| [Auction facade](../apps/server/src/auction/engine.ts) | Authoritative orchestration, room/ledger maps, revisions, public commands | Redis/Supabase transaction guarantees or HTTP authorization |
| [Mutation session](../apps/server/src/auction/mutationSession.ts) | Exclusive synchronous candidate buffer and audit routing | Durable commits, network I/O |
| [Candidate storage](../apps/server/src/auction/roomMutationStore.ts) | Room-scoped candidate access and map restoration | Command execution or publication |
| [Staged mutations](../apps/server/src/auction/stagedMutations.ts) | Synchronous candidate execution, validation and deferred outputs | Distributed locking or transport |
| [Room snapshots](../apps/server/src/auction/roomSnapshots.ts) | Versioned replacement, hydration, replay, compact queue eligibility | Public projection or a second state store |
| [Publication](../apps/server/src/auction/enginePublication.ts) | Versioned delta emission, coalesced publishing, bounded webhook dispatch through ports | Ownership of room maps or direct network implementation |
| [Room ticks](../apps/server/src/auction/roomTicks.ts) | Lifecycle timing decisions | Shared lock acquisition |
| [AI scheduler](../apps/server/src/auction/ai/scheduler.ts) | AI due times and submission of validated bids | Player skill scoring or direct ledger mutations |
| [Portable intelligence](../apps/server/src/auction-intelligence/README.md) | Domain-neutral policy, market/portfolio planning and offline simulation | IPL-specific rules, transport, database or private opponent data |
| [Trading domain](../apps/server/src/auction/trading/README.md) | Negotiation, revision fencing, eligibility and settlement rules | HTTP or socket delivery |
| [Room coordinator](../apps/server/src/infra/roomCoordinator.ts) | Serialization, leases, shared state confirmation and recovery | Redefining bidding and trading rules |

The auction facade owns a single authoritative in-memory state. Extracted helpers receive narrowly scoped state or application ports. Staged command orchestration receives room-scoped candidate capabilities; the map set stays inside the storage adapter, engine and snapshot helpers. This is an internal boundary, not a second state store. Optimized bid candidates intentionally copy only the documented bid write set. MutationSession rejects cross-room commands, incompatible command kinds and global maintenance while a candidate is active. The callback is still an internal synchronous contract; it is not a sandbox for arbitrary code.

## Mutation lifecycle

1. Authenticate and authorize the command at its transport/application boundary.
2. Acquire the existing room coordination lease and refresh a newer shared snapshot where applicable.
3. Prepare a synchronous candidate. The mutation session rejects nested stages; candidate state and side effects remain private.
4. Confirm durable/shared storage according to the command type and existing coordinator contract.
5. Check the expected version, commit the candidate and publish its outputs.
6. On failure, restore temporary changes. For uncertain durable trade outcomes, use the existing recovery barrier rather than repeating the settlement.

Bid and trade candidates must preserve AI timing metadata; rollback must restore pre-candidate activity and scheduling. A bid carries its expected lot and amount; a trade carries its revision and reviewed price. Do not weaken these fences.

Snapshot metadata is private. A compact snapshot may omit a reconstructible default player queue, but must preserve a non-default queue. Legacy full snapshots are checked conservatively against the canonical queue. Cold recovery still applies existing timer and presence rules. Avoid adding new high-frequency snapshot fields unnecessarily.

## Frontend ownership

| Module | Owns |
| --- | --- |
| [Room controller](../apps/web/hooks/useAuctionRoom.ts) | Composition, canonical synchronous room state, gameplay/session coordination |
| [Socket hook](../apps/web/hooks/useAuctionSocket.ts) | Connection, versioned synchronization, acknowledgement and resync |
| [Player pool hook](../apps/web/hooks/usePlayerPool.ts) | Filters, page, watchlist, cache and request lifecycle |
| [Pool cache](../apps/web/lib/scopedPoolCache.ts) | Bounded credential-scoped LRU and stale request generation |
| [REST facade](../apps/web/lib/api.ts) | Existing typed endpoint API |
| [REST transport](../apps/web/lib/apiTransport.ts) | Captured request credentials, header-scoped GET deduplication, retries and ETags |
| [Trade UI](../apps/web/components/auction/trading/README.md) | Drafts, review, displayed impact and action callbacks |
| [Cash commands](../apps/web/components/auction/trading/cashTradeCommands.ts) | Identical revision-fenced payloads for socket and REST |
| [Voice](../apps/web/lib/voice/README.md) | Isolated browser media and signaling lifecycle |

Room snapshots and deltas advance the same controller state; do not create a second authoritative client store. Pool cache data is scoped to room and credentials; do not reuse an in-flight response across identities. The transport captures authorization for the lifetime of a request, evicts stale validators on `401`/`403`/`404`/`410`, applies route-family cooldowns on edge `4xx`/`5xx`/`429` responses with direct-origin fallback, and never silently retries a mutation. Trade review components do not need a complete controller; inject focused props and commands. The server remains authoritative even when a local eligibility preview allows an action.

## Allowed dependencies

- Transport and infrastructure composition may call the auction application facade. Auction helpers must not depend on HTTP, Socket.IO gateways or infrastructure implementations.
- The existing auction facade wires webhook delivery as an explicit composition exception; publication receives the delivery port.
- Production backend and frontend must not import one another's runtime modules. Their public wire types must stay compatible.
- Portable auction intelligence may import its own modules and the existing monotonic clock only.
- Prefer composition, pure calculations and explicit arguments. Avoid barrel reexports that create hidden cycles. Use type-only imports where the dependency is a type.
- Do not introduce new packages, databases, services or speculative abstraction just to imitate a layered architecture.

## Verification and review

Run `npm run verify:architecture` for the physical-line limit, AI import isolation, tracked production runtime dependency graph, cycle detection and selected dependency-direction rules. The graph resolves literal imports using workspace TypeScript settings, including local aliases, checks unresolved relative runtime imports, and rejects computed import/require calls in tracked production modules. It does not analyze external package internals, arbitrary code generation or architectural coupling through erased types. Typecheck and code review remain necessary.

Run `npm run verify:docs` to validate required directory guides, managed relative links, inventories, core commands and environment-example keys. The source-contract table below validates named public declarations and methods; central config checks ensure static environment reads have example keys. Review behavioral and prose accuracy separately. See [contributing](../CONTRIBUTING.md) and [root agent guide](../AGENTS.md).

Relevant independent regressions: [mutation architecture](../apps/server/tests/mutationArchitecture.test.ts), [REST transport](../apps/server/tests/apiTransport.test.ts), [pool cache](../apps/server/tests/scopedPoolCache.test.ts), [cash commands](../apps/server/tests/cashTradeCommands.test.ts), [dependency graph](../scripts/tests/dependency-graph.test.mjs). Existing engine, trade, persistence, browser, voice and load tests remain required.

## Deliberately retained boundaries

The room facade, room controller, some trade forms and transport registration files remain larger cohesive integration surfaces. They are not evidence of a completed full domain extraction. Refactor further when a specific ownership or dependency problem warrants it, with tests that demonstrate preserved behavior. The generic AI has a portability boundary; the entire cricket auction/trade application is not yet a standalone generic package.
## Source-linked contract index

This index names real public declarations, not generated descriptions of behavior. CI checks that each symbol exists in its linked source. Changing a public method requires reviewing its callers, tests and contract documentation.

<!-- source-contracts:begin -->
| Source | Symbol | Responsibility |
| --- | --- | --- |
| [Auction facade](../apps/server/src/auction/engine.ts) | `AuctionEngine.prepareBidMutation` | Optimized bid candidate |
| [Auction facade](../apps/server/src/auction/engine.ts) | `AuctionEngine.commitPreparedGeneral` | Commit confirmed general candidate |
| [Mutation session](../apps/server/src/auction/mutationSession.ts) | `MutationSession.assertIdle` | Exclusive synchronous staging |
| [Candidate store](../apps/server/src/auction/roomMutationStore.ts) | `RoomMutationStore.beginBid` | Room-bound optimized bid candidate |
| [Candidate store](../apps/server/src/auction/roomMutationStore.ts) | `RoomMutationStore.beginTrade` | Room-bound trade candidate |
| [Candidate store](../apps/server/src/auction/roomMutationStore.ts) | `RoomMutationStore.beginGeneral` | Room-bound general candidate |
| [Candidate store](../apps/server/src/auction/roomMutationStore.ts) | `RoomMutationStore.commitBid` | Install bid state |
| [Staged commands](../apps/server/src/auction/stagedMutations.ts) | `runPreparedGeneralMutation` | Execute and roll back isolated candidate |
| [Staged commands](../apps/server/src/auction/stagedMutations.ts) | `emitCommittedBidOutputs` | Publish confirmed bid |
| [Room recovery](../apps/server/src/auction/roomSnapshots.ts) | `RoomSnapshots.hydrate` | Cold recovery |
| [Room recovery](../apps/server/src/auction/roomSnapshots.ts) | `RoomSnapshots.replace` | Versioned replacement |
| [Publication](../apps/server/src/auction/enginePublication.ts) | `EnginePublication.publishBidDelta` | Versioned bid delta |
| [Player pool](../apps/web/hooks/usePlayerPool.ts) | `usePlayerPool` | Pool view lifecycle |
| [Pool cache](../apps/web/lib/scopedPoolCache.ts) | `selectVisiblePoolData` | Scope-checked rendered data |
| [REST transport](../apps/web/lib/apiTransport.ts) | `request` | Credential-scoped request |
| [Trading commands](../apps/web/components/auction/trading/cashTradeCommands.ts) | `submitCashReview` | Revision-fenced review command |
| [Trading commands](../apps/web/components/auction/trading/cashTradeCommands.ts) | `confirmCashAgreement` | Revision-fenced confirmation |
| [Server configuration](../apps/server/src/infra/env.ts) | `loadServerEnv` | Central server settings |
| [Web endpoint configuration](../apps/web/lib/apiUrls.ts) | `resolveApiUrl` | API URL resolution |
<!-- source-contracts:end -->
<!-- boundary-docs:end -->
