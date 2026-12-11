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

