# Boundary API server

Run from the monorepo root with `npm run dev:server`, or directly from this folder with `npm run dev`.

The service loads `../../data/auction-snapshot.json`, constructs a fresh `STARTER` room, exposes the REST contract in `docs/API.md`, and broadcasts state over Socket.IO.

The `POST /api/admin/import-xlsx` route parses `.xlsx` uploads in memory and validates the `All Purchases` and `Team Summary` sheets. It intentionally previews only; seed activation is a separate controlled operation and is not implemented in this starter.

<!-- boundary-docs:begin -->
## Module ownership

Node 22 / Express and Socket.IO service.

Start and test via root workspace scripts. Never bypass the authoritative engine or coordinated mutation path.

See [repository architecture](../../docs/ARCHITECTURE.md) and [agent instructions](../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- package.json
- src/
- tests/
- tsconfig.json
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
