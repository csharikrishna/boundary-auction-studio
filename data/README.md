# Bundled data resources

## Canonical source

`auction-snapshot.json` is the primary normalized seed extracted from the user-provided WebSocket capture for room `R6Y88C`.

| Resource | Records | Purpose |
|---|---:|---|
| `auction-snapshot.json` | One snapshot | Canonical combined seed used by the Node API |
| `player-pool.json` / `.csv` | 466 | Master player pool |
| `purchase-history.json` / `.csv` | 231 | Sold-player transactions joined to the player pool |
| `team-summary.json` | 10 | Historical franchise results and purse reconciliation |
| `unsold-players.json` | 55 | Players actually reached but not sold |
| `not-reached-players.json` | 180 | Players after the captured auction stopping point |
| `player-evidence.json` | 466 | Offline Cricsheet (ODC-By 1.0) IPL evidence report (181 verified, 285 unknown) |
| `playauctiongame_R6Y88C_full_auction_results.xlsx` | Workbook | Original workbook supplied as a reference and validation sample |

## Evidence verification

Run `npm run verify:evidence` to validate the committed artifact against the catalogue and runtime provider. At PR #21, 181 players have verified evidence, 76 have registry IDs without verified performance records, and 209 have no resolved registry ID (including 10 ambiguous matches). This replaces the PR #19 baseline of 83 verified players. These are distinct missingness categories; never fill them with invented statistics. The effective evidence version hashes validated scores and metadata, while the artifact digest hashes the complete normalized file. New rooms pin the effective evidence version in their persisted state; AI observation and final rankings resolve that same provider. If the default changes, retain the prior artifact as `player-evidence.<sourceVersion>.json` in `data/` and update its inventory. Retained files must match the same catalogue and their effective version; unavailable versions fail closed during recovery, rather than silently changing scores. Legacy unpinned snapshots resolve the retained PR #20 artifact. Drain active rooms before changing policy implementation or catalogue, and do not overlap old and new backend versions while admitting new rooms. Completed leaderboards are retained without requiring their old provider. This release corrects the source licence label and retains the original version for recovery. The offline generator accepts official `names.csv` via `--names-csv`, preserves ambiguous matches and rejects shared registry identities. The [candidate-generation run](https://github.com/csharikrishna/boundary-auction-studio/actions/runs/48557396881) used official [IPL JSON](https://cricsheet.org/downloads/), [people.csv and names.csv](https://cricsheet.org/register/), with cutoff 2026: 1,243 matches, 257 registry matches, 181 verified records (38.84%). 99 newly verified, 82 retained unchanged numerically (net increase of 98 verified players); Lalit Yadav is now unknown due to conflicting registry IDs. No existing verified identity was reassigned. Input hashes for registry CSVs are in the report; source archive checksum was captured in the review artifact. Ambiguous or unmatched records remain unknown.

## Important interpretation

The captured auction reached player indices 0 through 285 (286 players). Of those, 231 were sold and 55 were unsold. The other 180 entries in the 466-player pool were not reached and must not be labelled unsold.

Money is stored as integer lakh units in the JSON/CSV records. Divide by 100 to display crore. This avoids floating-point currency calculations in the auction engine.

The workbook is retained as a user-supplied resource. Its `All Purchases` sheet has 230 detail rows while `Team Summary` reports 231 players, so it should not replace the canonical normalized JSON without reconciliation. The Excel upload endpoint detects and reports that discrepancy.

The dataset is a captured simulated auction, not an official or authoritative statement of player performance, current team membership, real IPL price, or player ranking. The master records do not include career runs, batting averages, strike rates, wickets or economy rates.

<!-- boundary-docs:begin -->
## Module ownership

Canonical bundled datasets, derived profiles and source workbook.

Keep stable player IDs, distinguish source facts from generated metadata and use DATA-LICENSE.md. Unverified ratings are not cricket ability evidence.

See [repository architecture](../docs/ARCHITECTURE.md) and [agent instructions](../AGENTS.md).


## Direct module inventory

<!-- module-inventory:begin -->
- auction-snapshot.json
- not-reached-players.json
- playauctiongame_R6Y88C_full_auction_results.xlsx
- player-evidence.evidence-v2-cde5868e79aae7a5da654ca43ff3c8f412c9cd961bdc02144e562c11a2b015d3.json
- player-evidence.json
- player-images/
- player-pool.csv
- player-pool.json
- player-profiles.json
- purchase-history.csv
- purchase-history.json
- team-summary.json
- unsold-players.json
<!-- module-inventory:end -->
<!-- boundary-docs:end -->
