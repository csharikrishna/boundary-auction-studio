# tests

<!-- boundary-docs:begin -->
## Module ownership

Script and database regression fixtures.

Node tests cover architecture checks, edge, image, layout and evidence utilities; archive-retention.sql is a database fixture. Release integration owns migration execution.

See [repository architecture](../../docs/ARCHITECTURE.md) and [agent instructions](../../AGENTS.md).


The optional Python research checks run with the pinned offline requirements; the Node release-compiler tests are included in the normal script test suite.

## Direct module inventory

<!-- module-inventory:begin -->
- architecture.test.mjs
- archive-retention.sql
- compile-evidence-release.test.mjs
- contextual-player-impact.test.mjs
- dependency-graph.test.mjs
- edge-worker.test.mjs
- image-ranking.test.mjs
- orbital-layout.test.mjs
- player-evidence.test.mjs
- player-intelligence-research.test.py
- production-preflight.test.mjs
- production-smoke.test.mjs
- service-worker.test.mjs
- source-contracts.test.mjs
- verify-routes.test.mjs
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
