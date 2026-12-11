#!/usr/bin/env python3
"""Offline, experimental run-chase probability benchmark; not a player-rating release.

Stdlib only. Reads canonical Cricsheet men's JSON ZIP without extracting it.
Train on completed ordinary 20-over chases before a fixed cutoff; evaluate later
matches with equal match weights. Binned probabilities are not yet monotone or
calibrated enough for delivery attribution. Never use this report as live WPA.
"""
import argparse
from collections import Counter, defaultdict
from datetime import date
import hashlib
import json
import math
from pathlib import Path
import re
import statistics
import zipfile

MODEL_VERSION = "chase-probability-benchmark-v1"
LEVELS = ("constant", "balls_rate", "wickets", "competition", "competition_era")
ALPHA = (30, 40, 100, 100)


def iso_day(value):
    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
        raise ValueError("Invalid ISO date")
    return value


def buckets(league, day, balls, needed, wickets):
    if not (1 <= balls <= 120 and needed >= 1 and 1 <= wickets <= 10):
        raise ValueError("Invalid nonterminal chase state")
    base = ((balls - 1) // 12, min(24, (6 * needed) // balls))
    state = (*base, (wickets - 1) // 2)
    return base, state, (*state, league), (*state, league, int(day[:4]) // 4 * 4)


def split_for(day, train_through, validation_through):
    return 0 if day <= train_through else 1 if day <= validation_through else 2


def chase(match):
    info = match["info"]
    all_innings = match.get("innings", [])
    innings = [i for i in all_innings if not i.get("super_over")]
    outcome = info.get("outcome", {})
    if (len(innings) != 2 or outcome.get("method") or outcome.get("result")
            or outcome.get("winner") not in info.get("teams", [])
            or any(i.get("super_over") for i in all_innings)):
        return "nonstandard_or_undecided_outcome", None
    target = innings[1].get("target", {})
    if (target.get("overs") != 20 or type(target.get("runs")) is not int
            or target["runs"] <= 0 or any(i.get("penalty_runs") for i in innings)):
        return "target_or_penalty", None
    first = sum(d["runs"]["total"] for o in innings[0].get("overs", [])
                for d in o["deliveries"])
    if target["runs"] != first + 1:
        return "target_mismatch", None
    states = []
    for k, inning in enumerate(innings):
        balls = score = wickets = 0
        for over in inning.get("overs", []):
            for delivery in over["deliveries"]:
                if balls >= 120 or wickets >= 10 or (k == 1 and score >= target["runs"]):
                    return "incomplete_or_invalid_innings", None
                extras = delivery.get("extras", {})
                runs = delivery["runs"]["total"]
                if type(runs) is not int or runs < 0:
                    raise ValueError("Invalid delivery runs")
                if k == 1:
                    states.append((120 - balls, target["runs"] - score, 10 - wickets))
                score += runs
                wickets += sum(w["kind"] not in ("retired hurt", "retired not out")
                               for w in delivery.get("wickets", []))
                if not extras.get("wides", 0) and not extras.get("noballs", 0):
                    balls += 1
        if wickets > 10 or not (balls == 120 or wickets == 10
                               or (k == 1 and score >= target["runs"])):
            return "incomplete_or_invalid_innings", None
    won = int(outcome["winner"] == innings[1]["team"])
    if bool(score >= target["runs"]) != bool(won):
        return "outcome_score_conflict", None
    if not states:
        return "incomplete_or_invalid_innings", None
    return None, (won, states)


def read_archive(path, train_through, validation_through, as_of):
    counts, exclusions, competitions = Counter(), Counter(), Counter()
    ipl_players, t20_players = set(), set()
    rows, days, seen = [], [], set()
    with zipfile.ZipFile(path) as archive:
        for item in archive.infolist():
            if not re.fullmatch(r"[0-9]+\.json", item.filename):
                if item.filename.endswith(".json"):
                    raise ValueError("Noncanonical match JSON path: " + item.filename)
                continue
            match_id = int(item.filename[:-5])
            if match_id in seen:
                raise ValueError("Duplicate canonical match ID: " + str(match_id))
            seen.add(match_id)
            counts["json"] += 1
            match = json.loads(archive.read(item))
            info = match["info"]
            if info.get("gender") != "male" or info.get("match_type") != "T20":
                exclusions["not_male_t20"] += 1
                continue
            if info.get("overs") != 20 or info.get("balls_per_over") != 6:
                exclusions["nonstandard_format"] += 1
                continue
            day = iso_day(info["dates"][0])
            if day > as_of:
                exclusions["after_as_of"] += 1
                continue
            counts["standard_t20"] += 1
            league = ("T20I" if info.get("team_type") == "international"
                      else info.get("event", {}).get("name"))
            if not league:
                exclusions["missing_competition"] += 1
                continue
            competitions[league] += 1
            days.append(day)
            registry = info.get("registry", {}).get("people", {})
            for roster in info.get("players", {}).values():
                for player in roster:
                    rid = registry.get(player)
                    if rid:
                        t20_players.add(rid)
                        if league == "Indian Premier League":
                            ipl_players.add(rid)
            reason, extracted = chase(match)
            if reason:
                exclusions[reason] += 1
                continue
            won, states = extracted
            counts["chase_eligible"] += 1
            rows.append((match_id, day, league, won,
                         split_for(day, train_through, validation_through), states))
    if not rows or not days:
        raise ValueError("No eligible matches")
    return rows, {
        "counts": dict(counts), "exclusions": dict(exclusions),
        "competition_counts": dict(sorted(competitions.items())),
        "first_date": min(days), "last_date": max(days),
        "ipl_roster_registry_ids": len(ipl_players),
        "standard_t20_roster_registry_ids": len(t20_players),
    }


def fit(rows):
    tables = [defaultdict(lambda: [0, 0]) for _ in ALPHA]
    wins = matches = 0
    for _, day, league, won, split, states in rows:
        if split != 0:
            continue
        matches += 1
        wins += won
        seen = [set() for _ in ALPHA]
        for state in states:
            for i, key in enumerate(buckets(league, day, *state)):
                seen[i].add(key)
        for i, keys in enumerate(seen):
            for key in keys:
                cell = tables[i][key]
                cell[0] += 1
                cell[1] += won
    if not matches or not 0 < wins < matches:
        raise ValueError("Training requires both outcomes")
    return wins / matches, tables, matches


def predict(model, league, day, state):
    prior, tables, _ = model
    q = prior
    probs = [q]
    for i, key in enumerate(buckets(league, day, *state)):
        n, wins = tables[i].get(key, (0, 0))
        q = (wins + ALPHA[i] * q) / (n + ALPHA[i])
        probs.append(q)
    return probs


def evaluate(rows, model, split):
    sums = [[0.0, 0.0] for _ in LEVELS]
    calibration = [[[0.0, 0.0, 0.0] for _ in range(10)] for _ in LEVELS]
    matches = states_count = 0
    deltas = []
    for _, day, league, won, group, states in rows:
        if group != split:
            continue
        unique = tuple(dict.fromkeys(states))
        weight = 1 / len(unique)
        match_brier = [0.0] * len(LEVELS)
        for state in unique:
            for i, q in enumerate(predict(model, league, day, state)):
                q = min(1 - 1e-9, max(1e-9, q))
                loss = (q - won) ** 2 * weight
                match_brier[i] += loss
                sums[i][0] += loss
                sums[i][1] += (-math.log(q) if won else -math.log1p(-q)) * weight
                cell = calibration[i][min(9, int(q * 10))]
                cell[0] += weight
                cell[1] += q * weight
                cell[2] += won * weight
        deltas.append(match_brier[1] - match_brier[3])
        matches += 1
        states_count += len(unique)
    if not matches:
        raise ValueError("Empty evaluation partition")
    metrics = {}
    for i, level in enumerate(LEVELS):
        metrics[level] = {
            "brier": sums[i][0] / matches,
            "log_loss": sums[i][1] / matches,
            "ece": sum(abs(c[1] - c[2]) for c in calibration[i]) / matches,
        }
    delta = statistics.mean(deltas)
    half = 1.96 * statistics.stdev(deltas) / math.sqrt(matches) if matches > 1 else None
    return {
        "matches": matches, "distinct_pre_delivery_states": states_count,
        "metrics": metrics,
        "paired_brier_improvement_competition_vs_balls_rate": delta,
        "approximate_match_level_normal_95pct_interval": [delta - half, delta + half]
        if half is not None else None,
    }


def rate_monotonicity(rows, model):
    """Screen only adjacent supported competition cells; not an exhaustive proof."""
    _, tables, _ = model
    leagues = sorted({r[2] for r in rows if r[4] == 2})
    comparisons = violations = 0
    largest = 0.0
    for league in leagues:
        for balls in range(6, 120, 12):
            for wickets in (2, 4, 6, 8, 10):
                previous = None
                for rate in range(1, 25):
                    needed = max(1, math.ceil(rate * balls / 6))
                    state = (balls, needed, wickets)
                    key = buckets(league, "2025-06-01", *state)[2]
                    if tables[2].get(key, (0, 0))[0] < 10:
                        previous = None
                        continue
                    q = predict(model, league, "2025-06-01", state)[3]
                    if previous is not None:
                        comparisons += 1
                        if q > previous + 1e-12:
                            violations += 1
                            largest = max(largest, q - previous)
                    previous = q
    return {
        "supported_adjacent_comparisons": comparisons, "violations": violations,
        "largest_reversal": largest,
        "scope": "competition level, fixed balls and wickets, >=10 training matches per cell",
    }


def self_test():
    s = (12, 20, 3)
    train = [(1, "2023-01-01", "IPL", 1, 0, [s, s]),
             (2, "2023-01-02", "IPL", 0, 0, [s])]
    future = (3, "2025-01-01", "IPL", 1, 2, [s])
    m = fit(train + [future])
    assert m[0] == 0.5 and m[2] == 2
    assert m[1][0][buckets("IPL", "2023-01-01", *s)[0]] == [2, 1]
    assert predict(m, "IPL", "2025-01-01", s) == [0.5] * len(LEVELS)
    assert evaluate(train + [future], m, 2)["metrics"]["competition"]["brier"] == 0.25
    assert split_for("2024-12-31", "2023-12-31", "2024-12-31") == 1
    assert chase({"info": {"teams": ["A", "B"], "outcome": {"result": "tie"}}})[1] is None
    try:
        buckets("IPL", "2023-01-01", 0, 1, 1)
    except ValueError:
        pass
    else:
        raise AssertionError("Terminal state accepted")
    print("Synthetic chase benchmark self-checks passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--train-through", default="2023-12-31")
    parser.add_argument("--validation-through", default="2024-12-31")
    parser.add_argument("--as-of", default="2026-12-11")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    if not args.archive or not args.out:
        parser.error("--archive and --out required")
    train, val, cutoff = map(iso_day, (args.train_through, args.validation_through, args.as_of))
    if not train < val < cutoff:
        parser.error("Require train-through < validation-through < as-of")
    with args.archive.open("rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()
    rows, audit = read_archive(args.archive, train, val, cutoff)
    model = fit(rows)
    report = {
        "status": "experimental_not_for_production", "model_version": MODEL_VERSION,
        "archive_sha256": digest, "source": "https://cricsheet.org/downloads/",
        "license": "ODC-By 1.0", "license_url": "https://cricsheet.org/licensing/",
        "split": {"train_through": train, "validation_through": val, "as_of": cutoff},
        "policy": {"levels": LEVELS, "smoothing": ALPHA, "match_balanced_metrics": True},
        "audit": audit, "training_matches": model[2], "training_win_rate": model[0],
        "reference_cells": [len(t) for t in model[1]],
        "validation": evaluate(rows, model, 1), "holdout": evaluate(rows, model, 2),
        "rate_monotonicity": rate_monotonicity(rows, model),
        "limitations": [
            "One completed ordinary chase only; no first-innings WPA, DLS or super-over attribution.",
            "Historical partition has been inspected; later tuning requires a fresh untouched evaluation.",
            "Approximate paired interval ignores match/team dependence.",
            "Empirical probabilities can violate monotonicity; never use this model for live player scoring.",
            "Not an independent player-rating validation or a league-strength causal model.",
        ],
    }
    with args.archive.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise ValueError("Archive changed during evaluation")
    with args.out.open("x", encoding="utf-8") as f:
        json.dump(report, f, indent=2, sort_keys=True, allow_nan=False)
        f.write("\n")
    print(json.dumps(report, indent=2, sort_keys=True, allow_nan=False))


if __name__ == "__main__":
    main()
