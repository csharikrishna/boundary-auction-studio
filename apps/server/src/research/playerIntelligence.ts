import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { normalizeRole } from "../auction/ranking.js";
import type { Player, Purchase, RoleCounts } from "../types.js";

export interface ExperimentalPlayerRecord {
  playerId: string;
  name: string;
  auctionPlayerIds: string[];
  empiricalRole: "BAT" | "BOWL" | "AR" | "WK";
  matches: number;
  seasons: number;
  firstYear: number;
  lastYear: number;
  runs: number;
  wickets: number;
  battingAverage: number | null;
  battingStrikeRate: number | null;
  bowlingEconomy: number | null;
  recentMatches2024_2026: number;
  recentRuns2024_2026: number;
  recentWickets2024_2026: number;
  battingScore: number;
  bowlingScore: number;
  fieldingScore: number;
  calibratedHistoricalRank: number;
  calibratedHistoricalRating: number;
  calibratedAuctionRating: number;
  v1OverallRank: number;
  v1OverallRating: number;
  v1ForecastRating: number | null;
  confidence: "high" | "medium" | "low";
}

export interface ExperimentalRatingsDataset {
  version: string;
  disclaimer: string;
  mappingStats: {
    total: number;
    exact: number;
    initialSurname: number;
    curated: number;
    unmatched: number;
    matchedTotal: number;
    coveragePct: number;
  };
  players: ExperimentalPlayerRecord[];
}

export interface PriceRecommendation {
  minFairLakh: number;
  targetFairLakh: number;
  maxFairLakh: number;
  valueScore: number;
  verdict: "steal" | "fair" | "premium" | "unproven";
}

export interface SquadIntelligenceEvaluation {
  bestXI: Purchase[];
  xiAverageRating: number;
  xiRoleCounts: RoleCounts;
  squadValueForMoney: number;
  simulationReadinessScore: number;
}

const DEFAULT_RATINGS_PATH = fileURLToPath(
  new URL("../../../../research/ipl/ratings/experimental_player_ratings_v1.json", import.meta.url),
);

export class PlayerIntelligenceService {
  private readonly byHistoricalId = new Map<string, ExperimentalPlayerRecord>();
  private readonly byAuctionId = new Map<string, ExperimentalPlayerRecord>();
  private dataset: ExperimentalRatingsDataset | null = null;

  async load(filePath: string = DEFAULT_RATINGS_PATH): Promise<boolean> {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as ExperimentalRatingsDataset;
      this.dataset = parsed;
      this.byHistoricalId.clear();
      this.byAuctionId.clear();
      for (const rec of parsed.players || []) {
        this.byHistoricalId.set(rec.playerId, rec);
        for (const aid of rec.auctionPlayerIds || []) {
          this.byAuctionId.set(aid, rec);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  getSummary(): Omit<ExperimentalRatingsDataset, "players"> & { playerCount: number } | null {
    if (!this.dataset) return null;
    return {
      version: this.dataset.version,
      disclaimer: this.dataset.disclaimer,
      mappingStats: this.dataset.mappingStats,
      playerCount: this.dataset.players.length,
    };
  }

  getPlayerProfile(id: string): ExperimentalPlayerRecord | null {
    return this.byAuctionId.get(id) || this.byHistoricalId.get(id) || null;
  }

  comparePlayers(idA: string, idB: string) {
    const a = this.getPlayerProfile(idA);
    const b = this.getPlayerProfile(idB);
    if (!a || !b) return null;
    return {
      playerA: a,
      playerB: b,
      deltas: {
        calibratedHistoricalRating: Number((a.calibratedHistoricalRating - b.calibratedHistoricalRating).toFixed(2)),
        calibratedAuctionRating: Number((a.calibratedAuctionRating - b.calibratedAuctionRating).toFixed(2)),
        battingScore: Number((a.battingScore - b.battingScore).toFixed(2)),
        bowlingScore: Number((a.bowlingScore - b.bowlingScore).toFixed(2)),
        fieldingScore: Number((a.fieldingScore - b.fieldingScore).toFixed(2)),
        matches: a.matches - b.matches,
      },
    };
  }

  recommendAuctionPrice(player: Pick<Player, "id" | "basePrice" | "isCapped">, paidOrCurrentLakh?: number): PriceRecommendation {
    const intel = this.getPlayerProfile(player.id);
    if (!intel) {
      const target = Math.max(player.basePrice, player.isCapped ? 150 : 40);
      return {
        minFairLakh: player.basePrice,
        targetFairLakh: target,
        maxFairLakh: Math.round(target * 1.5),
        valueScore: 50,
        verdict: "unproven",
      };
    }

    const r = intel.calibratedAuctionRating;
    const confidenceFactor = intel.confidence === "high" ? 1.0 : intel.confidence === "medium" ? 0.85 : 0.7;
    // Exponential auction demand curve in IPL (0..100 rating -> 30L..1800L)
    const rawTarget = 30 + Math.pow(Math.max(0, r) / 100, 2.8) * 1650 * confidenceFactor;
    const targetFairLakh = Math.max(player.basePrice, Math.round(rawTarget / 25) * 25);
    const minFairLakh = Math.max(player.basePrice, Math.round((targetFairLakh * 0.72) / 25) * 25);
    const maxFairLakh = Math.max(targetFairLakh, Math.round((targetFairLakh * 1.32) / 25) * 25);

    const refPrice = paidOrCurrentLakh ?? targetFairLakh;
    const ratio = targetFairLakh / Math.max(20, refPrice);
    const valueScore = Math.max(0, Math.min(100, Math.round(ratio * 55)));
    const verdict: PriceRecommendation["verdict"] =
      refPrice <= minFairLakh ? "steal" : refPrice <= maxFairLakh ? "fair" : "premium";

    return { minFairLakh, targetFairLakh, maxFairLakh, valueScore, verdict };
  }

  suggestAiBidDecision(
    player: Pick<Player, "id" | "basePrice" | "isCapped" | "role">,
    currentBidLakh: number,
    teamPurseLakh: number,
    squadCount: number,
    maxSquadSize: number,
  ) {
    const rec = this.recommendAuctionPrice(player, currentBidLakh);
    const slotsRemaining = Math.max(1, maxSquadSize - squadCount);
    const reserveLakh = Math.max(0, (slotsRemaining - 1) * 30);
    const maxAffordable = Math.max(0, teamPurseLakh - reserveLakh);
    const cap = Math.min(rec.maxFairLakh, maxAffordable);
    return {
      shouldBid: currentBidLakh <= cap,
      maxRecommendedLakh: cap,
      recommendation: rec,
    };
  }

  /**
   * Exact constrained Playing XI optimizer (branch-and-bound over <= 25 squad players)
   * maximizing calibrated auction rating subject to <= maxOverseas and core role balance.
   */
  evaluateSquad(squad: Purchase[], maxOverseas: number = 4): SquadIntelligenceEvaluation {
    if (!squad.length) {
      return {
        bestXI: [],
        xiAverageRating: 0,
        xiRoleCounts: { wk: 0, bat: 0, ar: 0, bowl: 0 },
        squadValueForMoney: 0,
        simulationReadinessScore: 0,
      };
    }

    const scoreFor = (p: Purchase): number => {
      const intel = this.getPlayerProfile(p.playerId);
      if (intel) return intel.calibratedAuctionRating;
      // Fallback for unmapped rookies/uncapped players
      return Math.min(60, 28 + Math.sqrt(Math.max(20, p.priceLakh)) * 1.1 + (p.isCapped ? 8 : 0));
    };

    const items = squad
      .map((p) => ({ purchase: p, score: scoreFor(p), roleKey: normalizeRole(p.role) }))
      .sort((a, b) => b.score - a.score);

    const targetSize = Math.min(11, items.length);
    const availCounts: RoleCounts = { wk: 0, bat: 0, ar: 0, bowl: 0 };
    for (const item of items) availCounts[item.roleKey] += 1;

    const minWk = targetSize >= 11 ? Math.min(1, availCounts.wk) : 0;
    const minBat = targetSize >= 11 ? Math.min(3, availCounts.bat) : 0;
    const minBowl = targetSize >= 11 ? Math.min(3, availCounts.bowl) : 0;

    // Prefix sum upper bound for fast branch-and-bound pruning
    let bestScore = -1;
    let bestIndices: number[] = [];

    const suffixMax = new Array<number>(items.length + 1).fill(0);
    for (let i = items.length - 1; i >= 0; i -= 1) {
      suffixMax[i] = suffixMax[i + 1] + items[i].score;
    }

    const current: number[] = [];
    const search = (idx: number, overseas: number, wk: number, bat: number, bowl: number, sumScore: number) => {
      const picked = current.length;
      const needed = targetSize - picked;
      if (needed === 0) {
        if (wk >= minWk && bat >= minBat && bowl >= minBowl && sumScore > bestScore) {
          bestScore = sumScore;
          bestIndices = [...current];
        }
        return;
      }
      if (idx + needed > items.length) return;

      // Optimistic upper bound using top `needed` remaining items
      let bound = sumScore;
      for (let k = 0; k < needed; k += 1) bound += items[idx + k].score;
      if (bound <= bestScore) return;

      const item = items[idx];
      // Branch 1: pick item[idx]
      if (!item.purchase.isOverseas || overseas < maxOverseas) {
        current.push(idx);
        search(
          idx + 1,
          overseas + (item.purchase.isOverseas ? 1 : 0),
          wk + (item.roleKey === "wk" ? 1 : 0),
          bat + (item.roleKey === "bat" ? 1 : 0),
          bowl + (item.roleKey === "bowl" ? 1 : 0),
          sumScore + item.score,
        );
        current.pop();
      }
      // Branch 2: skip item[idx]
      search(idx + 1, overseas, wk, bat, bowl, sumScore);
    };

    search(0, 0, 0, 0, 0, 0);

    // Fallback if strict role constraint couldn't be satisfied under overseas limit
    if (!bestIndices.length) {
      let os = 0;
      for (let i = 0; i < items.length && bestIndices.length < targetSize; i += 1) {
        if (items[i].purchase.isOverseas && os >= maxOverseas) continue;
        bestIndices.push(i);
        if (items[i].purchase.isOverseas) os += 1;
      }
    }

    const bestXI = bestIndices.map((i) => items[i].purchase);
    const xiRoleCounts: RoleCounts = { wk: 0, bat: 0, ar: 0, bowl: 0 };
    let xiSum = 0;
    for (const i of bestIndices) {
      xiRoleCounts[items[i].roleKey] += 1;
      xiSum += items[i].score;
    }

    const xiAverageRating = bestXI.length ? Number((xiSum / bestXI.length).toFixed(2)) : 0;
    const avgValue =
      squad.reduce((sum, p) => sum + this.recommendAuctionPrice(
        { id: p.playerId, basePrice: 20, isCapped: p.isCapped },
        p.priceLakh,
      ).valueScore, 0) / squad.length;

    const xiCompleteness = bestXI.length / 11;
    const simulationReadinessScore = Number((xiAverageRating * 0.75 * xiCompleteness + avgValue * 0.25).toFixed(2));

    return {
      bestXI,
      xiAverageRating,
      xiRoleCounts,
      squadValueForMoney: Number(avgValue.toFixed(2)),
      simulationReadinessScore,
    };
  }
}
