"""Calibrated experimental IPL player intelligence & auction catalogue mapper (V1.1 research).

Preserves the original V1 artifacts untouched while producing a role-balanced,
shrinkage-adjusted experimental JSON consumed by the feature-flagged TypeScript layer.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ROOT.parents[1]

# Verified unambiguous overrides where Cricsheet initials/order differ from auction-snapshot.json
CURATED_NAME_OVERRIDES: dict[str, str] = {
    "rinku-singh": "0a509d6b",          # RK Singh
    "rohit-sharma": "740742ef",         # RG Sharma
    "cameron-green": "eaa76d3c",        # C Green
    "finn-allen": "bf74b130",           # FH Allen
    "jitesh-sharma": "800d2d97",        # JM Sharma
    "prabhsimran-singh": "9418198b",    # P Simran Singh
    "shubham-dubey": "6b2ff18f",        # SB Dubey
    "aman-khan": "378daa89",            # Aman Hakim Khan
    "varun-chakravarthy": "5b7ab5a9",   # CV Varun
    "prasidh-krishna": "85e0cf10",      # M Prasidh Krishna
    "sai-sudharsan": "d5130a30",        # B Sai Sudharsan
    "dasun-shanaka": "3ff033bb",        # MD Shanaka
    "rasikh-salam": "b8527c3d",         # Rasikh Salam
    "wiaan-mulder": "c96f6ac5",         # PWA Mulder
    "vaibhav-sooryavanshi": "470f446b", # V Suryavanshi
    "wanindu-hasaranga": "a97c8ec2",    # PWH de Silva
    "kusal-mendis": "5d1e7582",         # BKG Mendis
    "mukul-choudhary": "1c84109e",      # MD Choudhary
}


def norm_name(value: str) -> str:
    return re.sub(r"[^a-z0-9 ]+", " ", str(value).lower()).strip()


def infer_empirical_role(row: pd.Series) -> str:
    matches = max(1, int(row["matches"]))
    stump = float(row["stumpings"])
    bf = float(row["balls_faced"])
    bb = float(row["balls_bowled"])
    if stump >= 3:
        return "WK"
    # True all-rounders contribute meaningfully in both disciplines per match
    if bf >= 200 and bb >= 200 and (bf / matches) >= 5.0 and (bb / matches) >= 6.0:
        return "AR"
    if bb > bf * 1.25 and bb >= 60:
        return "BOWL"
    if bf >= 60:
        return "BAT"
    return "BOWL" if bb > bf else "BAT"


def z_to_100(z: np.ndarray | pd.Series) -> np.ndarray:
    return np.clip(50.0 + 18.0 * z, 0.0, 100.0)


def map_auction_catalogue(master: pd.DataFrame, auction_players: list[dict]) -> tuple[dict[str, dict], dict]:
    by_exact: dict[str, list[str]] = {}
    by_init_surname: dict[str, list[str]] = {}

    for _, r in master.iterrows():
        pid = str(r["player_id"])
        n = norm_name(r["name"])
        by_exact.setdefault(n, []).append(pid)
        parts = n.split()
        # Only index as initial+surname if the master first token is actually an initial (<= 3 chars)
        if len(parts) >= 2 and len(parts[0]) <= 3:
            by_init_surname.setdefault(f"{parts[0][0]} {parts[-1]}", []).append(pid)

    mapped: dict[str, dict] = {}
    stats = {"total": len(auction_players), "exact": 0, "initialSurname": 0, "curated": 0, "unmatched": 0}
    valid_ids = set(master["player_id"].astype(str))

    for p in auction_players:
        aid = str(p["id"])
        if aid in CURATED_NAME_OVERRIDES and CURATED_NAME_OVERRIDES[aid] in valid_ids:
            mapped[aid] = {"playerId": CURATED_NAME_OVERRIDES[aid], "method": "curated"}
            stats["curated"] += 1
            continue

        n = norm_name(p["name"])
        exact_hits = by_exact.get(n, [])
        if len(exact_hits) == 1:
            mapped[aid] = {"playerId": exact_hits[0], "method": "exact"}
            stats["exact"] += 1
            continue

        parts = n.split()
        init_key = f"{parts[0][0]} {parts[-1]}" if len(parts) >= 2 else n
        init_hits = by_init_surname.get(init_key, [])
        if len(init_hits) == 1:
            mapped[aid] = {"playerId": init_hits[0], "method": "initial_surname"}
            stats["initialSurname"] += 1
            continue

        stats["unmatched"] += 1

    stats["matchedTotal"] = stats["exact"] + stats["initialSurname"] + stats["curated"]
    stats["coveragePct"] = round(100.0 * stats["matchedTotal"] / max(1, stats["total"]), 2)
    return mapped, stats


def build_calibrated_ratings() -> dict:
    master = pd.read_csv(ROOT / "datasets" / "player_master.csv")
    seasons = pd.read_csv(ROOT / "datasets" / "player_seasons.csv")
    snap = json.loads((REPO_ROOT / "data" / "auction-snapshot.json").read_text(encoding="utf-8"))
    auction_players = snap.get("players", [])

    rec = (
        seasons[seasons["year"] >= 2024]
        .groupby("player_id")
        .agg(
            rec_matches=("matches", "sum"),
            rec_bat=("bat_impact", "sum"),
            rec_bowl=("bowl_impact", "sum"),
            rec_field=("field_impact", "sum"),
            rec_runs=("runs", "sum"),
            rec_bf=("balls_faced", "sum"),
            rec_wkts=("wickets", "sum"),
            rec_bb=("balls_bowled", "sum"),
        )
        .reindex(master["player_id"])
        .fillna(0)
        .reset_index()
    )

    df = master.merge(rec, on="player_id", how="left")
    df["empirical_role"] = df.apply(infer_empirical_role, axis=1)

    k_hist = 25.0
    df["bat_pm_shrunk"] = df["bat_impact"] / (df["matches"] + k_hist)
    df["bowl_pm_shrunk"] = df["bowl_impact"] / (df["matches"] + k_hist)
    df["field_pm_shrunk"] = df["field_impact"] / (df["matches"] + k_hist)

    bat_pool = df.loc[df["balls_faced"] >= 250, "bat_pm_shrunk"]
    bowl_pool = df.loc[df["balls_bowled"] >= 250, "bowl_pm_shrunk"]
    bat_mu, bat_sd = float(bat_pool.mean()), max(1e-6, float(bat_pool.std()))
    bowl_mu, bowl_sd = float(bowl_pool.mean()), max(1e-6, float(bowl_pool.std()))

    df["bat_z"] = np.where(df["balls_faced"] >= 30, (df["bat_pm_shrunk"] - bat_mu) / bat_sd, -1.5)
    df["bowl_z"] = np.where(df["balls_bowled"] >= 30, (df["bowl_pm_shrunk"] - bowl_mu) / bowl_sd, -1.5)
    df["batting_score"] = np.round(z_to_100(df["bat_z"]), 2)
    df["bowling_score"] = np.round(z_to_100(df["bowl_z"]), 2)
    df["fielding_score"] = np.round(np.clip(45.0 + 18.0 * df["field_pm_shrunk"], 0.0, 100.0), 2)

    primary_z = np.maximum(df["bat_z"], df["bowl_z"])
    secondary_z = np.minimum(df["bat_z"], df["bowl_z"])
    dual_bonus = np.maximum(0.0, secondary_z + 0.5) * 0.32
    longevity_bonus = np.minimum(0.45, 0.12 * np.log1p(df["matches"] / 15.0))
    sample_conf = df["matches"] / (df["matches"] + 18.0)
    df["hist_composite_z"] = (primary_z + dual_bonus) * sample_conf + longevity_bonus + 0.08 * df["field_pm_shrunk"]
    df["calibrated_historical_rating"] = np.round(df["hist_composite_z"].rank(pct=True) * 100, 2)

    k_rec = 20.0
    rec_bat_pm = df["rec_bat"] / (df["rec_matches"] + k_rec)
    rec_bowl_pm = df["rec_bowl"] / (df["rec_matches"] + k_rec)
    rec_bat_z = np.where(df["rec_bf"] >= 24, (rec_bat_pm - bat_mu) / bat_sd, -1.5)
    rec_bowl_z = np.where(df["rec_bb"] >= 24, (rec_bowl_pm - bowl_mu) / bowl_sd, -1.5)
    rec_primary = np.maximum(rec_bat_z, rec_bowl_z)
    rec_secondary = np.minimum(rec_bat_z, rec_bowl_z)
    rec_conf = df["rec_matches"] / (df["rec_matches"] + 12.0)
    df["recent_z"] = (rec_primary + np.maximum(0.0, rec_secondary + 0.5) * 0.30) * rec_conf

    recency_penalty = np.where(df["last_year"] >= 2025, 0.0, np.where(df["last_year"] == 2024, -0.35, -1.5))
    df["auction_composite_z"] = 0.55 * df["hist_composite_z"] + 0.45 * df["recent_z"] + recency_penalty
    df["calibrated_auction_rating"] = np.round(df["auction_composite_z"].rank(pct=True) * 100, 2)

    mapped, mapping_stats = map_auction_catalogue(master, auction_players)
    reverse_map: dict[str, list[str]] = {}
    for aid, info in mapped.items():
        reverse_map.setdefault(info["playerId"], []).append(aid)

    df = df.sort_values("hist_composite_z", ascending=False).reset_index(drop=True)
    df["calibrated_historical_rank"] = np.arange(1, len(df) + 1)

    records = []
    for _, row in df.iterrows():
        pid = str(row["player_id"])
        matches = int(row["matches"])
        rec_matches = int(row["rec_matches"])
        confidence = "high" if matches >= 40 and rec_matches >= 10 else "medium" if matches >= 15 else "low"
        records.append(
            {
                "playerId": pid,
                "name": str(row["name"]),
                "auctionPlayerIds": reverse_map.get(pid, []),
                "empiricalRole": str(row["empirical_role"]),
                "matches": matches,
                "seasons": int(row["seasons"]),
                "firstYear": int(row["first_year"]),
                "lastYear": int(row["last_year"]),
                "runs": int(row["runs"]),
                "wickets": int(row["wickets"]),
                "battingAverage": None if pd.isna(row["batting_average"]) else round(float(row["batting_average"]), 2),
                "battingStrikeRate": None if pd.isna(row["batting_strike_rate"]) else round(float(row["batting_strike_rate"]), 2),
                "bowlingEconomy": None if pd.isna(row["bowling_economy"]) else round(float(row["bowling_economy"]), 2),
                "recentMatches2024_2026": rec_matches,
                "recentRuns2024_2026": int(row["rec_runs"]),
                "recentWickets2024_2026": int(row["rec_wkts"]),
                "battingScore": float(row["batting_score"]),
                "bowlingScore": float(row["bowling_score"]),
                "fieldingScore": float(row["fielding_score"]),
                "calibratedHistoricalRank": int(row["calibrated_historical_rank"]),
                "calibratedHistoricalRating": float(row["calibrated_historical_rating"]),
                "calibratedAuctionRating": float(row["calibrated_auction_rating"]),
                "v1OverallRank": int(row["overall_rank"]),
                "v1OverallRating": round(float(row["overall_rating"]), 2),
                "v1ForecastRating": None if pd.isna(row["forecast_rating"]) else round(float(row["forecast_rating"]), 2),
                "confidence": confidence,
            }
        )

    return {
        "version": "v1.1-experimental",
        "disclaimer": "Experimental research ratings only. Not used in live production scoring unless explicitly enabled.",
        "mappingStats": mapping_stats,
        "players": records,
    }


def main() -> None:
    payload = build_calibrated_ratings()
    out_path = ROOT / "ratings" / "experimental_player_ratings_v1.json"
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Wrote {out_path} ({len(payload['players'])} players, mapping: {payload['mappingStats']})")


if __name__ == "__main__":
    main()
