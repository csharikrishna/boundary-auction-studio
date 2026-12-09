# trading

<!-- boundary-docs:begin -->
## Module ownership

Cash listings, offers and player swaps.

cashMarket.ts and playerSwaps.ts own transitions; money.ts owns monetary arithmetic; policy.ts and schemas.ts enforce trade constraints. Preserve atomicity, ownership, confirmation and idempotency.

See [repository architecture](../../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- cashMarket.ts
- money.ts
- playerSwaps.ts
- policy.ts
- schemas.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
