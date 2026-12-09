# migrations

<!-- boundary-docs:begin -->
## Module ownership

Ordered SQL migration history.

Do not rewrite deployed migrations. Both 005 files are intentional histories; verify both orderings and reconciliation via release integration. Add forward migrations and preserve RLS/security.

See [repository architecture](../../docs/ARCHITECTURE.md) and [agent instructions](../../AGENTS.md).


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
