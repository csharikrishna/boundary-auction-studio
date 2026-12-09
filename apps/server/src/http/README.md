# http

<!-- boundary-docs:begin -->
## Module ownership

Express transport and request validation.

roomRoutes.ts registers room/catalog endpoints; roomSchemas.ts owns creation validation; healthRoutes.ts owns liveness/readiness/metrics; tradeRoutes.ts, imageRoutes.ts, playerAdminRoutes.ts and archiveRoutes.ts own feature routes; utils.ts supplies shared guards. Preserve route order, response shapes, auth and cache semantics.

See [repository architecture](../../../../docs/ARCHITECTURE.md) and [agent instructions](../../../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- archiveRoutes.ts
- healthRoutes.ts
- imageRoutes.ts
- playerAdminRoutes.ts
- roomRoutes.ts
- roomSchemas.ts
- tradeRoutes.ts
- utils.ts
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
