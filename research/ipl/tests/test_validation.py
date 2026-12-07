import json
import sys
import unittest
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from calibrate_experimental import build_calibrated_ratings


class ValidationTests(unittest.TestCase):
    def test_master_and_seasons_integrity(self):
        master = pd.read_csv(ROOT / "datasets" / "player_master.csv")
        seasons = pd.read_csv(ROOT / "datasets" / "player_seasons.csv")

        self.assertEqual(len(master), 809)
        self.assertEqual(int(master["player_id"].duplicated().sum()), 0)
        self.assertEqual(len(seasons), 3385)
        self.assertEqual(int(seasons.duplicated(["player_id", "year"]).sum()), 0)
        self.assertEqual(int(seasons["matches"].eq(0).sum()), 0)
        self.assertEqual(set(seasons["year"].unique()), set(range(2008, 2027)))

    def test_reconciliation_and_evaluation_transparency(self):
        quality = json.loads((ROOT / "reports" / "quality.json").read_text(encoding="utf-8"))
        evaluation = json.loads((ROOT / "reports" / "evaluation.json").read_text(encoding="utf-8"))

        self.assertEqual(quality["players"], 809)
        self.assertEqual(quality["matches"], 1243)
        self.assertEqual(quality["raw_deliveries"], 295732)
        self.assertEqual(quality["player_seasons"], 3385)
        self.assertEqual(quality["career_run_mismatches"], 42)
        self.assertEqual(quality["career_wicket_mismatches"], 279)
        self.assertEqual(quality["unresolved_fielding_events"], 8)
        self.assertTrue(evaluation["beats_baseline_mae"])
        self.assertEqual(evaluation["selected_model"], "ridge")

    def test_calibrated_experimental_ratings_fix_small_sample_and_bowler_bias(self):
        payload = build_calibrated_ratings()
        players = payload["players"]
        self.assertEqual(len(players), 809)

        top100 = [p for p in players if p["calibratedHistoricalRank"] <= 100]
        small_sample_in_top100 = [p for p in top100 if p["matches"] < 20]
        self.assertEqual(len(small_sample_in_top100), 0)

        top25 = [p for p in players if p["calibratedHistoricalRank"] <= 25]
        roles_top25 = {p["empiricalRole"] for p in top25}
        self.assertTrue({"BAT", "BOWL", "AR", "WK"}.issubset(roles_top25))

        seen_auction_ids = set()
        for p in players:
            for aid in p["auctionPlayerIds"]:
                self.assertNotIn(aid, seen_auction_ids)
                seen_auction_ids.add(aid)
        self.assertEqual(len(seen_auction_ids), payload["mappingStats"]["matchedTotal"])


if __name__ == "__main__":
    unittest.main()
