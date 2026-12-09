# hooks

<!-- boundary-docs:begin -->
## Module ownership

Shared client state and transport hooks.

useAuctionRoom composes room state and commands; usePlayerPool owns filters, shortlist, bounded credential-scoped cache and stale response fencing; useAuctionSocket merges versioned events and reconnects; useMediaQuery handles responsive display. Preserve resync and stale-response fencing. Room state is advanced through one synchronous boundary. Pool filters, pagination and cache lifecycle belong to usePlayerPool; cached/in-flight responses must not cross credential scopes. Keep gameplay commands and rendering consumers on the existing controller facade.

See [repository architecture](../../../docs/ARCHITECTURE.md) and [agent instructions](../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- useAuctionRoom.ts
- useAuctionSocket.ts
- useMediaQuery.ts
- usePlayerPool.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
