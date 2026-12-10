# Adaptive Auction Intelligence (APB-QD) — Architecture, Benchmarks & Evidence Protocol

## 1. Score-Free Design & Evidence-Provider Contract

The engine strictly separates **structural domain rules** from **player performance ratings**:

- **Prohibited unverified signals:** `lastLoScore`, historical closing prices (`lastAuctionPriceLakh`), prior bid counts (`lastAuctionBidCount`), base price, marquee labels, and capped status alone are **never** used as measures of cricket ability.
- **Structural public signals used:** Player role (`wk`, `bat`, `ar`, `bowl`), remaining public pool supply, actual franchise squads (including cash/swap transfers), overseas capacity (`scarceSlots`), remaining purse, and completed sales inside the *current* live auction (as financial clearing evidence only).
- **Optional Evidence Hook:** `PerformanceEvidenceProvider` (`apps/server/src/auction-intelligence/types.ts`) allows attaching externally validated evidence records with explicit sample size and uncertainty. Whenever missing or unmatched, evidence remains `"unknown"` (`1.0x` neutral multiplier) and is never fabricated.
- **Public Leaderboard Preservation:** `apps/server/src/auction/ranking.ts` uses confidence-weighted evidence for XI quality and remains decoupled from AI policy training. Rooms pin an evidence version; missing retained artifacts fail closed. Completed rankings remain unchanged.

## 2. Domain-Neutral Modular Architecture

All core decision logic lives in `apps/server/src/auction-intelligence/` with zero cricket, Redis, Supabase, HTTP, Socket.IO, or React imports:

| Module | Responsibility |
|---|---|
| `types.ts` | Domain-neutral contracts (`Opportunity`, `Policy`, `Bidder`, `Observation`, `Decision`, `PerformanceEvidenceProvider`, `PoolSummary`) |
| `prng.ts` | Deterministic keyed FNV-1a / Murmur-style uniform & Box-Muller normal samplers (stateless across restarts) |
| `strategy.ts` | 11-trait correlated seeded policy generator mapped across a 4x4 MAP-Elites repertoire (`arXiv:1504.04909`) |
| `marketModel.ts` | Bayesian-smoothed, Winsorized/outlier-resistant category price multiples & censored-lower-bound opponent pressure model |
| `portfolio.ts` | WeakMap-cached `getPoolSummary`, scarce-slot & role-aware `reserveForFuture`, competition-adjusted `estimateContinuationReserve` |
| `valuation.ts` | Risk-adjusted marginal utility, scarce-slot option value, diversification, endgame completion ramp, anti-shill guard |
| `tactics.ts` | Deterministic reaction timing (`[openedAt, deadline - tailGuard]`) and deterministic estimated work budget (not wall-clock time) fast fallback |
| `decision.ts` | Clean public facade exporting stable engine entrypoints |
| `storageWarsAdapter.ts` | Independent locker-auction adapter & simulator proving domain reusability without cricket types |
| `simulation.ts` | Offline self-play tournament & MAP-Elites (`evolveMapElitesArchive`) evaluator comparing A/B/C/D/E policies |

Domain adapters translate public observations cleanly into `Observation`:
- IPL Adapter: `apps/server/src/auction/ai/ipl-adapter.ts` (caches `Opportunity[]` & `PoolSummary` by `poolVersion` & lot index, derives mode-feasible targets for Quick 75 / Mini 160 / Mega 466 and 10–15 teams).
- Storage Wars Adapter: `apps/server/src/auction-intelligence/storageWarsAdapter.ts`.

## 3. Research Grounding & Mechanism Boundaries

Algorithmic principles adapted carefully to single-item open ascending English auctions under budget & quota constraints:
- **Sequential & simultaneous asset allocation under budget constraints:** Marginal slot pacing, scarcity-adjusted continuation reserves (`reserveForFuture`, `estimateContinuationReserve`), and scarce-slot option values (informed by fantasy auction & dynamic budgeted auction literature).
- **Belief-based continuous auction valuation:** Bayesian posterior updating on log price multiples (`price / minimum`) with Winsorization and trimmed means to prevent runaway price-inflation positive feedback loops, combined with contender-to-supply ratio (`competitionIntensity`). Observed rival bids are strictly treated as censored lower bounds, never true maximum ceilings.
- **Quality Diversity (MAP-Elites, `arXiv:1504.04909`):** A 4x4 behavioral archive spanning Aggression x Patience yields distinct, unpredictable yet budget-coherent manager profiles across rooms (`policyVersion = 2`) seeded privately in snapshots (`aiStrategySeed`, never exposed to clients).
- **Zero-Shill Genuine Intent:** AI never bids above risk-adjusted net surplus over continuation reserve merely to inflate human opponents' purchase prices.

## 4. Difficulty Tiers (No Privileged Information)

Configured per room via `RoomSettings.aiDifficulty` (`"beginner" | "pro" | "elite"`, defaulting to `"pro"`):
- **Beginner:** Short 10-lot lookahead horizon, simple market anchoring, light per-lot variance, relaxed discipline.
- **Pro:** Full public supply summary, Bayesian smoothed market multiples, competition-aware continuation reserves.
- **Elite:** Full cached pool summary, outlier-resistant market clearing beliefs, hungry-contender contention & scarce-slot option pricing, bargain sensitivity, and endgame completion pacing.

All tiers inspect strictly public room state (`RoomState`, public `queue`, `purchases`); no tier accesses hidden seeds, human intentions, or future non-public data.

## 5. Scheduling, Inactivity Isolation & Security Guarantees

- **Event-driven ticks:** `aiNextActionAt` skips Redis mutations and coordinator locks on idle ticks (`needsTick`).
- **Human-only inactivity tracking:** `SYSTEM_ACTOR` bids in `Engine.bidRealtime` and `applyCommittedBid` no longer increment `lastMeaningfulActivityAt` or `lastActivityAt`, preventing AI rivals from bypassing 2-min warning / 3-min inactivity pause / idle eviction timers.
- **Lifecycle resilience:** `pause()` clears pending waits; `resume()` sets `aiStepStartedAt` to `Date.now()` with a clean post-resume delay; `updateSettings()`, `joinRoom()`, `revokeParticipant()`, `voteKickParticipant()`, and trades immediately clamp/reschedule AI evaluation on active lots.
- **Privacy boundary:** `aiStrategySeed` and `aiPolicyVersion` persist only in `PersistedRoomSnapshot` and server memory; `sanitizePublicRoomState` never leaks seeds, internal parameters, or reservation ceilings.

## 6. Offline Benchmarks & Simulation Results

Run via `npx tsx scripts/benchmark-ai.ts` on `data/auction-snapshot.json` (1,000 Quick held-out episodes, 200 Mini held-out episodes, 36 Mega difficulty episodes, 6 15-team expansion episodes, 400 live `decideIpl` calls):

| Suite / Policy | Violations | Role Coverage | Target Completion | Avg Price/Base | QD Cells (Mean) | Composite Score | p95 Decision |
|---|---|---|---|---|---|---|---|
| Quick (75) · Legacy `22f4de2` | 0 | 76.54% | 93.67% | 7.00x | 1.00 | 0.8497 | 0.0011 ms |
| Quick (75) · PR Baseline `682be68` | 0 | 84.77% | 100.00% | 8.88x | 7.49 | 0.9315 | 0.0233 ms |
| Quick (75) · Fair Proportional | 0 | 90.00% | 100.00% | 9.13x | 1.00 | 0.9550 | 0.0004 ms |
| Quick (75) · Ablation (No QD) | 0 | 95.22% | 100.00% | 8.81x | 1.00 | 0.9785 | 0.0194 ms |
| Quick (75) · **APB-QD Full (Pro)** | **0** | **94.76%** | **99.95%** | **8.44x** | **7.49** | **0.9734** | **0.0181 ms** |
| Mini (160) · Legacy `22f4de2` | 0 | 77.45% | 85.95% | 5.10x | 1.00 | 0.8494 | 0.0015 ms |
| Mini (160) · PR Baseline `682be68` | 0 | 83.02% | 99.95% | 12.17x | 7.58 | 0.9234 | 0.0374 ms |
| Mini (160) · **APB-QD Full (Pro)** | **0** | **90.55%** | **99.06%** | **10.82x** | **7.58** | **0.9542** | **0.0353 ms** |
| Mega (466) · **Beginner / Pro / Elite** | **0** | **95.5 / 97.5 / 97.7%** | **100%** | — | 7.5+ | **0.980–0.990** | **0.027–0.037 ms** |
| Mega (466, 15 Teams) · **Elite** | **0** | **94.75%** | **100.00%** | — | **9.67** | — | **0.0431 ms** |

- **Live `AuctionEngine` `decideIpl` (Mega 466 players, 9 AI rivals):** Mean `0.1439 ms`, p95 `0.2340 ms`, p99 `0.4036 ms` (well below the 5.0 ms target), heap delta `1,692 KB`.
- **Storage Wars simulation (24 lockers, 6 autonomous buyers):** 20 sold, 4 unsold, `0` budget/truck/climate-vault violations.
- **Caveat:** All simulation metrics reflect score-free structural feasibility, role balance, budget discipline, and strategy diversity — **not** empirical T20 cricket win-probability superiority.

## 7. Reproducible Player Performance Evidence Pipeline

Executed via `node scripts/prepare-player-evidence.mjs` (`scripts/lib/player-evidence.mjs`):
- Audits `data/auction-snapshot.json` (SHA-256 `5400d87bc861820b7b4b18f539dc2a38c2908bf0c33272cac3c0d517106fd83b`, 466 players) with Cricsheet `people.csv`, reviewed alias maps, and Cricsheet match JSON ingestion.
- Enforces strict season cutoffs (`--max-season YYYY` rejects future seasons to prevent temporal leakage), legal ball/dismissal/conceded-run conventions, and uncertainty quantification (`1 / sqrt(1 + events/60)`).
- Provisional status when run without external Cricsheet archives: **466/466 players remain `"status": "unknown"` (`coverageRatio: 0`)**; zero fabricated scores or silent heuristic weights are introduced.

## Final release corrections (PR #21)

Feasible future category supply counts domestic opportunities plus at most the remaining scarce-slot capacity, after reserving a slot for the current lot. Fully uncertain or invalid evidence is neutral. These are bounded correctness changes, not new training or a claim of superior win rates. Deploy policy changes after draining active auctions, since the room evidence version does not pin every policy implementation. Re-run the existing offline AI benchmark before release.
