import type { Franchise, LeaderboardEntry, Purchase, RoleCounts } from "../types.js";

type RoleKey = keyof RoleCounts;

export function normalizeRole(role = ""): RoleKey {
  const value = role.toLowerCase();
  if (value.includes("wicket") || value.includes("keeper") || value === "wk") return "wk";
  if (value.includes("all") || value === "ar") return "ar";
  if (value.includes("bowl")) return "bowl";
  return "bat";
}

function playerImpactScore(player: Purchase): number {
  const baseWeight = Math.min(18, Math.sqrt(Math.max(20, player.priceLakh)) * 0.52);
  const cappedBonus = player.isCapped ? 5 : 1.5;
  const setBonus = player.auctionSet.toLowerCase().includes("marquee") ? 4 : 0;
  const demandBonus = Math.min(4, player.bidCount * 0.35);
  return baseWeight + cappedBonus + setBonus + demandBonus;
}

/** Selects the strongest 11-player Playing XI respecting the 4-overseas XI limit and core roles. */
export function selectBestPlayingXI(squad: Purchase[]): Purchase[] {
  if (!squad.length) return [];
  const ranked = squad.map(player=>({player,score:playerImpactScore(player)})).sort((a,b)=>b.score-a.score).map(x=>x.player);
  const selected: Purchase[] = [];
  const selectedIds = new Set<string>();
  let overseasInXI = 0;

  const tryAdd = (player: Purchase) => {
    if (selected.length >= 11 || selectedIds.has(player.playerId)) return false;
    if (player.isOverseas && overseasInXI >= 4) return false;
    selected.push(player);
    selectedIds.add(player.playerId);
    if (player.isOverseas) overseasInXI += 1;
    return true;
  };

  // Guarantee core role balance first (1 WK, 3 BAT, 2 AR, 3 BOWL)
  const quotas: Array<[RoleKey, number]> = [["wk", 1], ["bat", 3], ["ar", 2], ["bowl", 3]];
  for (const [roleKey, count] of quotas) {
    let added = 0;
    for (const player of ranked) {
      if (added >= count) break;
      if (normalizeRole(player.role) === roleKey && tryAdd(player)) added += 1;
    }
  }

  for (const player of ranked) {
    if (selected.length >= 11) break;
    tryAdd(player);
  }

  return selected;
}

function scoreDepth(playersCount: number, overseasCount: number, maxOverseas: number): number {
  if (playersCount === 0) return 0;
  const target = 18;
  const ratio = Math.min(1, playersCount / target);
  const fullBonus = playersCount >= 18 && playersCount <= 25 ? 2 : 0;
  const penalty = overseasCount > maxOverseas ? 6 : 0;
  return Math.max(0, Math.min(25, Math.round((ratio * 23 + fullBonus - penalty) * 10) / 10));
}

function scoreBalance(counts: RoleCounts): number {
  const wkPts = Math.min(8, (counts.wk / 2) * 8);
  const batPts = Math.min(8, (counts.bat / 5) * 8);
  const arPts = Math.min(7, (counts.ar / 4) * 7);
  const bowlPts = Math.min(7, (counts.bowl / 5) * 7);
  return Math.round((wkPts + batPts + arPts + bowlPts) * 10) / 10;
}

function scoreStarXI(bestXI: Purchase[], squad: Purchase[]): number {
  if (!bestXI.length) return 0;
  const xiCompleteness = (bestXI.length / 11) * 14;
  const avgImpact = bestXI.reduce((sum, p) => sum + playerImpactScore(p), 0) / bestXI.length;
  const qualityPts = Math.min(12, (avgImpact / 22) * 12);
  const cappedCount = squad.filter((p) => p.isCapped).length;
  const experiencePts = Math.min(4, (cappedCount / 10) * 4);
  return Math.round((xiCompleteness + qualityPts + experiencePts) * 10) / 10;
}

function scoreEfficiency(spentLakh: number, startingPurseLakh: number, playersCount: number): number {
  if (!playersCount || startingPurseLakh <= 0) return 0;
  const spentRatio = Math.max(0, spentLakh / startingPurseLakh);
  const utilization = spentRatio >= 0.72 && spentRatio <= 0.99 ? 10 : spentRatio >= 0.45 ? 7 : spentRatio * 10;
  const squadFactor = Math.min(1, playersCount / 15) * 5;
  return Math.round((utilization + squadFactor) * 10) / 10;
}

function gradeForScore(score: number): LeaderboardEntry["grade"] {
  if (score >= 85) return "S";
  if (score >= 72) return "A";
  if (score >= 58) return "B";
  if (score >= 42) return "C";
  return "D";
}

/** Ranks all franchises after an auction completes or ends. */
export function rankFranchises(teams: Franchise[], startingPurseLakh: number): LeaderboardEntry[] {
  const entries = teams.map((team) => {
    const counts: RoleCounts = { wk: 0, bat: 0, ar: 0, bowl: 0 };
    for (const player of team.squad) counts[normalizeRole(player.role)] += 1;
    const overseasCount = team.squad.filter((p) => p.isOverseas).length;
    const bestXI = selectBestPlayingXI(team.squad);
    const mvpSigning = [...team.squad].sort((a, b) => playerImpactScore(b) - playerImpactScore(a))[0] || null;

    const depth = scoreDepth(team.squad.length, overseasCount, team.maxOverseasPlayers);
    const balance = scoreBalance(counts);
    const starXI = scoreStarXI(bestXI, team.squad);
    const efficiency = scoreEfficiency(team.spentLakh, startingPurseLakh, team.squad.length);
    const totalScore = Math.round((depth + balance + starXI + efficiency) * 10) / 10;

    const strengths: string[] = [];
    const gaps: string[] = [];
    if (bestXI.length === 11) strengths.push("Full 11-player match XI ready");
    if (counts.wk >= 2 && counts.bowl >= 5) strengths.push("Strong keeper & bowling depth");
    if (counts.ar >= 4) strengths.push("Flexible all-rounder core");
    if (team.squad.length < 15) gaps.push(`Needs ${15 - team.squad.length}+ more squad signings`);
    if (counts.wk < 1) gaps.push("Missing a wicket-keeper");
    if (counts.bowl < 4) gaps.push("Light on specialist bowlers");

    return {
      rank: 0,
      teamCode: team.code,
      teamName: team.name,
      ownerName: team.ownerName || (team.isAiControlled ? "AI Manager" : "Unclaimed"),
      totalScore,
      grade: gradeForScore(totalScore),
      playersCount: team.squad.length,
      overseasCount,
      spentLakh: team.spentLakh,
      remainingLakh: team.purseLakh,
      roleCounts: counts,
      breakdown: { depth, balance, starXI, efficiency },
      bestXI,
      mvpSigning,
      strengths,
      gaps,
    };
  });

  entries.sort((a, b) =>
    b.totalScore - a.totalScore ||
    b.playersCount - a.playersCount ||
    b.spentLakh - a.spentLakh,
  );
  return entries.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}
