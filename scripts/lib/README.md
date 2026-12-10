# lib

<!-- boundary-docs:begin -->
## Module ownership

Reusable offline script utilities.

architecture-check.mjs defines source classification and physical-line checks; dependency-graph.mjs extracts runtime imports, resolves tracked local modules and detects strongly connected components; image-ranking.mjs handles image candidates; player-evidence.mjs handles evidence preparation. source-contracts.mjs verifies documented public symbols and central environment reads. Keep deterministic logic independently testable.

See [repository architecture](../../docs/ARCHITECTURE.md) and [agent instructions](../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- architecture-check.mjs
- dependency-graph.mjs
- image-ranking.mjs
- player-evidence.mjs
- production-preflight.mjs
- production-smoke.mjs
- source-contracts.mjs
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
