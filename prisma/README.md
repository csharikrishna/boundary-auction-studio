# Persistence schema

`schema.prisma` is the relational target for the next implementation phase. The currently runnable starter uses an in-memory `AuctionEngine`; it does not yet instantiate Prisma or persist active rooms. Run `docker compose up -d` to start local PostgreSQL and Redis, then generate/migrate once the persistence adapter is implemented:

```bash
npx prisma generate --schema prisma/schema.prisma
npx prisma migrate dev --schema prisma/schema.prisma --name init
```

Do not assume restarting the current API restores an in-progress auction. That capability belongs to the persistence/recovery phase.
