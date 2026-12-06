# Technology choices

| Layer | Selection | Notes |
|---|---|---|
| Frontend | Next.js 16.5.0, React 19 | App Router, custom CSS token themes |
| UI icons | lucide-react 0.576.0 | Consistent outline icon system |
| Realtime client | socket.io-client 4.8.4 | Room updates and connection status |
| Backend | Node.js 22+, Express 5 | REST API and server-side validation |
| Realtime server | Socket.IO 4.8.4 | Authoritative room state broadcasts |
| Workbook parser | ExcelJS 4.4 | Reads `.xlsx` sheets for import preview and reconciliation |
| Validation | Zod 4 | Request validation |
| Persistence | Supabase (PostgreSQL) | `supabase/migrations/001_auction_studio.sql` + PostgREST sync |
| Hot cache | Redis (`ioredis`) | Room snapshot & manifest TTL cache with in-memory fallback |

Version check date: 5 December 2026. Confirm package release notes before production upgrades.
