# Security and trust boundaries

- The server calculates every bid amount and validates purse/squad constraints.
- Never trust `teamCode`, `amount`, `price`, `deadlineAt`, `isHost` or `status` received from a browser. The current API accepts a team code but calculates the bid amount itself.
- The demo server has no authentication/authorization. It is designed for local development only.
- In production, authenticate room members, verify team ownership server-side, restrict host-only actions, rate-limit bid commands, and use idempotency keys.
- Use a private CORS allowlist; set `FRONTEND_ORIGIN` to exact origins.
- Set `IMPORT_ADMIN_KEY` to a strong secret; do not expose it through `NEXT_PUBLIC_*` variables.
- Do not upload raw HAR files to a public repository. HAR captures can contain room identifiers, cookies, auth/session tokens, telemetry identifiers and participant details. This package excludes the HAR and only bundles normalized player/auction seed data and the reference workbook.
- Review third-party licensing and data rights before publishing the player list or marketing the game. Do not use PlayAuctionGame's branding, copyrighted assets or copied source code.
