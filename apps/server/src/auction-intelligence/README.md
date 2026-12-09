# auction-intelligence

<!-- boundary-docs:begin -->
## Module ownership

Portable adaptive bidding algorithms.

decision.ts is the public facade; types.ts defines observations; strategy.ts and prng.ts generate reproducible policies; marketModel.ts estimates public market beliefs; portfolio.ts plans reserves; valuation.ts determines willingness; tactics.ts chooses actions; simulation.ts and storageWarsAdapter.ts support offline experimentation. No imports from IPL, HTTP, Redis or UI. Never manufacture player ability from prices or lastLoScore.

See [repository architecture](../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- decision.ts
- marketModel.ts
- portfolio.ts
- prng.ts
- simulation.ts
- storageWarsAdapter.ts
- strategy.ts
- tactics.ts
- types.ts
- valuation.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
