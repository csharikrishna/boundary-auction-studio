# Championship results (championship-v1)

A result is an auction-building competition, not a simulated IPL match or forecast. New rooms record the policy at creation. Existing rooms without the policy retain historical scoring; completed snapshots are never recalculated. The winner is recorded in the authoritative final snapshot and rendered identically on the archive, live results and exports.

## Before bidding

The rules and server-projected numeric targets are visible in the lobby and rules panel. The roster target is min(18, configured squad cap, floor(queue size / configured franchise count)), at least one. Quick 75/10 targets seven; Mini 160/10 targets 16; Mega 466/10 targets 18. Expansion changes the target only in the waiting lobby. Empty franchise slots count in the denominator deliberately, as in the existing AI supply target; purchases or unsold lots cannot move the target after the auction starts. This is a strategic benchmark, not a minimum legal roster size.

The role targets allocate one of each of WK, BAT, AR and BOWL where four or more players fit, then distribute remaining places by weights 2:5:4:5 using largest remainders (ties in that role order). Role scarcity can prevent every team meeting the ideal. Scoring lineup target is min(11, squad target); at most four overseas players and the franchise's overseas cap. Projected lineup maximizes the product of evidence-weighted quality sum and clipped role coverage, with size/coverage/quality as deterministic secondary criteria. It is not the manager's manually saved XI.

## Score out of 100

- Depth (25): 25 times min(1, distinct squad size / roster target).
- Role balance (30): 30 times sum of capped role counts divided by roster target.
- Projected lineup (30): 30 times sum of lineup quality / lineup target, multiplied by fraction of scoring-lineup role targets covered. Player quality = 0.5 + (1 - uncertainty) × (verified score - 0.5). Missing/invalid evidence is neutral 0.5. No price, bid count, cap status or marquee label is a quality signal. Coverage and role shortage are disclosed.
- Purse discipline (15): 15 times roster coverage times clamped remaining purse / adjusted starting budget. Empty squads receive zero. Overpaying for the same players cannot improve quality or purse points.

Each component rounds to one decimal before summing. Equal totals share competition ranks (1, 1, 3); alphabetical order is presentation only. Empty squads are unranked. No claim of statistically validated prediction is made.

## Outcome

- Champion or shared champions: all lots processed and at least two nonempty squads; highest total wins, including AI franchises.
- Early finish: at least two nonempty squads, but not all lots processed; final session standings with provisional leaders, not championship.
- No contest: fewer than two nonempty squads (even if all lots processed). No winner. Awards require at least two nonempty squads; category ties are shared.

The server stores the outcome, role targets, processed lot count, leader codes and category awards for balance, lineup and purse discipline. Results and breakdowns are immutable after finalization. Historical archives show legacy standings without a retroactive championship. Private access and export authorization remain unchanged. The archive share action includes the declared outcome, leader scores, awards and room URL, not credentials.

## Rollout

Deploy compatible frontend and backend together after draining active rooms. Policy is pinned per room; do not retroactively score existing completed games. No schema migration or new external service required. Actual multiplayer playtesting should validate the game incentives; adjust only through a new explicitly versioned policy after feedback.

The per-franchise workbook purchase sheet is explicitly a financial ordering (saved XI first, then price/base ratio), not a player-ability ranking. The separate Rankings and Scoring Lineup sheets contain the authoritative competition outcome.

## Results studio analytics

The completed-room route displays the archive, including head-to-head recorded score comparisons and descriptive market highlights. The archive projects original buyer and price only when explicitly recorded; older missing provenance is excluded and disclosed. Total bids and sold counts come from the persisted snapshot ledger. Completed snapshots intentionally drop the unsold index list; unsold and unprocessed totals derive from the immutable championship lot counts, and remain unknown for legacy records without that result. Original spend and net spend are separate; tied highlights are shared and price markup is not skill. The PDF/XLSX report adds Auction Analytics and Auction Purchases sheets/sections using the same projection. No change to championship-v1 weights, storage schema or access rules.

Result PNG downloads include the recorded outcome, every tied leader and all ranked franchises, without external images or credentials. Squad card rendering accepts only the recorded presentation fields; missing legacy price data is no longer replaced with invented base price multiples in the workbook.

### Consolidated quality review

Championship projected lineup now maximizes the actual quality-times-role-coverage objective rather than a lexicographic surrogate. The legacy selector is unchanged; a brute-force subset regression test checks the draft policy. Completed-room statistics and archive counts agree after cold recovery. Franchise bid highlights require reconciliation against the persisted total rather than treating partially recorded counts as complete. Catalogue index is not chronological auction order. Workbook styling uses native OOXML styles and bounded column widths, missing data remains blank, and PDF pagination splits oversized rows without drawing below the printable area. Results navigation and franchise report disclosures reduce initial page clutter.

The complete-results package sequentially requests the existing authorized PDF and Excel endpoints, renders the result and squad PNGs, includes the same safe archive JSON, and caps cumulative file payload at 40 MiB. It fails as a whole on a missing file rather than silently producing a partial package. The archive GET returns the requester-specific export capability; anonymous public readers can still see public results and download local images. The championship PDF opens with a vector overview chart and then the detailed sheets. The legacy PDF layout retains the prior sections. The browser integration test inspects the ZIP entry count, CRCs and archived result against the server's completion response.

Descriptive awards also cover the most contested recorded sale and highest recorded original auction spend, including ties. Role spend, sortable/searchable purchases, and sale sequence (among sold records, not catalogue index or original lot ordinal) use the same archive projection. Conflicting sale provenance and duplicate owners are excluded rather than guessed. Workbook sheet-name collision checks are case-insensitive. Live squad-card errors are handled.
