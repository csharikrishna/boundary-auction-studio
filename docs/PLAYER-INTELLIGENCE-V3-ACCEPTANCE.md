# Player Intelligence V3 — release acceptance gates

Status: **draft, blocked for release**. This is a proposed evaluation protocol, not a claim that V3 is implemented or that ratings have passed validation.

## Baseline and input

The external V2 workbook audit reported 466 catalogue records, 398 with candidate historical T20 statistics, 276 provisionally eligible, 122 pending identity/role review, and 68 without historical records. These counts must be reproduced from an imported, versioned dataset; they are not independently certified by this document. The previous spreadsheet used mean squad quality (70), balance (20), depth (10); it is not the server's championship-v1 policy. Do not ship that spreadsheet formula as a replacement.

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

