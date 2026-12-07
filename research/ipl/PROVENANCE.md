# Dataset Provenance, Licensing, and Reproducibility

## Source Repositories (Pinned Commits)

| Purpose | Repository | Commit SHA | Notes |
| --- | --- | --- | --- |
| Primary ball-by-ball & scorecard history (2008–2026) | `https://github.com/aadi-jn/indian-premier-league` | `2210d56413c742e858ec746f3f54945b9d823429` | Cricsheet-derived Parquet tables (`matches`, `match_players`, `people`, `batter_scorecard`, `bowler_scorecard`, `deliveries`) |
| Secondary career reference totals | `https://github.com/yashaskshetty/cricket-analytics` | `0b3e26870ae4b8701151b794250e1c5486489c33` | Used strictly for reconciliation deltas (`delta_runs`, `delta_wickets`); never summed with primary |
| 2026 registry, teams, roles, match counts | `https://github.com/sachin-dul/openIPL` | `a39ba0ae2759fc9e3002f67a6fdd79cc94d85e66` | Joined by unambiguous player ID; known `role_2026` over-labels some bowlers as `all-rounder` |

## Licensing & Attribution

- Original ball-by-ball match records originate from **Cricsheet** (`https://cricsheet.org/matches/`), licensed under the **Open Data Commons Attribution License (ODC-By)**.
- Respect upstream repository license terms, including `aadi-jn/indian-premier-league` (`DATA_LICENSE.md`).
- No external redistribution beyond permitted attribution terms.

## Reproducibility

```bash
python -m pip install -r research/ipl/requirements.txt
python -m unittest discover -s research/ipl/tests -p "test_*.py" -v
python research/ipl/scripts/build.py --sources ipl-sources --out ipl-output
python research/ipl/scripts/calibrate_experimental.py
```

Temporary clone and build directories (`ipl-sources/`, `ipl-output/`) are gitignored so the repository stores only curated artifacts under `research/ipl/`.
