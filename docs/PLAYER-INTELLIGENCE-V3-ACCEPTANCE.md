# Player Intelligence V3 — release acceptance gates

Status: **draft, blocked for release**. An experimental offline contextual model and fixtures exist in this PR. No production score provider is changed; empirical validation and release gates remain open.

## Baseline and input

The external V2 workbook audit reported 466 catalogue records, 398 with candidate historical T20 statistics, 276 provisionally eligible, 122 pending identity/role review, and 68 without historical records. These counts must be reproduced from an imported, versioned dataset; they are not independently certified by this document. The previous spreadsheet used mean squad quality (70), balance (20), depth (10); it is not the server's championship-v1 policy. Do not ship that spreadsheet formula as a replacement.

## Experimental contextual engine

`scripts/lib/contextual-player-impact.mjs` learns delivery-level reference means and variation from an independently selected historical reference population. It compares batting and bowling against competition, innings, phase, era and pre-delivery pressure; sparse cells fall back to broader same-competition benchmarks. A match-level aggregate rewards efficient contributions without treating raw career runs as the sole measure. Late chase pressure is a proxy, **not** a calibrated win probability or causal match-winning attribution. The proposed wicket-run exchange value, pressure weight, clipping, prior sample sizes and temperature are versioned hyperparameters, not empirically tuned constants or manual player ratings.

The shared-player bridge learns batting and bowling competition offsets from players who appear in multiple competitions in the same year. Edges require minimum events, matches and shared players, and one player has one vote per edge. The connected graph is anchored to IPL; disconnected competition evidence is not globally ranked. Selection bias, opposition quality, era drift and offset uncertainty remain evaluation risks.

Catalogue size is not a normalization parameter: 466, 500 or 1,000 approved player IDs can use the same frozen reference. The numerical rating stays the same for unchanged evidence, cutoff, reference and policy; ordinal rank can change as new players enter. New performances can change ratings when a new immutable evidence release is generated.

Modes:
- Current auction: recency-weighted observations using an explicitly chosen half-life and as-of date.
- All-time auction: career evidence with no recency discount, normalized against historical era contexts where sufficient data exists. Optional peak-season/prime-window rating is a separate future policy, with minimum opportunities and chronological validation; do not cherry-pick best matches.
- Future data must not leak into held-out evaluation. Descriptive in-sample career analysis is not out-of-sample validation.
- Retired players are valid for historical pools, not automatic current-season eligibility. Build the larger catalogue from licensed registry/competition evidence; do not invent player IDs, ratings or missing stats. Use one identity per real player. Roster eligibility and skill are separate.

Run after extracting the canonical Cricsheet match JSON files and preparing a reviewed identity array:

```sh
node scripts/prepare-contextual-player-evidence.mjs --matches ./matches --identities ./approved-identities.json --train-through 2023-12-31 --as-of 2025-12-31 --out ./contextual-review.json
node --test scripts/tests/contextual-player-impact.test.mjs
```

Dates are examples, not approved split thresholds. The identity array contains `playerId`, `registryId`, `role`, `approved`. Include unapproved players with `approved: false` to retain the catalogue; their scores remain null. The generator streams canonical numeric match files in deterministic order, hashes input and identity manifests, fits the reference and competition bridge, and emits a review-only artifact (not the live evidence schema). Add `--half-life-days` for recent-form scoring or `--descriptive` for explicitly in-sample exploration. The model excludes shortened/incomplete innings and altered targets; fielding, wicketkeeping opportunity models, calibrated win probability added, peak rating and end-to-end integration are still open.

Nine isolated JavaScript fixture checks were executed against the committed model/test logic with a lightweight assertion harness; they passed. This is not a Node test suite run, full CI, archive ingestion or independent real-data backtest. The full uploaded archive was not accessible to the execution environment for this run. Do not infer actual player ratings or production readiness from synthetic fixtures.

## Ordered implementation plan (2026-12-11)

Continue on PR #24; no parallel replacement PR. Finish each evidence gate before enabling new production scoring. The previous head `ff0ac07acec287852fd36e4ffa7982de491bfd51` passed both Boundary CI and Final Release Integration; that is not certification of the new head or of statistical ratings.

| Order | Work package | Required exit evidence |
| --- | --- | --- |
| 1 | Source and identity audit | Hash-pinned original archive, match-level deduplication, coverage/exclusions, reviewed registry and roles, licence decision |
| 2 | Context and match impact | Pre-delivery state reconstruction, benchmark calibration, monotonic resource constraints, correct terminal states, no future/outcome leakage, attributable batting/bowling/fielding changes |
| 3 | Cross-league and era normalization | Common-player bridges with overlap and uncertainty, unseen/disconnected competition handling, era-specific reference and opposition-quality diagnostics |
| 4 | Rating calibration | Fixed chronological validation plan, independent final holdout, role-aware baseline comparisons, stable scale, sample-size uncertainty, no player overrides or popularity/price features |
| 5 | Current/career/prime modes | Explicit as-of and recency rules, minimum sustained peak sample; no cherry-picked individual highlights, eligibility separate from ability |
| 6 | Legends catalogue | Start from verified IPL identities; expand to eligible worldwide T20 players using reviewed data and frozen selection criteria, not famous-name lists. Target 500–1,000 is a product range, not a fabricated quota |
| 7 | Unified export | One master Excel review workbook and matching typed runtime artifact generated reproducibly from the same release; retain nulls and source/provenance metadata |
| 8 | Championship integration | Version-pinned shared provider; preserve best-XI, role/overseas constraints, room targets, budget, ties and historical completed results; test against independent scoring oracle |
| 9 | Consumers | Pool, AI Rival, trade comparisons, squad analytics and Results Studio use the same versioned ratings; no duplicate formulas or runtime data API |
| 10 | Release | Attack exploits, test Quick/Mini/Mega and large historical pools, profile resource costs, verify exact-head CI and independent reviewer sign-off, document rollback |

### First real-data audit and chase benchmark

The original uploaded official Cricsheet archive became available during the next work session. The SHA-256 is `34c2875b3c44ef3a31e3d1e9b81b274388624b124ffc32b92567e9529d35f756`. Source: https://cricsheet.org/downloads/ ; ODC-By 1.0, https://cricsheet.org/licensing/. The larger Kaggle bundle has not been merged.

`scripts/chase-probability-audit.py` (Python 3.11+, standard library only) reads the canonical archive without extraction, rejects duplicate numeric match IDs, checks standard T20 format, reconstructs pre-delivery chase states and rejects altered targets, incomplete innings, super-over/tied/undecided outcomes. It fits hierarchical empirical probability references on training matches only, counting each match once per cell and weighting each evaluation match equally. The source ZIP is hashed before and after processing.

Reproduction:

```sh
python scripts/chase-probability-audit.py --self-test
python scripts/chase-probability-audit.py --archive ./all_male_json.zip --train-through 2023-12-31 --validation-through 2024-12-31 --as-of 2026-12-11 --out ./chase-audit.json
```

Executed both commands against the locally available exact script bytes (Git blob SHA `49cf9f85e9d8938d01928f40e78b459921a8454c`); self-checks passed and archive benchmark completed. These are offline checks, not full V3 integration or final model certification.

| Audit item | Observed |
| --- | ---: |
| Unique numeric match JSON files | 18,775 |
| Standard men's T20 matches | 10,776 |
| Competition labels (international fixtures grouped as T20I) | 26 |
| IPL matches | 1,243 |
| Distinct IPL roster registry IDs | 809 |
| Distinct standard T20 roster registry IDs | 8,797 |
| Eligible ordinary completed chases | 8,988 |
| Training through 2023 | 5,842 |
| Validation 2024 | 1,073 |
| Historical evaluation 2025–2026 | 2,073 |

The 809 IPL IDs are an observed candidate universe, not a curated all-time top-player list. Source dates span 2005-02-17 through 2026-12-10. Nonstandard T20 formats (212) and other formats (7,787) are excluded from the standard match count. From the standard matches, 697 have nonstandard or undecided outcomes, 977 target/penalty exclusions, 113 incomplete/invalid innings and one inconsistent target. Exclusion is not deletion from the master historical database.

| Probability reference | 2024 Brier | 2025–26 Brier | 2025–26 log loss | 2025–26 ECE |
| --- | ---: | ---: | ---: | ---: |
| Constant training win rate | 0.249684 | 0.248567 | 0.690280 | 0.021746 |
| Balls and required rate | 0.136223 | 0.125430 | 0.393206 | 0.041376 |
| Plus wickets | 0.126481 | 0.116779 | 0.363147 | 0.038327 |
| Plus competition | 0.122814 | 0.115349 | 0.358921 | 0.044198 |
| Plus four-year era | 0.122814 | 0.115349 | 0.358921 | 0.044198 |

No era-level cells are learned for 2024+ from the earlier training partition; the last row falls back to the competition reference. The observed match-level paired Brier improvement over balls/rate is 0.010081 (approximate normal 95% interval 0.008138–0.012023; ignores dependence between matches/teams). This benchmark measures chase-outcome probability, NOT player ranking quality. The historical evaluation partition is now observed; do not reuse it as an untouched final promotion test.

**Blocking finding:** of 1,922 supported adjacent required-rate comparisons at fixed balls/wickets, 260 violate monotonicity; the largest reversal is 0.085817 probability. Competition-level calibration error also exceeds the wickets-only model. Do not compute player WPA from these unconstrained estimates. Next implement monotone resource-constrained probability estimation, assess calibration by phase/competition, handle terminal/tie states, then test attribution without double-crediting team outcomes. Include first-innings context, fielding opportunities and non-striker dismissals before claiming comprehensive player impact. Report zero monotonic violations over the supported prediction domain and independent out-of-sample skill/calibration before any promotion. The existing contextual proxy and live championship provider remain unchanged.

## Gate A — rating quality

- [ ] Import a licensed and hash-pinned dataset, with one stable player ID per catalogue player, distinct approved registry IDs, source/season/competition/role, sample sizes, and as-of dates. Reject ambiguous mappings; distinguish unknown from review-required, and retain nulls. Do not commit unlicensed catalogue or image assets.
- [ ] Resolve high-impact ambiguous identities with attributable independent evidence; review role metadata. Unapproved identities remain unknown, regardless of how famous the name is.
- [ ] Implement deterministic, role-aware, sample-size-adjusted ratings. Use relevant batting and bowling denominators, competition/season context, and phase metrics where sufficient samples exist. Fielding and wicketkeeping require appropriate opportunity denominators; missing evidence is not zero. All-rounders need a documented dual-skill rule. Price, capped status and popularity are not measures of skill.
- [ ] Separate point estimate and uncertainty; apply shrinkage once at the consumer boundary. Do not stretch score ranges to make stars look impressive. Report distribution, quantiles, coverage and sample bands for each role, plus representative players and outliers. Do not force specific famous players into prescribed ranks.
- [ ] Freeze a chronological train/validation/held-out split before tuning; no future matches or duplicate deliveries across splits. Compare against IPL-only and simple role-prior baselines using held-out role-relevant performance, e.g. rank correlation and calibrated prediction error. Report counts, uncertainty intervals and sparse-role limitations. Define numeric acceptance thresholds before inspecting the held-out set; if inconclusive or worse than baseline, do not promote.
- [ ] Document each metric and its weighting, source/identity exclusions, sensitivity to competition and recency weights, and reproducible generation command. Produce the consolidated Excel review artifact and equivalent typed backend artifact from the same versioned data.
- [ ] Run fixed-seed auction stress scenarios covering Quick/Mini/Mega, cheap unknown-only squads, expensive stars, strong balanced XIs, excessive spending, role shortages, overseas caps and sparse evidence. Unknown quality remains neutral; it is not a guaranteed inferior or superior player. Report whether missingness is systematically exploitable; revise policy only under a new explicit version if needed.

## Gate B — independent integration and release validation

- [ ] Keep championship-v1's format-aware roster targets, projected XI, role balance, depth and purse discipline until a separately versioned policy is justified. Preserve ties, early finish, no contest, completed snapshot immutability and archive/export agreement.
- [ ] Pin the evidence dataset/model version at room creation and ensure resume/recovery cannot silently change the result. Verify old and completed rooms retain their existing scores.
- [ ] Use one shared validated evidence provider across Pool, AI Rival, Trades and Results; no external cricket API during an auction. Do not double-adjust uncertainty. Test malformed/unknown values and deterministic replay.
- [ ] Compare independent reference calculations with backend outputs on representative fixtures and generated squads. Verify all boundaries, duplicate players, role constraints, ties, rounding and budgets. Compare projected XI against an exhaustive oracle for small squads.
- [ ] Run typecheck, build, unit/integration/browser tests, and actual multiplayer playtesting; capture commands, exit codes, dataset hash, exact commit, and performance/memory measurements. CI green is necessary, not sufficient.
- [ ] A reviewer must independently reproduce rating evaluation and audit license/attribution, approve the frozen thresholds and record unresolved limitations. No claim of real IPL win probability or "perfect ratings".
- [ ] Release only after both gates are signed off against the final head SHA. Keep draft and do not merge while blocked; no automatic promotion based solely on checklist completion.

## Required report

Record dataset and policy versions; identity approval counts; role distributions; coverage and missingness; held-out metrics versus baselines; stress-test results including counterexamples; reference parity; regression/CI outcomes; licensing; rollout and rollback plan. Keep existing production policy untouched until approved. A neutral prior is a game-design decision, not measured performance.

