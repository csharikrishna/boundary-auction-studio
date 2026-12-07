# Final stabilization release

This branch includes PR #3 and excludes PR #2. No experimental intelligence dependencies. Merge this cumulative branch after review, or merge PR #3 first using a merge commit (avoid duplicating changes via squash); keep PR #2 draft.

## Deployment
1. Back up Supabase and apply migration 004 after 001–003. Migration is additive, except deliberately freezing complete snapshots and adding non-reusable room codes; existing complete dates backfill from last updated timestamp. No production migration has been run here.
2. Deploy backend then frontend; verify room creation timing, private access and exports. `AUCTION_ARCHIVE_RETENTION_DAYS` defaults to 14 and is clamped to 7–30. `ENABLE_ARCHIVE_CLEANUP=true` only after validating retention on staging; expired archives are hidden even while cleanup is off.
3. Completed records are read-only and exported from DB when configured. Room codes are reserved forever (small tombstones, no player data). Public archives can be viewed by link, downloads require a room participant or a valid room access credential. Device history lists remembered completed rooms, not a global directory.
4. No new dependencies for document generation. XLSX preserves Unicode and writes escaped literal strings; PDF uses built-in fonts with ASCII fallback for non-Latin characters. Compiled backend generates exports in bounded workers. Prior trade history is bounded by the existing transfer list; older evicted listings cannot be reconstructed from that list.
5. Current live storage still uses asynchronous checkpoint/event persistence for ordinary bids; Redis configuration and actual multi-instance failure handling must be tested before horizontal scale. Complete finalization attempts a DB write before acknowledgement. Cleanup is off by default. No guarantee of crash-proof ordinary bid persistence or zero failures.

## Release gates
CI tests plus isolated PostgreSQL migration/retention and independent PDF/XLSX parsing; confirm final SHA. Browser visual QA at 360–1920px and production latency, Redis failover, actual deployment, and DB backups remain operator gates. Do not merge PR #2. No live traffic or migrations from this branch have been executed.

Redis lock and commit checks now fail closed on configured Redis failure; room-cache writes compare versions. Change the Redis eviction policy to `noeviction` if supported by the selected Render plan. This reduces lock eviction risk but does not make multiple instances safe under all network partitions. Do not enable horizontal scaling before distributed failure and global presence tests. The integration workflow includes browser smoke and screenshots; actual results must be reviewed.

The browser suite checks the standard ten-franchise light-theme room at seven widths and downloads both reports. Real Redis integration covers lock ownership, stale version rejection and simultaneous bids through two coordinators, not full cross-instance Socket.IO presence or failover. Same-page room creation retries reuse the short-lived request key. Archive read and export rate limits are independent.
