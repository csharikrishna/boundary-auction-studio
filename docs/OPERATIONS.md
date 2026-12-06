# Local operations

## Start services

1. Install Node.js 22+ and npm 10+.
2. Copy `.env.example` to `.env` in the repository root.
3. Run `npm install`.
4. Run `npm run dev`.
5. Open `http://localhost:3000` and confirm the API at `http://localhost:4000/health`.

PostgreSQL and Redis are not required for the current in-memory demo. To start the optional infrastructure containers, run `docker compose up -d`.

## Build and checks

```bash
npm run typecheck
npm run build
```

## Reset the demo room

The `STARTER` room is intentionally in memory. Stop and restart the API process to reset it. Historical seed data is read-only from `data/auction-snapshot.json`.

## Workbook validation endpoint

```bash
curl -X POST http://localhost:4000/api/admin/import-xlsx \
  -F "file=@data/playauctiongame_R6Y88C_full_auction_results.xlsx"
```

In production, add `-H "x-admin-key: $IMPORT_ADMIN_KEY"` (but do not type secrets directly into shared shell history). The endpoint parses and validates the workbook; it does not overwrite the canonical seed. For the supplied workbook, it reports the known 230-vs-231 row discrepancy.

## Troubleshooting

- `ECONNREFUSED localhost:4000`: start the server workspace and check `PORT`.
- Socket status stays disconnected: check `NEXT_PUBLIC_SOCKET_URL`, `FRONTEND_ORIGIN` and browser console CORS errors.
- Excel import reports mismatch: see `docs/DATA_DICTIONARY.md`; use the canonical `purchase-history.json` created from the WebSocket runtime state.
- Build errors after package updates: remove workspace `node_modules` and reinstall; keep the Node engine at 22+.
