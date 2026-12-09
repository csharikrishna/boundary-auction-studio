import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { AuctionEngine } from "../apps/server/src/auction/engine.js";
import { normalizeRole } from "../apps/server/src/auction/ranking.js";
import { SYSTEM_ACTOR } from "../apps/server/src/auction/actor.js";
import { decideIpl } from "../apps/server/src/auction/ai/ipl-adapter.js";
import { simulateStorageWarsAuction, type StorageLockerLot } from "../apps/server/src/auction-intelligence/storageWarsAdapter.js";
import {
  evaluateSuite,
  evolveMapElitesArchive,
  runSingleEpisode,
  type SimBidderSpec,
  type SimLotSpec,
  type SimulationAgentMode,
} from "../apps/server/src/auction-intelligence/simulation.js";
import type { AuctionSnapshot } from "../apps/server/src/types.js";

function makeTeams(count: number, target: number, totalSupply: number): SimBidderSpec[] {
  const fair = Math.min(target, Math.floor(totalSupply / count));
  const desired = {
    wk: Math.max(1, Math.round((fair * 2) / 18)),
    bat: Math.max(1, Math.round((fair * 6) / 18)),
    ar: Math.max(1, Math.round((fair * 4) / 18)),
    bowl: Math.max(1, Math.round((fair * 6) / 18)),
  };
  return Array.from({ length: count }, (_, i) => ({
    id: `T${i + 1}`,
    budget: 12000,
    maxSlots: 25,
    maxScarceSlots: 8,
    target: fair,
    needs: desired,
  }));
}

function toSimPool(snapshot: AuctionSnapshot, limit: number): SimLotSpec[] {
  return [...snapshot.players]
    .sort((a, b) => a.auctionIndex - b.auctionIndex)
    .slice(0, limit)
    .map((p) => ({
      id: p.id,
      category: normalizeRole(p.role),
      minimum: p.basePrice,
      scarceSlot: p.isOverseas,
      legacyIsCapped: p.isCapped,
      legacyIsMarquee: p.set.toLowerCase().includes("marquee"),
    }));
}

async function main() {
  const snapshot = JSON.parse(
    await readFile(new URL("../data/auction-snapshot.json", import.meta.url), "utf8"),
  ) as AuctionSnapshot;

  const quickPool = toSimPool(snapshot, 75);
  const miniPool = toSimPool(snapshot, 160);
  const megaPool = toSimPool(snapshot, 466);

  // 1. Offline MAP-Elites training verification
  const tQd0 = performance.now();
  const qdOut = evolveMapElitesArchive({
    iterations: 240,
    baseSeed: 10_000,
    pool: quickPool,
    teams: makeTeams(10, 7, 75),
  });
  console.log("MAP-Elites QD training:", JSON.stringify({
    iterations: 240,
    filledCells: qdOut.filledCells,
    meanFitness: Number(qdOut.meanFitness.toFixed(4)),
    elapsedMs: Math.round(performance.now() - tQd0),
  }));

  // 2. Compare all 5 modes across 200 held-out seeds each (= 1,000 Quick episodes)
  const heldOutQuickSeeds = Array.from({ length: 200 }, (_, i) => 50_000 + i * 17);
  const heldOutMiniSeeds = Array.from({ length: 40 }, (_, i) => 70_000 + i * 29);
  const heldOutMegaSeeds = Array.from({ length: 12 }, (_, i) => 90_000 + i * 41);

  const modes: SimulationAgentMode[] = [
    "legacy_22f4de2",
    "baseline_682be68",
    "fair_proportional",
    "adaptive_no_qd",
    "apb_qd_full",
  ];

  console.log("\n=== HELD-OUT QUICK MODE (75 players, 10 teams, 200 episodes x 5 = 1,000 total) ===");
  for (const mode of modes) {
    const res = evaluateSuite({
      seeds: heldOutQuickSeeds,
      mode,
      difficulty: "pro",
      pool: quickPool,
      teams: makeTeams(10, 7, 75),
    });
    console.log(JSON.stringify({
      mode: res.mode,
      violations: res.budgetViolations + res.capacityViolations + res.scarceViolations,
      roleCov: Number(res.meanRoleCoverage.toFixed(4)),
      completion: Number(res.meanTargetCompletion.toFixed(4)),
      util: Number(res.meanBudgetUtilization.toFixed(4)),
      avgMult: Number(res.meanPriceOverMinimum.toFixed(3)),
      qdCells: Number(res.occupiedQdCellsMean.toFixed(2)),
      dist: Number(res.meanPairwisePolicyDistance.toFixed(4)),
      score: Number(res.compositeScore.toFixed(4)),
      p95Ms: Number(res.p95DecisionMs.toFixed(4)),
    }));
  }

  console.log("\n=== HELD-OUT MINI MODE (160 players, 10 teams, 40 episodes each) ===");
  for (const mode of modes) {
    const res = evaluateSuite({
      seeds: heldOutMiniSeeds,
      mode,
      difficulty: "pro",
      pool: miniPool,
      teams: makeTeams(10, 16, 160),
    });
    console.log(JSON.stringify({
      mode: res.mode,
      violations: res.budgetViolations + res.capacityViolations + res.scarceViolations,
      roleCov: Number(res.meanRoleCoverage.toFixed(4)),
      completion: Number(res.meanTargetCompletion.toFixed(4)),
      util: Number(res.meanBudgetUtilization.toFixed(4)),
      avgMult: Number(res.meanPriceOverMinimum.toFixed(3)),
      qdCells: Number(res.occupiedQdCellsMean.toFixed(2)),
      score: Number(res.compositeScore.toFixed(4)),
      p95Ms: Number(res.p95DecisionMs.toFixed(4)),
    }));
  }

  console.log("\n=== HELD-OUT MEGA MODE & 15-TEAM EXPANSION BENCHMARK ===");
  for (const diff of ["beginner", "pro", "elite"] as const) {
    const res = evaluateSuite({
      seeds: heldOutMegaSeeds,
      mode: "apb_qd_full",
      difficulty: diff,
      pool: megaPool,
      teams: makeTeams(10, 18, 466),
    });
    console.log(JSON.stringify({
      difficulty: diff,
      teams: 10,
      violations: res.budgetViolations + res.capacityViolations + res.scarceViolations,
      roleCov: Number(res.meanRoleCoverage.toFixed(4)),
      completion: Number(res.meanTargetCompletion.toFixed(4)),
      util: Number(res.meanBudgetUtilization.toFixed(4)),
      score: Number(res.compositeScore.toFixed(4)),
      p95Ms: Number(res.p95DecisionMs.toFixed(4)),
      p99Ms: Number(res.p99DecisionMs.toFixed(4)),
    }));
  }

  const expansionRes = evaluateSuite({
    seeds: [101, 202, 303, 404, 505, 606],
    mode: "apb_qd_full",
    difficulty: "elite",
    pool: megaPool,
    teams: makeTeams(15, 18, 466),
  });
  console.log("15-team expansion Mega:", JSON.stringify({
    violations: expansionRes.budgetViolations + expansionRes.capacityViolations + expansionRes.scarceViolations,
    roleCov: Number(expansionRes.meanRoleCoverage.toFixed(4)),
    completion: Number(expansionRes.meanTargetCompletion.toFixed(4)),
    qdCells: Number(expansionRes.occupiedQdCellsMean.toFixed(2)),
    p95Ms: Number(expansionRes.p95DecisionMs.toFixed(4)),
  }));

  // 3. Live AuctionEngine Mega (466 players, 10 teams, 9 AI) decision latency & heap overhead
  const memBefore = process.memoryUsage().heapUsed;
  const engine = new AuctionEngine(snapshot);
  engine.createRoom("BENCH1", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "mega",
    bidIncrementMode: "ipl",
    aiBotsEnabled: true,
    aiDifficulty: "elite",
  });
  engine.joinRoom("BENCH1", { participantId: "h1", managerName: "Bench", teamCode: "CSK" });
  engine.start("BENCH1", SYSTEM_ACTOR);
  const saved = engine.exportRoomSnapshot("BENCH1")!;
  const roomState = saved.state;
  const queue = saved.queue!;
  const seed = saved.aiStrategySeed!;
  const liveTimes: number[] = [];
  for (let i = 0; i < 400; i += 1) {
    const now = roomState.currentAuction!.deadlineAt - 500;
    const t0 = performance.now();
    decideIpl(roomState, queue, [], seed, now);
    liveTimes.push(performance.now() - t0);
  }
  liveTimes.sort((a, b) => a - b);
  const memAfter = process.memoryUsage().heapUsed;
  console.log("\nLive IPL decideIpl benchmark (Mega 466 players, 9 AI rivals, 400 calls):", JSON.stringify({
    meanMs: Number((liveTimes.reduce((s, x) => s + x, 0) / liveTimes.length).toFixed(4)),
    p95Ms: Number(liveTimes[Math.floor(liveTimes.length * 0.95)].toFixed(4)),
    p99Ms: Number(liveTimes[Math.floor(liveTimes.length * 0.99)].toFixed(4)),
    heapDeltaKB: Math.round((memAfter - memBefore) / 1024),
  }));

  // 4. Storage Wars portability smoke benchmark
  const lockers: StorageLockerLot[] = Array.from({ length: 24 }, (_, idx) => ({
    id: `locker-${idx + 1}`,
    facility: idx % 2 === 0 ? "North Bay" : "Harbor Vault",
    teaserCategory: (["furniture", "tools", "electronics", "collectibles", "mixed"] as const)[idx % 5],
    reservePrice: 50 + (idx % 4) * 25,
    climateControlled: idx % 3 === 0,
    increment: 10,
  }));
  const sw = simulateStorageWarsAuction(
    777,
    lockers,
    Array.from({ length: 6 }, (_, i) => ({
      id: `Buyer-${i + 1}`,
      cashRemaining: 600,
      truckSlotsMax: 5,
      climateVaultMax: 2,
      desiredCategories: { furniture: 1, tools: 1, electronics: 1 },
      autonomous: true,
    })),
    "elite",
  );
  console.log("Storage Wars simulation:", JSON.stringify({
    sold: sw.sales.length,
    unsold: sw.unsoldCount,
    budgetViolations: sw.buyers.filter((b) => b.cashRemaining < 0).length,
    capacityViolations: sw.buyers.filter((b) => b.acquired.length > b.truckSlotsMax).length,
  }));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
