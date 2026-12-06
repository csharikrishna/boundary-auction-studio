# Data dictionary

## Seed files

| File | Description |
|---|---|
| `data/auction-snapshot.json` | Canonical seed snapshot assembled from the captured WebSocket bootstrap + runtime state |
| `data/player-pool.json` | 466 player records, with `auctionStatus` classification |
| `data/player-pool.csv` | Original player-pool CSV from the earlier extraction |
| `data/purchase-history.json` | 231 sold-player records joined by player index |
| `data/purchase-history.csv` | Same purchase history in spreadsheet-friendly CSV |
| `data/team-summary.json` | Team totals reconstructed from the 231 sold records and runtime purse values |
| `data/unsold-players.json` | 55 players reached in the captured sequence and left unsold |
| `data/not-reached-players.json` | 180 players after the captured current index; not offered in this room snapshot |
| `data/playauctiongame_R6Y88C_full_auction_results.xlsx` | Original workbook supplied in the conversation, retained as a reference/import sample |

## Important classification note

The runtime snapshot reports `currentPlayerIndex = 285`, `soldPlayers = 231`, and `unsoldPlayerIndices = 235`. The `unsoldPlayerIndices` array includes players after the current index who were not reached before capture. The canonical seed therefore separates:

- `sold`: 231 players in `soldPlayers`.
- `unsold`: 55 players with indices at or before 285 that were not sold.
- `not_reached`: 180 players with indices after 285.

This avoids falsely labelling untouched future queue entries as auction failures.

## Money

- All backend monetary values are integer ₹ lakh.
- ₹1 crore = ₹100 lakh.
- A purse of ₹120 crore is stored as `12000`.
- The captured bid increment is stored as `20` (₹20 lakh).

## Source limitations

The capture has a 466-player metadata pool, but it does not include a complete set of batting averages, strike rates, bowling economy, wickets or recent-form metrics. Do not infer those values from auction set or winning price. The historical data is a simulated room snapshot, not an official IPL player registry or a complete bid-by-bid transcript. The `ACTIVITY_FEED` capture contains only 50 recent events.

The supplied workbook's `All Purchases` detail sheet has 230 data rows while its `Team Summary` reports 231 purchased players. The canonical JSON seed uses the 231-entry `ROOM_RUNTIME_STATE.soldPlayers` array from the HAR, joined to `ROOM_BOOTSTRAP.playerPool`. The import endpoint flags this discrepancy instead of silently importing an inconsistent workbook.
