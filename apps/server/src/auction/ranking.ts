import type { PerformanceEvidenceProvider } from "../auction-intelligence/decision.js";
import type { Franchise, LeaderboardEntry, Purchase, RoleCounts } from "../types.js";

type RoleKey = keyof RoleCounts;

export function normalizeRole(role = ""): RoleKey {
  const value = role.toLowerCase();
  if (value.includes("wicket") || value.includes("keeper") || value === "wk") return "wk";
  if (value.includes("all") || value === "ar") return "ar";
  if (value.includes("bowl")) return "bowl";
  return "bat";
}

/** Provisional catalogue-only experience proxy, or confidence-weighted verified evidence when available. */
function playerImpactScore(player: Purchase, evidenceProvider?: PerformanceEvidenceProvider): number {
  const ev = evidenceProvider?.evaluate(player.playerId);
  if (ev && ev.status === "verified") {
    const confidence = Math.max(0, Math.min(1, 1 - ev.uncertainty));
    return 10 + (0.5 + confidence * (ev.score - 0.5)) * 16;
  }
  return 12 + (player.isCapped ? 5 : 1.5) + (player.auctionSet.toLowerCase().includes("marquee") ? 4 : 0);
}

const roles: RoleKey[] = ["wk", "bat", "ar", "bowl"];
const quotas = [1, 3, 2, 3];
type Candidate = { players: Purchase[]; overseas: number; counts: number[]; score: number };
const covered = (c: Candidate) => c.counts.reduce((sum, count) => sum + count, 0);

/** Bounded deterministic DP: legacy maximizes size/coverage/quality; championship maximizes its weighted coverage objective.
 * Clipped role counts keep the state space independent of squad size.
 */
export function selectBestPlayingXI(squad: Purchase[], maxOverseas = 4, evidenceProvider?: PerformanceEvidenceProvider, options?: { maxPlayers: number; quotas: number[]; scorePlayer: (player: Purchase) => number; maximizeWeightedCoverage?: boolean }): Purchase[] {
  const limit = options?.maxPlayers ?? 11;
  const roleLimits = options?.quotas ?? quotas;
  const cap = Math.max(0, Math.min(4, Math.floor(maxOverseas)));
  const unique = [...new Map(squad.map(p => [p.playerId, p])).values()].sort((a, b) => a.playerId.localeCompare(b.playerId));
  const initial: Candidate = { players: [], overseas: 0, counts: [0, 0, 0, 0], score: 0 };
  const key = (c: Candidate) => [c.players.length, c.overseas, ...c.counts].join(":");
  const states = new Map<string, Candidate>([[key(initial), initial]]);
  for (const player of unique) {
    const role = roles.indexOf(normalizeRole(player.role));
    // The player score is independent of the candidate XI. Evaluate once per player.
    const impact = options ? options.scorePlayer(player) : playerImpactScore(player, evidenceProvider);
    for (const candidate of [...states.values()]) {
      if (candidate.players.length >= limit || (player.isOverseas && candidate.overseas >= cap)) continue;
      const counts = [...candidate.counts];
      counts[role] = Math.min(roleLimits[role], counts[role] + 1);
      const next: Candidate = { players: [...candidate.players, player], overseas: candidate.overseas + Number(Boolean(player.isOverseas)), counts, score: candidate.score + impact };
      const old = states.get(key(next));
      if (!old || next.score > old.score) states.set(key(next), next);
    }
  }
  let best = initial;
  for (const c of states.values()) {
    // Championship points use quality sum multiplied by clipped role coverage.
    // Maximize that actual objective; retain size/coverage/quality as deterministic
    // secondary criteria and preserve the legacy selector when not requested.
    if(options?.maximizeWeightedCoverage){
      const delta=c.score*covered(c)-best.score*covered(best);
      if(delta>1e-12){best=c;continue;}
      if(delta< -1e-12)continue;
    }
    if (c.players.length > best.players.length ||
        (c.players.length === best.players.length && (covered(c) > covered(best) ||
          (covered(c) === covered(best) && c.score > best.score)))) best = c;
  }
  return best.players;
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

function scoreStarXI(bestXI: Purchase[], squad: Purchase[], evidenceProvider?: PerformanceEvidenceProvider): number {
  if (!bestXI.length) return 0;
  const xiCompleteness = (bestXI.length / 11) * 14;
  const avgImpact = bestXI.reduce((sum, p) => sum + playerImpactScore(p, evidenceProvider), 0) / bestXI.length;
  const qualityPts = Math.min(12, (avgImpact / 22) * 12);
  const cappedCount = squad.filter((p) => p.isCapped).length;
  const experiencePts = Math.min(4, (cappedCount / 10) * 4);
  return Math.round((xiCompleteness + qualityPts + experiencePts) * 10) / 10;
}

function scoreEfficiency(spentLakh: number, startingPurseLakh: number, playersCount: number): number {
  if (!playersCount || startingPurseLakh <= 0) return 0;
  const remainingRatio = Math.max(0, Math.min(1, 1 - spentLakh / startingPurseLakh));
  const squadFactor = Math.min(1, playersCount / 15);
  return Math.round(squadFactor * (5 + remainingRatio * 10) * 10) / 10;
}

export function gradeForScore(score: number): LeaderboardEntry["grade"] {
  if (score >= 85) return "S";
  if (score >= 72) return "A";
  if (score >= 58) return "B";
  if (score >= 42) return "C";
  return "D";
}

/** Ranks all franchises after an auction completes or ends. */
export function rankFranchises(teams: Franchise[], startingPurseLakh: number, evidenceProvider?: PerformanceEvidenceProvider): LeaderboardEntry[] {
  const entries = teams.map((team) => {
    const counts: RoleCounts = { wk: 0, bat: 0, ar: 0, bowl: 0 };
    for (const player of team.squad) counts[normalizeRole(player.role)] += 1;
    const overseasCount = team.squad.filter((p) => p.isOverseas).length;
    const bestXI = selectBestPlayingXI(team.squad, team.maxOverseasPlayers, evidenceProvider);
    const mvpSigning = [...team.squad].sort((a, b) => playerImpactScore(b, evidenceProvider) - playerImpactScore(a, evidenceProvider) || a.playerId.localeCompare(b.playerId))[0] || null;

    const depth = scoreDepth(team.squad.length, overseasCount, team.maxOverseasPlayers);
    const balance = scoreBalance(counts);
    const starXI = scoreStarXI(bestXI, team.squad, evidenceProvider);
    const efficiency = scoreEfficiency(team.spentLakh, Math.max(0, startingPurseLakh + (team.purseAdjustmentLakh ?? 0)), team.squad.length);
    const totalScore = Math.round((depth + balance + starXI + efficiency) * 10) / 10;

    const strengths: string[] = [];
    const gaps: string[] = [];
    const xiRoles = roles.map(role => bestXI.filter(player => normalizeRole(player.role) === role).length);
    const missingRoles = roles.filter((_, i) => xiRoles[i] < quotas[i]);
    if (bestXI.length === 11 && missingRoles.length === 0) strengths.push("Full role-balanced 11-player match XI ready");
    if (missingRoles.length) gaps.push("XI role shortages: " + missingRoles.join(", "));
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
    a.teamCode.localeCompare(b.teamCode),
  );
  return entries.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}
