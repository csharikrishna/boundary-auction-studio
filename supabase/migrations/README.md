# migrations

<!-- boundary-docs:begin -->
## Module ownership

Ordered SQL migration history for Supabase PostgreSQL. See [database schema & persistence](../../docs/DATABASE.md) for full column, constraint, RLS, RPC, trigger, and index specifications.

Do not rewrite deployed migrations. Both `005` files (`005_storage_optimization.sql` and `005_trade_commit.sql`) are intentional historical branches; `006_snapshot_integrity_reconciliation.sql` reconciles both orderings forward. Always add forward migrations and preserve `SECURITY INVOKER`, `set search_path = public, pg_temp`, RLS, and `service_role`-only ACLs.

See [repository architecture](../../docs/ARCHITECTURE.md) and [agent instructions](../../AGENTS.md).

## Migration order & summary

Apply in numeric order against a fresh Postgres/Supabase database:

1. `001_auction_studio.sql` — Core tables (`auction_rooms`, `auction_purchases`, `player_image_overrides`), `idx_auction_rooms_updated_at`, `idx_auction_purchases_room_team`, and `service_role` grants.
2. `002_production_integrity.sql` — Enables RLS and revokes `public, anon, authenticated` on initial tables; adds `save_auction_snapshot(text, text, jsonb)`, `player_image_overrides.assets_json`, and `auction_player_overrides`.
3. `003_scaling_security_events.sql` — Adds `auction_room_events` (with `trg_auction_room_events_immutable` and `trg_auction_rooms_cascade_events`) and `revoked_participant_sessions` with RLS.
4. `004_auction_archive.sql` — Adds archive lifecycle columns (`completed_at`, `expires_at`, `finalized_version`), `auction_room_codes`, `reserve_auction_room_code`, `guard_auction_archive`, `guard_expired_event`, 4-arg `save_auction_snapshot`, `cleanup_auction_archives`, `is_auction_room_expired`, `event_key` deduplication, and performance/partial indexes.
5. `005_storage_optimization.sql` — Prunes intermediate `auction_room_events` on completion and adds `compact_auction_storage`.
6. `005_trade_commit.sql` — Adds strict version/equality fencing to `save_auction_snapshot` and introduces `commit_trade_snapshot`.
7. `006_snapshot_integrity_reconciliation.sql` — Forward-reconciles both `005` migrations: enforces strict version fence on both 3-arg and 4-arg `save_auction_snapshot`, preserves `commit_trade_snapshot`, and converts `compact_auction_storage` into a non-destructive dry-run inspection.
8. `007_compact_bid_checkpoints.sql` — Adds `save_auction_snapshot_checked` (`'stored'`/`'superseded'`/`'conflict'`) and `save_auction_bid_checkpoint` for narrow active-bid updates.
9. `008_rls_policies_and_security_hardening.sql` — Revokes `public.rls_auto_enable()` from client roles and adds explicit `deny_client_access` RLS policies across all 7 tables.
10. `009_open_rooms_and_tombstones.sql` — Adds `disband_auction_room(text)` to tombstone disbanded open rooms in `auction_room_codes` and delete `auction_rooms` rows.
11. `010_snapshot_tombstone_lock.sql` — Updates `guard_auction_archive()` to take a `FOR SHARE` row lock on `auction_room_codes` to serialize snapshot writes against disband/expiry tombstones.
12. `011_atomic_room_revocation.sql` — Adds `commit_room_revocation(...)` for atomic seat-removal snapshot commit + `revoked_participant_sessions` insert.

## Retention, cleanup & backup/restore

- **Retention**: Completed room archives expire in `7..30` days (default `14`, controlled by `AUCTION_ARCHIVE_RETENTION_DAYS`).
- **Cleanup**: Run `select public.cleanup_auction_archives();` (via scheduled job or server invocation) to purge up to 100 expired archives per batch and tombstone their room codes.
- **Backup/Restore**: Apply `001`–`011` in order before restoring data, or restore full schema+data snapshots and verify `008` RLS policies and `010` trigger locks remain intact.

## Direct module inventory

<!-- module-inventory:begin -->
- 001_auction_studio.sql
- 002_production_integrity.sql
- 003_scaling_security_events.sql
- 004_auction_archive.sql
- 005_storage_optimization.sql
- 005_trade_commit.sql
- 006_snapshot_integrity_reconciliation.sql
- 007_compact_bid_checkpoints.sql
- 008_rls_policies_and_security_hardening.sql
- 009_open_rooms_and_tombstones.sql
- 010_snapshot_tombstone_lock.sql
- 011_atomic_room_revocation.sql
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
