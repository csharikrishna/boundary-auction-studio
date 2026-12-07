import sys
import unittest
from pathlib import Path
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from build import features, metrics

class Tests(unittest.TestCase):
    def test_no_future_leakage(self):
        row=dict(player_id="a",matches=5,impact=50,impact_per_match=10,runs=100,wickets=2,balls_faced=80,balls_bowled=20,field_impact=6)
        s=pd.DataFrame([dict(row,year=2024),dict(row,year=2025,impact=999)])
        self.assertEqual(features(s,2025).career_rate.iloc[0],10)
        self.assertEqual(features(s,2025).career_matches.iloc[0],5)
    def test_retired_gap(self):
        s=pd.DataFrame([dict(player_id="x",year=2010,matches=4,impact=40,impact_per_match=10,runs=100,wickets=1,balls_faced=90,balls_bowled=18,field_impact=0)])
        f=features(s,2027)
        self.assertEqual(f.gap.iloc[0],17)
        self.assertEqual(f.recent_rate.iloc[0],10)
    def test_metrics(self):
        import numpy as np
        r=metrics(np.array([1.,2.,3.]),np.array([1.,2.,3.]))
        self.assertEqual(r["mae"],0)
        self.assertAlmostEqual(r["ndcg_at_20"],1)
