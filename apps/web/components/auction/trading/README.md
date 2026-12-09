# trading

<!-- boundary-docs:begin -->
## Module ownership

Cash and player-swap presentation.

CashListingCard, CashMarket, ListingComposer, SwapMarketplace, review and history components share useTradeContext. CashPreSubmitDialog and CashAgreementConfirmDialog render the review and second confirmation via focused props and callbacks; cashTradeCommands builds identical socket and REST payloads with revision fencing; cashTradeMetrics computes visible purse and squad impact without replacing server validation. Preserve offer revisions, confirmation and server error handling.

See [repository architecture](../../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../../AGENTS.md).


## Change guide

The listing owns draft state, review dialogs receive focused props, and cashTradeCommands passes the same price/revision/actor payload to socket and REST. Financial previews are advisory; the server validates all commands. Do not bypass acknowledgement recovery, revisions or two-party confirmation. See [command regressions](../../../../server/tests/cashTradeCommands.test.ts) and [module contracts](../../../../../docs/MODULE-CONTRACTS.md).

## Direct module inventory

<!-- module-inventory:begin -->
- CashAgreementConfirmDialog.tsx
- CashListingCard.tsx
- CashMarket.tsx
- CashPreSubmitDialog.tsx
- ListingComposer.tsx
- SwapImpactPreview.tsx
- SwapMarketplace.tsx
- TradeHistoryPanel.tsx
- TradeReviewDialog.tsx
- cashTradeCommands.ts
- cashTradeMetrics.ts
- useTradeContext.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
