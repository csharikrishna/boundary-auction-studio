import assert from "node:assert/strict";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { DataRepository } from "../src/data/repository.js";
import { calculateChampionship } from "../src/auction/resultPolicy.js";
import type { PerformanceEvidenceProvider, PerformanceEvidenceResult } from "../src/auction-intelligence/decision.js";
import type { Purchase } from "../src/types.js";

const snapshot = await new DataRepository().load();
const settings = {
  bidTimerSeconds: 20, startingPurseLakh: 12000, bidIncrementLakh: 20,
  maxSquadSize: 25, maxOverseasPlayers: 8, auctionMode: "quick" as const,
  aiBotsEnabled: false,
};

function resultFor(evidence: PerformanceEvidenceResult) {
  const state = new AuctionEngine(snapshot).createRoom("GATE", { ...settings });
  state.currentPlayerIndex = state.queueLength - 1;
  const team = state.teams[0];
  team.squad = ["WK", "BAT", "BAT", "AR", "AR", "BOWL", "BOWL"].map((role, i) => ({
    playerId: "gate-" + i, playerName: "fixture-" + i, role, isOverseas: false,
    isCapped: true, auctionSet: "Marquee", priceLakh: 100, basePriceLakh: 100,
    teamCode: team.code,
  } as Purchase));
  team.spentLakh = 700;
  team.purseLakh = 11300;
  const provider: PerformanceEvidenceProvider = {
    sourceVersion: "fixture", evaluate: () => evidence,
  };
  return calculateChampionship(state, provider).leaderboard.find(row => row.teamCode === team.code)!;
}

const verified = (score: number, uncertainty = 0, sampleSize = 100): PerformanceEvidenceResult =>
  ({ status: "verified", score, uncertainty, sampleSize, provenance: "fixture" });

test("rating boundary applies uncertainty once and monotonically shrinks toward neutral", () => {
  const neutral = resultFor({ status: "unknown" });
  assert.equal(neutral.breakdown.starXI, 15);
  assert.equal(neutral.verifiedPlayers, 0);
  for (const score of [0.1, 0.9]) {
    const points = [0, 0.25, 0.5, 0.75, 1].map(u => {
      const row = resultFor(verified(score, u));
      assert.equal(row.verifiedPlayers, 7);
      const expected = Math.round(300 * (0.5 + (1 - u) * (score - 0.5))) / 10;
      assert.ok(Math.abs(row.breakdown.starXI - expected) <= 0.1 + 1e-10);
      assert.ok(row.totalScore >= 0 && row.totalScore <= 100);
      return row.breakdown.starXI;
    });
    assert.equal(points.at(-1), neutral.breakdown.starXI);
    for (let i = 1; i < points.length; i++) {
      assert.ok(Math.abs(points[i] - 15) <= Math.abs(points[i - 1] - 15));
    }
  }
});

test("malformed rating values fall back to unknown, not inflated quality", () => {
  const neutral = resultFor({ status: "unknown" });
  const invalid = [
    verified(NaN), verified(Infinity), verified(-0.01), verified(1.01),
    verified(0.9, NaN), verified(0.9, Infinity), verified(0.9, -0.01), verified(0.9, 1.01),
    verified(0.9, 0, 0), verified(0.9, 0, -1), verified(0.9, 0, 1.5),
    verified(0.9, 0, Infinity), verified(0.9, 0, Number.MAX_SAFE_INTEGER + 1),
  ];
  for (const evidence of invalid) {
    const row = resultFor(evidence);
    assert.equal(row.verifiedPlayers, 0);
    assert.deepEqual(row.breakdown, neutral.breakdown);
    assert.equal(row.totalScore, neutral.totalScore);
  }
});

test("documented baseline: unknown is an estimate, not a measured weak-player score", () => {
  const unknown = resultFor({ status: "unknown" });
  const weak = resultFor(verified(0.2));
  const strong = resultFor(verified(0.8));
  assert.ok(weak.breakdown.starXI < unknown.breakdown.starXI);
  assert.ok(unknown.breakdown.starXI < strong.breakdown.starXI);
  // This checks the existing policy, not resistance to strategic exploitation.
  // V3 must separately evaluate missingness and purse incentives on real data.
});
