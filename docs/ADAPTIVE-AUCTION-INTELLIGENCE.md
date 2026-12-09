# Adaptive auction intelligence — evidence-first rollout

## Status

The first implementation deliberately does **not** assign a player quality score. Existing lastLoScore, capped status, marquee labels and unverified historical auction prices are not used as proxies for cricket ability. The existing public leaderboard is unchanged; it is not the decision engine's fitness/reward function.

The reusable decision module lives in apps/server/src/auction-intelligence (inside the current server build root to avoid workspace and deployment changes). The IPL adapter is in apps/server/src/auction/ai. The generic module knows assets, categories, budgets, capacity, a scarce-slot quota, public future supply and observed prices. It does not import IPL types or mutate game state. The domain adapter converts public auction observations into this contract. A simple storage-unit fixture demonstrates reuse; arbitrary weighted capacity, hidden-content estimation, counterfactual portfolio optimization and MAP-Elites training remain future work.

## Implemented policy

- Independent private random seed per room; correlated per-participant patience/discipline/selectivity generated deterministically. Seed persists in internal snapshots and staging maps, not public RoomState. Legacy snapshots obtain a new seed once on migration; subsequent saved snapshots retain it.
- Adapt per-franchise bidding budgets to actual holdings, role deficits, remaining public pool, observed completed-auction prices and remaining purse. No fixed franchise personalities. Base prices are opening prices, not measures of skill.
- Reserve actual minimum prices for distinct future opportunities, respecting the scarce-slot constraint. This is a cheap feasible continuation in the observed pool, not a guarantee that items can be won for these prices.
- Quick and mini targets account for pool size and team count. Role targets are planning heuristics, not cricket performance scores. Bid ceilings and timing are bounded by the next legal increment, purse, squad capacity, overseas limits and deadline. Human-controlled franchises are excluded.
- Existing auction mutation authority, snapshot coordination, Redis leases and persistence are retained; no external AI calls, new runtime dependencies or new storage tables. Tick scheduling skips coordinated mutations until a decision is due.
- The monetary allocation/timing coefficients are initial heuristics, not learned parameters. This is a first baseline, not a claim of a stronger player-selection model or a validated research optimum.

## Performance evidence pipeline (before adding rankings)

1. Obtain the exact player list with stable auction IDs, names, roles, country and auction season/cutoff.
2. Use publicly licensed ball-by-ball data (Cricsheet IPL JSON downloads, https://cricsheet.org/downloads/) and their people registry (https://cricsheet.org/register/). Record version, checksums, source, license, season coverage and cutoff. Cross-check season totals against official IPL records (https://www.iplt20.com/). Check missing/withheld matches explicitly; do not assume every season is complete.
3. Join by registry ID and reviewed aliases, not loose name similarity. Unmatched and ambiguous players remain unknown; no fabricated zeros or rankings. Do not use future seasons for historical auction simulations.
4. Derive batting (runs, legal balls faced per documented convention, dismissals, strike rate, average, boundaries, phase splits), bowling (legal balls, conceded runs excluding byes/leg-byes, credited wickets, economy, strike rate, phase splits), fielding (catch/stumping counts when supported) and matches played. Separate sample size, era/phase context and recent form from career evidence.
5. Estimate role-specific expected contribution against a season/phase baseline, with shrinkage for small samples and out-of-season validation. Prefer interpretable raw evidence and uncertainty ranges; choose composite ranks only after validating their predictive value. All-rounder evaluation must not double-count contributions. Players without IPL history stay unranked by IPL evidence, not automatically weak.
6. Export a versioned data artifact with coverage, provenance, uncertainty and missingness; attach to the same PR only after review. Do not use historical auction price as the ground truth of player skill. Market prediction is a separate task.
7. Once the data is available, benchmark independent portfolio contribution against the current score-free baseline and the original bot (pin base commit 22f4de2). Calibrate on separate training seasons/seeds; held-out simulations and blind human gameplay determine whether lookahead, opponent modeling and quality-diverse policies merit runtime integration.

## Release gates

- All existing CI and new deterministic/constraint tests pass.
- No human seat bids, no illegal actions, no hidden/private information leakage, no AI strategy seed in public room payloads.
- Measure AI decision latency and CPU/Redis load with real pool sizes. Compare strategy diversity, budget feasibility and actual role coverage against baselines; don't claim cricket-quality improvements until independent data supports them.
- The prior research-inspired APB-QD plan is still the roadmap. This is the score-free core and adapter checkpoint; no learned rankings, full MAP-Elites archive, offline self-play results, difficulty settings or production activation claims are supplied yet.
