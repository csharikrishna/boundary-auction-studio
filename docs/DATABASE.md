<!-- boundary-docs:begin -->
# Database schema & persistence architecture

Authoritative PostgreSQL (Supabase) schema, row-level security, RPCs, triggers, indexes, retention, and operational procedures for Boundary Auction Studio. All migrations live in [supabase/migrations](../supabase/migrations/README.md).

## Persistence overview

Supabase serves as Tier 5 (durable PostgreSQL storage) behind [supabaseStore.ts](../apps/server/src/infra/supabaseStore.ts). The server authenticates exclusively with `SUPABASE_SERVICE_ROLE_KEY` over HTTPS PostgREST (`/rest/v1`). Browser clients (`anon` and `authenticated` roles) have zero direct table or RPC access.

When `SUPABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY` is unset, `createSupabaseStore` returns a disabled no-op store (`enabled: false`) for local/test operation. Test rooms (`settings.isTestRoom === true` or `roomId === "TEST"`) never write durable snapshots, trades, revocations, or disband tombstones to Supabase.

## Tables, columns & constraints

All 7 tables reside in the `public` schema with RLS enabled and client roles revoked.

### `public.auction_rooms`
Durable room snapshots and archive lifecycle metadata.

| Column | Type | Nullable | Default | Notes / Constraints |
| --- | --- | --- | --- | --- |
| `room_id` | `text` | NO | — | **PK**. Normalized uppercase room code (`^[A-Z0-9-]{4,16}$`). |
| `status` | `text` | NO | `'waiting'` | Room lifecycle status (`waiting`, `ready`, `active`, `complete`). |
| `snapshot_json` | `jsonb` | NO | — | Full `PersistedRoomSnapshot` payload (`state`, `purchases`, `totalBids`, etc.). |
| `created_at` | `timestamptz` | NO | `now()` | Initial creation timestamp. |
| `updated_at` | `timestamptz` | NO | `now()` | Last snapshot or checkpoint update timestamp. |
| `completed_at` | `timestamptz` | YES | `null` | Set when `status = 'complete'` (via `004` + `trg_guard_auction_archive`). |
| `expires_at` | `timestamptz` | YES | `null` | Archive expiration (`completed_at + retention_days`, default 14 days, clamped 7–30). |
| `finalized_version` | `bigint` | YES | `null` | Snapshot `state.version` captured on completion by `trg_guard_auction_archive`. |

### `public.auction_purchases`
Normalized per-player sale ledger extracted from `snapshot_json->'purchases'`.

| Column | Type | Nullable | Default | Notes / Constraints |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | NO | `generated always as identity` | **PK**. |
| `room_id` | `text` | NO | — | **FK** -> `public.auction_rooms(room_id) on delete cascade`. |
| `player_id` | `text` | NO | — | Canonical player ID. **Unique** with `room_id`: `unique (room_id, player_id)`. |
| `player_name` | `text` | NO | — | Player display name. |
| `team_code` | `text` | NO | — | Purchasing franchise code. |
| `price_lakh` | `integer` | NO | — | Sale price in integer lakhs. |
| `bid_count` | `integer` | NO | `1` | Total bids on the lot. |
| `payload_json` | `jsonb` | NO | — | Full purchase record JSON. |
| `sold_at` | `timestamptz` | NO | `now()` | Sale timestamp. |

### `public.auction_room_events`
Append-only audit and crash-recovery event log.

| Column | Type | Nullable | Default | Notes / Constraints |
| --- | --- | --- | --- | --- |
| `id` | `bigint` | NO | `generated always as identity` | **PK**. |
| `room_id` | `text` | NO | — | Room identifier (cleaned up on room delete via `trg_auction_rooms_cascade_events`). |
| `version` | `bigint` | NO | — | Authoritative `state.version` at event emission. |
| `event_type` | `text` | NO | — | Domain event type (e.g. `AUCTION_COMPLETED`, `LOT_SOLD`, `TRADE_COMMITTED`). |
| `actor_seat` | `text` | YES | `null` | Seat ID that triggered the event, if applicable. |
| `payload_json` | `jsonb` | NO | `'{}'::jsonb` | Event payload. |
| `snapshot_json` | `jsonb` | YES | `null` | Optional checkpoint snapshot for cold recovery. |
| `created_at` | `timestamptz` | NO | `now()` | Event creation timestamp. |
| `event_key` | `text` | YES | `null` | **Unique** (`004`). SHA-256 deduplication key for idempotent `on_conflict=event_key` inserts. |

### `public.revoked_participant_sessions`
Durable ledger of revoked participant credentials (`tok_<24-hex>`).

| Column | Type | Nullable | Default | Notes / Constraints |
| --- | --- | --- | --- | --- |
| `token_id` | `text` | NO | — | **PK**. `tok_` + first 24 hex chars of SHA-256 of raw `p1`/`p2` token. |
| `room_id` | `text` | NO | — | Room identifier (cleaned up on room delete via `trg_auction_rooms_cascade_events`). |
| `seat_id` | `text` | YES | `null` | Revoked seat identifier. |
| `reason` | `text` | NO | `'revoked'` | Revocation reason. |
| `expires_at` | `timestamptz` | NO | — | Credential expiration; preloaded into Redis while `expires_at > now()`. |
| `revoked_at` | `timestamptz` | NO | `now()` | Revocation timestamp. |

### `public.auction_room_codes`
Durable room-code reservation and disband/expiry tombstone registry.

| Column | Type | Nullable | Default | Notes / Constraints |
| --- | --- | --- | --- | --- |
| `room_id` | `text` | NO | — | **PK**. Reserved or expired room code. |
| `expired_at` | `timestamptz` | YES | `null` | Non-null marks a permanent tombstone (disbanded or expired archive); blocks resurrection. |

### `public.player_image_overrides`
Durable operator overrides for player portrait metadata and small optimized WebP assets.

| Column | Type | Nullable | Default | Notes / Constraints |
| --- | --- | --- | --- | --- |
| `player_id` | `text` | NO | — | **PK**. |
| `player_name` | `text` | NO | — | Player display name. |
| `record_json` | `jsonb` | NO | — | Manifest record metadata. |
| `updated_at` | `timestamptz` | NO | `now()` | Last update timestamp. |
| `assets_json` | `jsonb` | NO | `'{}'::jsonb` | Added in `002`. Optimized WebP asset map. |

### `public.auction_player_overrides`
Durable custom/imported player catalog overrides (`002`).

| Column | Type | Nullable | Default | Notes / Constraints |
| --- | --- | --- | --- | --- |
| `player_id` | `text` | NO | — | **PK**. |
| `player_json` | `jsonb` | NO | — | Full canonical `Player` JSON object. |

## Row-level security (RLS) & privileges

- **Schema & table grants**: `service_role` has `usage` on `public` and table/sequence privileges (`auction_room_events` grants `select, insert, delete` only; `auction_room_codes` grants `select, insert, update` only). `public`, `anon`, and `authenticated` have all privileges revoked on every table and RPC.
- **RLS enforcement**: All 7 tables have `ENABLE ROW LEVEL SECURITY` (`002`, `003`, `004`).
- **Explicit deny policies (`008`)**: Every table has `CREATE POLICY deny_client_access ON public.<table> FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);`.
- **Event trigger hardening (`008`)**: `public.rls_auto_enable()` is revoked from `public`, `anon`, and `authenticated` when present.

## Stored procedures (RPCs)

All application RPCs run as `SECURITY INVOKER` with `SET search_path = public, pg_temp`, have all privileges revoked from `public, anon, authenticated`, and grant `EXECUTE` exclusively to `service_role`.

| RPC | Parameters | Returns | Behavior & Invariants |
| --- | --- | --- | --- |
| `save_auction_snapshot` (4-arg, `006`) | `p_room_id text, p_status text, p_snapshot jsonb, p_retention_days integer` | `void` | Clamps retention `7..30` days. Upserts `auction_rooms` only if existing `status <> 'complete'` AND (`existing.version < excluded.version` OR `existing.snapshot_json = excluded.snapshot_json`). Upserts `auction_purchases` with `IS DISTINCT FROM` guard. On `p_status = 'complete'`, prunes `auction_room_events` except `AUCTION_COMPLETED`. |
| `save_auction_snapshot` (3-arg, `006`) | `p_room_id text, p_status text, p_snapshot jsonb` | `void` | Rollback-compatible wrapper calling the 4-arg overload with `14` days retention. |
| `save_auction_snapshot_checked` (`007`) | `p_room_id text, p_status text, p_snapshot jsonb, p_retention_days integer` | `text` | Validates `roomId`, `status`, and `version >= 1`, calls `save_auction_snapshot`, and returns `'stored'`, `'superseded'`, or `'conflict'`. |
| `save_auction_bid_checkpoint` (`007`) | `p_room_id text, p_base_version bigint, p_version bigint, p_bid_state jsonb, p_total_bids bigint` | `boolean` | Compact bid-only update when `ENABLE_COMPACT_BID_CHECKPOINTS=true`. Locks `auction_rooms` `FOR UPDATE`, verifies `status = 'active'`, exact `p_base_version`, unchanged lot player/status, monotonic `p_total_bids`, and strict `p_bid_state` key allowlist (`version`, `currentAuction`, `events`, `auctionBidCounts`). |
| `commit_trade_snapshot` (`006`) | `p_room_id text, p_expected_version bigint, p_snapshot jsonb` | `boolean` | Validates `roomId`, `status in ('active','ready')`, `version = p_expected_version + 1`. Locks `auction_room_codes` (`expired_at is null`) and `auction_rooms` `FOR UPDATE`. Rejects `complete` or newer versions; returns `true` on idempotent exact match; otherwise delegates to `save_auction_snapshot`. |
| `commit_room_revocation` (`011`) | `p_room_id text, p_expected_version bigint, p_snapshot jsonb, p_token_id text, p_seat_id text, p_reason text, p_expires_at timestamptz` | `boolean` | Atomically updates room snapshot (fenced by `p_expected_version` and `auction_room_codes FOR UPDATE`) and upserts `revoked_participant_sessions` (`tok_[a-f0-9]{24}`), raising an exception if `token_id` belongs to another room. |
| `disband_auction_room` (`009`) | `p_room_id text` | `void` | Validates `^[A-Z0-9-]{4,16}$`, upserts `auction_room_codes` with `expired_at = coalesce(existing, now())`, and deletes the active row from `auction_rooms` (cascading events and revocations). |
| `reserve_auction_room_code` (`004`) | `p_room_id text` | `boolean` | Validates `^[A-Z0-9-]{4,16}$`, inserts into `auction_room_codes` `ON CONFLICT DO NOTHING`, and returns `found` (`true` if newly reserved). |
| `compact_auction_storage` (`006`) | `p_stale_hours integer default 12` | `jsonb` | Reconciled in `006` to a non-destructive dry-run inspection returning `{dryRun: true, candidateStaleRooms, prunedCompletedEvents: 0, deletedStaleRooms: 0}` so unfinished rooms are never dropped by timestamp alone. |
| `cleanup_auction_archives` (`004`) | *(none)* | `jsonb` | Locks up to 100 expired completed rooms (`status = 'complete' and expires_at <= now()`) `FOR UPDATE SKIP LOCKED`, sets `auction_room_codes.expired_at = now()`, deletes them from `auction_rooms`, and returns JSON array of purged `room_id`s. |
| `is_auction_room_expired` (`004`) | `p_room_id text` | `boolean` | `STABLE` SQL check: `true` if `auction_room_codes.expired_at is not null` or `auction_rooms` has `status = 'complete' and expires_at <= now()`. |

## Triggers & trigger functions

All trigger functions set `search_path = public, pg_temp`.

| Trigger | Table & Timing | Function | Purpose |
| --- | --- | --- | --- |
| `trg_auction_room_events_immutable` (`003`) | `auction_room_events` `BEFORE UPDATE` | `prevent_room_event_mutation()` | Raises an exception; enforces append-only immutability on the event log. |
| `trg_auction_rooms_cascade_events` (`003`) | `auction_rooms` `AFTER DELETE` | `cascade_delete_room_events()` | Deletes matching rows from `auction_room_events` and `revoked_participant_sessions` for `old.room_id`. |
| `trg_guard_auction_archive` (`010`) | `auction_rooms` `BEFORE INSERT OR UPDATE` | `guard_auction_archive()` | Rejects updates to `old.status = 'complete'`; ensures `auction_room_codes` row exists, takes `FOR SHARE` lock, aborts (`RETURN NULL`) if `expired_at IS NOT NULL`; populates `completed_at`, `expires_at` (+14d default), and `finalized_version` on completion. |
| `trg_guard_expired_event` (`004`) | `auction_room_events` `BEFORE INSERT` | `guard_expired_event()` | Takes `FOR SHARE` lock on `auction_room_codes`; aborts (`RETURN NULL`) if `expired_at IS NOT NULL` so delayed audit writes cannot land after disband/expiry. |

## Indexes

| Index | Table | Definition | Role |
| --- | --- | --- | --- |
| `idx_auction_rooms_updated_at` (`001`) | `auction_rooms` | `(updated_at desc)` | Initial recency index (superseded by `idx_auction_rooms_status_updated`). |
| `idx_auction_rooms_status_updated` (`004`) | `auction_rooms` | `(status, updated_at desc)` | Open room discovery (`listOpenRooms`) and status monitoring. |
| `idx_auction_archive_expiry` (`004`) | `auction_rooms` | `(expires_at) where status = 'complete'` | Partial index for `cleanup_auction_archives()`. |
| `idx_auction_purchases_room_team` (`001`) | `auction_purchases` | `(room_id, team_code, price_lakh desc)` | Reporting/query index (unique constraint `(room_id, player_id)` already indexes room-level upserts). |
| `idx_auction_room_events_room_ver` (`003`) | `auction_room_events` | `(room_id, version asc, id asc)` | Ordered event replay (`loadRoomEvents`). |
| `idx_auction_room_events_checkpoints` (`004`) | `auction_room_events` | `(room_id, version desc, id desc) where snapshot_json is not null` | Partial index for cold-recovery `loadLatestCheckpoint()`. |
| `idx_revoked_sessions_room_expires` (`003`) | `revoked_participant_sessions` | `(room_id, expires_at desc)` | Per-room revocation lookups. |
| `idx_revoked_sessions_expires` (`004`) | `revoked_participant_sessions` | `(expires_at desc)` | Startup/recovery preload of active revocations (`loadActiveRevokedSessions`). |

## Retention, cleanup, backup & restore

- **Archive retention**: Completed rooms set `expires_at = completed_at + make_interval(days => retention_days)`, where `AUCTION_ARCHIVE_RETENTION_DAYS` is clamped to `7..30` days (default `14`).
- **Automated archive cleanup**: `cleanup_auction_archives()` deletes up to 100 expired completed rooms per call using `FOR UPDATE SKIP LOCKED`, permanently tombstoning their `auction_room_codes` rows (`expired_at = now()`) and cascading deletes to `auction_purchases`, `auction_room_events`, and `revoked_participant_sessions`.
- **Event pruning**: When a room transitions to `complete`, `save_auction_snapshot` deletes all intermediate `auction_room_events` rows except `event_type = 'AUCTION_COMPLETED'`.
- **Backup & restore**: Use standard `pg_dump` / Supabase Point-in-Time Recovery (PITR) or logical backups. When restoring to a fresh database, apply `supabase/migrations/001` through `011` in order before restoring data, or restore schema + data together and verify all 7 RLS policies (`008`) and trigger guards (`010`) are active. Never reset `auction_room_codes.expired_at` to `NULL` for previously disbanded or expired rooms.
<!-- boundary-docs:end -->
