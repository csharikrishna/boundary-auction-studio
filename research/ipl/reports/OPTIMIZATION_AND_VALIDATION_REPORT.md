# IPL Player Intelligence V1 — Validation & Optimization Report

## 1. Dataset & Model Verification Summary

- **Coverage**: `1,243` matches, `295,732` raw deliveries, `809` unique `player_id`s, `3,385` player-season records spanning **2008–2026** (all 19 seasons present, `0` duplicate `(player_id, year)` rows, `0` zero-match rows).
- **Identity Check**: `0` duplicate `player_id`s in `player_master.csv`; 1 legitimate homonym pair (`Harmeet Singh`: `2a72fd4f` [27 matches] and `0bf15e52` [1 match]).
- **Honest Source Reconciliation**:
  - `42` career run mismatches and `279` career wicket mismatches vs `yashaskshetty/cricket-analytics`. Root cause: `build.py` excludes Super Overs (`innings <= 2`) and uses `bowler_scorecard` bowler-credited wickets, whereas the secondary source aggregates raw delivery wicket events (including run-outs and Super Overs).
  - `8` unresolved fielding events (multi-fielder or unmapped fielder strings) preserved transparently rather than fabricated.
- **Model Evaluation (`evaluation.json`)**:
  - Walk-forward split: Train `2009–2023` (`1,756` rows), Validation `2024–2025` (`286` rows), Untouched Test `2026` (`149` rows).
  - Selected model: `ridge` (MAE `6.563` val / `7.816` test, beating `recent_rate_baseline` MAE `7.553` val / `9.561` test; `beats_baseline_mae: true`).

## 2. Known V1 Limitations & V1.1 Experimental Calibration

Raw V1 (`player_ratings.json`) exhibited two major distortions:
1. **Severe Bowler Bias**: `50 / 50` of the Top 50 had `bowl_impact > bat_impact` because `20 * wickets + economy_saved` yields ~4x higher per-match variance than `0.35 * runs + strike_rate_above_par - 5 * outs` (leaving Virat Kohli `#296` and AB de Villiers `#190`).
2. **Small-Sample Inflation**: `10 / 100` of the V1 Top 100 had `< 20` matches (e.g., Sohail Tanvir `#4` with 11 matches in 2008).

`research/ipl/scripts/calibrate_experimental.py` produces `research/ipl/ratings/experimental_player_ratings_v1.json` (preserving original V1 files untouched):
- Role-normalized batting and bowling z-scores computed over qualified pools (`>= 250` balls) with Bayesian shrinkage (`k = 25` career, `k = 20` recent 2024–2026).
- Empirical role inference (`WK`, `AR`, `BAT`, `BOWL`) from balls faced/bowled per match and stumpings, correcting `openIPL`'s `role_2026` over-labeling.
- Result: `0` players with `< 20` matches in Top 100 historical; balanced Top 25 across batters, bowlers, all-rounders, and wicketkeepers.

## 3. Auction Catalogue Mapping (`data/auction-snapshot.json`)

- **Total Auction Players**: `466`
- **Mapped**: `272 / 466` (**58.37%**): `87` exact, `168` unambiguous Cricsheet initial+surname (restricted strictly to `<= 3`-char initial tokens to prevent false positives), `17` curated overrides.
- **Unmatched**: `194` (primarily uncapped domestic/overseas rookies with zero historical IPL appearances).

## 4. Codebase Optimization Audit

| Finding | Root Cause | Affected Files | Expected Improvement | Status |
| --- | --- | --- | --- | --- |
| Repeated O(N) pool filtering & 466 object allocations per `/pool` request | `queryRoomPool` built `enriched = queue.map(...)` and ran 9 separate `.filter()` passes before slicing 24 items | `apps/server/src/auction/poolQuery.ts` | Single linear pass; ~95% fewer object allocations per query | **Implemented** |
| Unnecessary `poolVersion` cache busting on chat/pause/join events | `AuctionEngine.publish` unconditionally incremented `poolVersion` and cleared `poolResponseCache` on every publish | `apps/server/src/auction/engine.ts`, `apps/web/hooks/useAuctionRoom.ts` | Preserves server `poolResponseCache` and client `poolCacheRef` across chat/pause/claim traffic | **Implemented** |
| Greedy Playing XI quota loop | `selectBestPlayingXI` greedily fills `1 WK, 3 BAT, 2 AR, 3 BOWL` without optimizing under the 4-overseas constraint | `apps/server/src/auction/ranking.ts` (prod), `apps/server/src/research/playerIntelligence.ts` (exp) | Exact branch-and-bound XI optimizer implemented in experimental module; prod untouched | **Implemented (Experimental)** |
| Full-room clone on every snapshot persist | `exportRoomSnapshot` + `structuredClone` runs on high-frequency state publishes | `apps/server/src/auction/engine.ts` | Documented for future phase: incremental delta snapshots / dirty-only serialization | Documented |
| Room socket broadcast fanout (`getState` per viewer) | `getState` recomputes projected state on broadcast ticks | `apps/server/src/ws/socketGateway.ts` | Documented for future phase: shared public projection + per-viewer `myTeam` patch | Documented |
