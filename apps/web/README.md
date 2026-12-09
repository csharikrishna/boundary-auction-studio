# Boundary web app

Run from the monorepo root with `npm run dev:web`, or directly from this folder with `npm run dev`.

The application uses the Next.js App Router. `RoomLobby`, `AuctionRoom`, and `ArchivedRoomView` connect to the API and Socket.IO server. The theme is user-toggleable and stored in local browser storage.

<!-- boundary-docs:begin -->
## Module ownership

Next.js App Router frontend.

Read AGENTS.md and installed Next.js documentation before editing. Maintain mobile and desktop parity, accessibility and server authority.

See [repository architecture](../../docs/ARCHITECTURE.md) and [agent instructions](../../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- .env.example
- app/
- components/
- hooks/
- lib/
- next-env.d.ts
- next.config.ts
- package.json
- proxy.ts
- public/
- tsconfig.json
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
