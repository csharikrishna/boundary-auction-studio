# IPL player intelligence research

Run `python -m pip install -r research/ipl/requirements.txt` then `python research/ipl/build.py`. Sources are cloned at pinned commits and verified. This experiment does not change live game behavior.

Primary source: Cricsheet-derived history (aadi-jn). Secondary career totals and 2026 team/role/matches are joined by unambiguous identity; source disagreements are reported rather than added. The historical score uses season-relative run-equivalent batting and bowling, fielding and sample-size shrinkage. Weights are design assumptions, not an official ranking. The predictive model is separately validated on returning players with at least three target-season appearances; 2026 is the untouched test and 2027 forecasts are conditional on playing. Do not equate career rating with future ability or auction price. Do not load untrusted joblib files.

Coverage exclusions: super overs, unresolved fielders, unplayed matches and players not recorded by the source. Multi-fielder dismissals may be missed. No retirement or injury predictions. Career secondary differences are surfaced for review. Sources: original Cricsheet data under ODC Attribution (https://cricsheet.org/matches/); respect repository-specific terms, including aadi-jn DATA_LICENSE.md; no external redistribution beyond permitted terms. 

The artifact contains Excel, CSV, provenance and reconciliation, evaluation metrics, trained model and runtime JSON. Before production integration resolve catalogue player IDs, validate role/phase coverage and require an explicit model quality gate. Use the historical rating as an optional independent skill component only; no price/bid feedback. Improve poolVersion invalidation and use constrained optimization for XI rather than greedy quotas.
