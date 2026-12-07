# IPL player intelligence research

## Directory Layout

- `datasets/` — `IPL_Player_Master_2008_2026.xlsx`, `player_master.csv`, `player_seasons.csv`
- `models/` — `player_impact_model.joblib` (offline Ridge benchmark; never loaded by Node runtime)
- `ratings/` — `player_ratings.json` (raw V1) and `experimental_player_ratings_v1.json` (calibrated role-balanced V1.1 + catalogue mapping)
- `reports/` — `evaluation.json`, `quality.json`, `OPTIMIZATION_AND_VALIDATION_REPORT.md`
- `scripts/` — `build.py` (data/model pipeline) and `calibrate_experimental.py` (V1.1 calibration & catalogue mapper)
- `tests/` — `test_build.py`, `test_validation.py`
- `PROVENANCE.md` — pinned source commits, ODC-By / upstream licensing, and reproducibility commands

Run `python -m pip install -r research/ipl/requirements.txt`, then `python research/ipl/scripts/build.py`, and `python research/ipl/scripts/calibrate_experimental.py`. Experimental TypeScript endpoints remain disabled in production unless `ENABLE_EXPERIMENTAL_PLAYER_INTELLIGENCE=true`.

Primary source: Cricsheet-derived history (aadi-jn). Secondary career totals and 2026 team/role/matches are joined by unambiguous identity; source disagreements are reported rather than added. The historical score uses season-relative run-equivalent batting and bowling, fielding and sample-size shrinkage. Weights are design assumptions, not an official ranking. The predictive model is separately validated on returning players with at least three target-season appearances; 2026 is the untouched test and 2027 forecasts are conditional on playing. Do not equate career rating with future ability or auction price. Do not load untrusted joblib files.

Coverage exclusions: super overs, unresolved fielders, unplayed matches and players not recorded by the source. Multi-fielder dismissals may be missed. No retirement or injury predictions. Career secondary differences are surfaced for review. Sources: original Cricsheet data under ODC Attribution (https://cricsheet.org/matches/); respect repository-specific terms, including aadi-jn DATA_LICENSE.md; no external redistribution beyond permitted terms. 

The artifact contains Excel, CSV, provenance and reconciliation, evaluation metrics, trained model and runtime JSON. Before production integration resolve catalogue player IDs, validate role/phase coverage and require an explicit model quality gate. Use the historical rating as an optional independent skill component only; no price/bid feedback. Improve poolVersion invalidation and use constrained optimization for XI rather than greedy quotas.
