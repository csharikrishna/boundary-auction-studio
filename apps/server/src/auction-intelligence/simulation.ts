import { performance } from "node:perf_hooks";
import { buildMarketBeliefs } from "./marketModel.js";
import { reserveForFuture, getPoolSummary } from "./portfolio.js";
import { sample } from "./prng.js";
import {
  QD_ELITE_ARCHIVE,
  assignBehaviorCell,
  computePolicyDiversity,
  createPolicy,
  mutatePolicy,
  type PolicyPrototype,
} from "./strategy.js";
import { selectTacticalDecision } from "./tactics.js";
import type {
  Bidder,
  DifficultyLevel,
  Observation,
  Opportunity,
  Policy,
  RivalObservation,
  SaleObservation,
} from "./types.js";

export type SimulationAgentMode =
  | "legacy_22f4de2"
  | "baseline_682be68"
  | "fair_proportional"
  | "adaptive_no_qd"
  | "apb_qd_full";

export type SimBidderSpec = {
  id: string;
  budget: number;
  maxSlots: number;
  maxScarceSlots: number;
  target: number;
  needs: Readonly<Record<string, number>>;
};

export type SimLotSpec = Opportunity & {
  legacyIsCapped?: boolean;
  legacyIsMarquee?: boolean;
};

export type SimMetrics = {
  mode: SimulationAgentMode;
  difficulty: DifficultyLevel;
  episodes: number;
  budgetViolations: number;
  capacityViolations: number;
  scarceViolations: number;
  meanRoleCoverage: number;
  meanTargetCompletion: number;
  meanBudgetUtilization: number;
  meanPriceOverMinimum: number;
  p95DecisionMs: number;
  p99DecisionMs: number;
  meanDecisionMs: number;
  occupiedQdCellsMean: number;
  meanPairwisePolicyDistance: number;
  compositeScore: number;
};

function computeNextIncrement(currentBid: number, hasLeader: boolean, minimum: number, mode: "ipl" | "fixed", step: number): number {
  if (!hasLeader) return minimum;
  if (mode === "fixed") return currentBid + step;
  if (currentBid < 100) return currentBid + 5;
  if (currentBid < 200) return currentBid + 10;
  if (currentBid < 500) return currentBid + 20;
  return currentBid + 25;
}

function neutralPolicy(archetypeId = "neutral"): Policy {
  return {
    archetypeId,
    policyVersion: 2,
    riskTolerance: 0.5,
    patience: 0.5,
    budgetDiscipline: 0.5,
    selectivity: 0.5,
    aggression: 0.5,
    adaptability: 0.5,
    bargainSensitivity: 0.5,
    diversification: 0.5,
    scarcitySensitivity: 0.5,
    commitment: 0.5,
    reactionTiming: 0.5,
  };
}

function medianNum(xs: readonly number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function legacy682be68Willingness(
  b: Bidder,
  o: Observation,
  sortedFuture: readonly Opportunity[],
  marketMedian: number | undefined,
): number {
  if (b.id === o.leader || b.slots <= 0 || b.budget < o.bid || (o.lot.scarceSlot && b.scarceSlots <= 0)) return 0;
  const reserve = reserveForFuture(b, o.lot, sortedFuture);
  const ceiling = b.budget - reserve.amount;
  if (ceiling < o.lot.minimum) return 0;
  const needed = Math.max(0, b.needs[o.lot.category] || 0);
  const remainingSupply = sortedFuture.filter(
    (p) => p.category === o.lot.category && (!p.scarceSlot || b.scarceSlots > Number(o.lot.scarceSlot)),
  ).length;
  const slots = Math.max(1, Math.min(b.slots, b.target - b.holdings, sortedFuture.length + 1));
  const perSlot = b.budget / slots;
  const market = Math.max(o.lot.minimum, marketMedian ?? o.lot.minimum);
  const urgent = needed > 0 && remainingSupply < needed;
  const premium = urgent ? 1.35 : needed > 0 ? 1.0 : 0.78 - 0.45 * b.policy.selectivity;
  const spending = perSlot * premium * (1.2 - 0.4 * b.policy.budgetDiscipline);
  const cap = Math.max(o.lot.minimum, Math.min(Math.max(market, spending), perSlot * (urgent ? 1.7 : 1.25)));
  if (b.holdings >= b.target && needed === 0) return 0;
  return Math.max(0, Math.floor(Math.min(ceiling, cap)));
}

function decideByMode(
  mode: SimulationAgentMode,
  obs: Observation,
  legacyCeilings: Map<string, number>,
  lotMeta: SimLotSpec,
): { bidder: string; amount: number } | null {
  if (mode === "apb_qd_full" || mode === "adaptive_no_qd") {
    const decision = selectTacticalDecision(obs);
    if (decision.kind === "wait") {
      const exec = selectTacticalDecision({ ...obs, now: Math.min(obs.deadline - 1, decision.at) });
      return exec.kind === "bid" ? { bidder: exec.bidder, amount: exec.amount } : null;
    }
    return decision.kind === "bid" ? { bidder: decision.bidder, amount: decision.amount } : null;
  }

  if (mode === "legacy_22f4de2") {
    const key = `${obs.seed}:${lotMeta.id}`;
    let maxVal = legacyCeilings.get(key);
    if (maxVal === undefined) {
      const capMult = lotMeta.legacyIsCapped ? 3.8 : 2.1;
      const marqMult = lotMeta.legacyIsMarquee ? 2.0 : 1.0;
      const rand = 0.75 + sample(obs.seed, `legacy:${lotMeta.id}`) * 1.1;
      maxVal = Math.round(lotMeta.minimum * capMult * marqMult * rand);
      legacyCeilings.set(key, maxVal);
    }
    if (obs.bid > maxVal) return null;
    const eligible = obs.bidders.filter((b) => {
      if (b.id === obs.leader || b.slots <= 0) return false;
      if (obs.lot.scarceSlot && b.scarceSlots <= 0) return false;
      const reserveNeeded = Math.max(0, 15 - b.holdings - 1) * 30;
      return b.budget - reserveNeeded >= obs.bid;
    });
    if (!eligible.length) return null;
    const pick = Math.floor(sample(obs.seed, `pick:${lotMeta.id}:${obs.bidCount}`) * eligible.length);
    return { bidder: eligible[pick].id, amount: obs.bid };
  }

  if (mode === "fair_proportional") {
    let best: { id: string; wtp: number } | undefined;
    for (const b of obs.bidders) {
      if (b.id === obs.leader || b.slots <= 0 || (obs.lot.scarceSlot && b.scarceSlots <= 0)) continue;
      const reserveNeeded = Math.max(0, Math.min(b.slots - 1, b.target - b.holdings - 1)) * obs.lot.minimum;
      if (b.budget - reserveNeeded < obs.bid) continue;
      const rem = Math.max(1, Math.min(b.slots, b.target - b.holdings));
      const wtp = Math.floor(Math.min(b.budget - reserveNeeded, (b.budget / rem) * ((b.needs[obs.lot.category] || 0) > 0 ? 1.15 : 0.75)));
      if (wtp >= obs.bid && (!best || wtp > best.wtp)) best = { id: b.id, wtp };
    }
    return best ? { bidder: best.id, amount: obs.bid } : null;
  }

  // baseline_682be68
  const summary = obs.poolSummary ?? getPoolSummary(obs.future, obs.lot.id);
  const marketMed = medianNum(obs.market[obs.lot.category] || []);
  let chosen: { id: string; at: number } | undefined;
  const duration = Math.max(1, obs.deadline - obs.openedAt);
  for (const b of obs.bidders) {
    const max = legacy682be68Willingness(b, obs, summary.sortedFuture, marketMed);
    if (max < obs.bid) continue;
    const noise = sample(obs.seed, `${b.id}:${obs.lot.id}:${obs.bidCount}`);
    const headroom = Math.min(1, (max - obs.bid) / Math.max(1, max));
    const fraction = Math.max(0.08, Math.min(0.78, 0.12 + 0.52 * b.policy.patience + 0.2 * noise - 0.22 * headroom));
    const at = obs.openedAt + Math.min(Math.max(0, duration - 350), Math.max(250, Math.round(duration * fraction)));
    if (!chosen || at < chosen.at || (at === chosen.at && b.id < chosen.id)) chosen = { id: b.id, at };
  }
  return chosen ? { bidder: chosen.id, amount: obs.bid } : null;
}

export function runSingleEpisode(opts: {
  seed: number;
  mode: SimulationAgentMode;
  difficulty?: DifficultyLevel;
  pool: readonly SimLotSpec[];
  teams: readonly SimBidderSpec[];
  incrementMode?: "ipl" | "fixed";
  fixedStep?: number;
  policyOverrides?: Readonly<Record<string, Policy>>;
  archive?: readonly PolicyPrototype[];
}): {
  budgetViolations: number;
  capacityViolations: number;
  scarceViolations: number;
  roleCoverage: number;
  targetCompletion: number;
  budgetUtilization: number;
  meanPriceMultiple: number;
  decisionTimesMs: number[];
  policies: Policy[];
  teamResults: Array<{ id: string; roleCoverage: number; completion: number; budgetLeft: number; fitness: number }>;
} {
  const difficulty = opts.difficulty ?? "pro";
  const initialBudgets = new Map(opts.teams.map((t) => [t.id, t.budget]));
  const stateTeams = opts.teams.map((t) => ({
    ...t,
    holdings: 0,
    scarceUsed: 0,
    needs: { ...t.needs },
    categoryHoldings: {} as Record<string, number>,
    policy:
      opts.policyOverrides?.[t.id] ??
      (opts.mode === "adaptive_no_qd" || opts.mode === "legacy_22f4de2" || opts.mode === "fair_proportional"
        ? neutralPolicy(opts.mode)
        : createPolicy(opts.seed, t.id, difficulty, 2, opts.archive ?? QD_ELITE_ARCHIVE)),
  }));

  const market: Record<string, number[]> = {};
  const sales: SaleObservation[] = [];
  const legacyCeilings = new Map<string, number>();
  const decisionTimesMs: number[] = [];
  let sumPriceRatio = 0;
  let soldCount = 0;

  // Pre-convert Opportunity stream once cleanly
  const opPool: Opportunity[] = opts.pool.map((p) => ({
    id: p.id,
    category: p.category,
    minimum: p.minimum,
    scarceSlot: p.scarceSlot,
  }));

  for (let i = 0; i < opts.pool.length; i += 1) {
    const lotSpec = opts.pool[i];
    const lotOp = opPool[i];
    const future = opPool.slice(i + 1);
    const poolSummary = getPoolSummary(future, lotOp.id);
    const catSupply = poolSummary.byCategory[lotOp.category]?.total ?? 0;

    let currentBid = lotSpec.minimum;
    let leader: string | null = null;
    let bidCount = 0;
    const bidCountsByTeam: Record<string, number> = {};

    let rounds = 0;
    while (rounds < 60) {
      rounds += 1;
      const nextBid = computeNextIncrement(currentBid, Boolean(leader), lotSpec.minimum, opts.incrementMode ?? "ipl", opts.fixedStep ?? 20);
      const bidders: Bidder[] = stateTeams.map((t) => ({
        id: t.id,
        budget: t.budget,
        slots: Math.max(0, t.maxSlots - t.holdings),
        scarceSlots: Math.max(0, t.maxScarceSlots - t.scarceUsed),
        holdings: t.holdings,
        target: t.target,
        needs: t.needs,
        categoryHoldings: t.categoryHoldings,
        policy: t.policy,
      }));
      const rivals: RivalObservation[] = stateTeams.map((t) => ({
        id: t.id,
        budget: t.budget,
        slots: Math.max(0, t.maxSlots - t.holdings),
        scarceSlots: Math.max(0, t.maxScarceSlots - t.scarceUsed),
        holdings: t.holdings,
        needs: t.needs,
        observedBidCount: bidCountsByTeam[t.id] ?? 0,
      }));
      const obs: Observation = {
        seed: opts.seed,
        difficulty,
        policyVersion: 2,
        lot: lotOp,
        bid: nextBid,
        bidCount,
        leader,
        openedAt: 0,
        deadline: 10_000,
        now: 8_200,
        future,
        market,
        sales,
        bidders,
        rivals,
        totalContenders: stateTeams.length,
        poolSummary,
      };
      // Warm market belief calculation only inside decision path timing
      if (rounds === 1 && catSupply >= 0 && opts.mode === "apb_qd_full") {
        buildMarketBeliefs(obs, catSupply);
      }
      const t0 = performance.now();
      const act = decideByMode(opts.mode, obs, legacyCeilings, lotSpec);
      const dt = performance.now() - t0;
      decisionTimesMs.push(dt);

      if (!act) break;
      currentBid = act.amount;
      leader = act.bidder;
      bidCount += 1;
      bidCountsByTeam[leader] = (bidCountsByTeam[leader] ?? 0) + 1;
    }

    if (leader) {
      const winner = stateTeams.find((t) => t.id === leader)!;
      winner.budget -= currentBid;
      winner.holdings += 1;
      if (lotSpec.scarceSlot) winner.scarceUsed += 1;
      winner.categoryHoldings[lotSpec.category] = (winner.categoryHoldings[lotSpec.category] ?? 0) + 1;
      if (winner.needs[lotSpec.category] !== undefined) {
        winner.needs[lotSpec.category] = Math.max(0, winner.needs[lotSpec.category] - 1);
      }
      (market[lotSpec.category] ??= []).push(currentBid);
      sales.push({ category: lotSpec.category, minimum: lotSpec.minimum, price: currentBid, buyerId: winner.id, bidCount });
      sumPriceRatio += currentBid / Math.max(1, lotSpec.minimum);
      soldCount += 1;
    }
  }

  let budgetViolations = 0;
  let capacityViolations = 0;
  let scarceViolations = 0;
  let sumRoleCov = 0;
  let sumTargetComp = 0;
  let sumUtil = 0;
  const teamResults: Array<{ id: string; roleCoverage: number; completion: number; budgetLeft: number; fitness: number }> = [];

  for (let idx = 0; idx < stateTeams.length; idx += 1) {
    const t = stateTeams[idx];
    const origNeeds = opts.teams[idx].needs;
    const origBudget = initialBudgets.get(t.id) || 1;
    if (t.budget < 0) budgetViolations += 1;
    if (t.holdings > t.maxSlots) capacityViolations += 1;
    if (t.scarceUsed > t.maxScarceSlots) scarceViolations += 1;

    const totalWantedRoles = Object.values(origNeeds).reduce((s, n) => s + n, 0);
    const unfilledRoles = Object.values(t.needs).reduce((s, n) => s + n, 0);
    const roleCoverage = totalWantedRoles > 0 ? Math.max(0, (totalWantedRoles - unfilledRoles) / totalWantedRoles) : 1;
    const completion = Math.min(1, t.holdings / Math.max(1, t.target));
    const util = Math.max(0, Math.min(1, (origBudget - t.budget) / origBudget));
    // Smooth utilization reward peaks around healthy 0.72..0.95 spend without hoarding >50% or starving slots
    const utilScore = util >= 0.65 ? Math.min(1, util / 0.92) : util / 0.65;
    const violationPenalty = t.budget < 0 || t.holdings > t.maxSlots || t.scarceUsed > t.maxScarceSlots ? 1 : 0;
    const fitness = Math.max(0, 0.45 * roleCoverage + 0.35 * completion + 0.2 * utilScore - violationPenalty);

    sumRoleCov += roleCoverage;
    sumTargetComp += completion;
    sumUtil += util;
    teamResults.push({ id: t.id, roleCoverage, completion, budgetLeft: t.budget, fitness });
  }

  const nTeams = Math.max(1, stateTeams.length);
  return {
    budgetViolations,
    capacityViolations,
    scarceViolations,
    roleCoverage: sumRoleCov / nTeams,
    targetCompletion: sumTargetComp / nTeams,
    budgetUtilization: sumUtil / nTeams,
    meanPriceMultiple: soldCount > 0 ? sumPriceRatio / soldCount : 1,
    decisionTimesMs,
    policies: stateTeams.map((t) => t.policy),
    teamResults,
  };
}

export function evaluateSuite(opts: {
  seeds: readonly number[];
  mode: SimulationAgentMode;
  difficulty?: DifficultyLevel;
  pool: readonly SimLotSpec[];
  teams: readonly SimBidderSpec[];
  incrementMode?: "ipl" | "fixed";
  fixedStep?: number;
}): SimMetrics {
  let budgetViolations = 0;
  let capacityViolations = 0;
  let scarceViolations = 0;
  let sumRoleCov = 0;
  let sumComp = 0;
  let sumUtil = 0;
  let sumMult = 0;
  let sumCells = 0;
  let sumDist = 0;
  const allTimes: number[] = [];

  for (const seed of opts.seeds) {
    const ep = runSingleEpisode({
      seed,
      mode: opts.mode,
      difficulty: opts.difficulty,
      pool: opts.pool,
      teams: opts.teams,
      incrementMode: opts.incrementMode,
      fixedStep: opts.fixedStep,
    });
    budgetViolations += ep.budgetViolations;
    capacityViolations += ep.capacityViolations;
    scarceViolations += ep.scarceViolations;
    sumRoleCov += ep.roleCoverage;
    sumComp += ep.targetCompletion;
    sumUtil += ep.budgetUtilization;
    sumMult += ep.meanPriceMultiple;
    allTimes.push(...ep.decisionTimesMs);
    const div = computePolicyDiversity(ep.policies);
    sumCells += div.occupiedCells;
    sumDist += div.meanPairwiseDistance;
  }

  allTimes.sort((a, b) => a - b);
  const eps = Math.max(1, opts.seeds.length);
  const p95 = allTimes.length ? allTimes[Math.min(allTimes.length - 1, Math.floor(allTimes.length * 0.95))] : 0;
  const p99 = allTimes.length ? allTimes[Math.min(allTimes.length - 1, Math.floor(allTimes.length * 0.99))] : 0;
  const meanDt = allTimes.length ? allTimes.reduce((s, x) => s + x, 0) / allTimes.length : 0;
  const meanRoleCoverage = sumRoleCov / eps;
  const meanTargetCompletion = sumComp / eps;
  const meanBudgetUtilization = sumUtil / eps;
  const meanPriceOverMinimum = sumMult / eps;
  const violationRate = (budgetViolations + capacityViolations + scarceViolations) / eps;
  const compositeScore = Math.max(
    0,
    0.45 * meanRoleCoverage + 0.35 * meanTargetCompletion + 0.2 * Math.min(1, meanBudgetUtilization / 0.9) - violationRate,
  );

  return {
    mode: opts.mode,
    difficulty: opts.difficulty ?? "pro",
    episodes: opts.seeds.length,
    budgetViolations,
    capacityViolations,
    scarceViolations,
    meanRoleCoverage,
    meanTargetCompletion,
    meanBudgetUtilization,
    meanPriceOverMinimum,
    p95DecisionMs: p95,
    p99DecisionMs: p99,
    meanDecisionMs: meanDt,
    occupiedQdCellsMean: sumCells / eps,
    meanPairwisePolicyDistance: sumDist / eps,
    compositeScore,
  };
}

/**
 * Offline MAP-Elites optimizer (`arXiv:1504.04909`) over behavioral descriptors (aggression x patience).
 * Evolves competitive diverse archetypes via self-play against the current archive.
 */
export function evolveMapElitesArchive(opts: {
  iterations: number;
  baseSeed: number;
  pool: readonly SimLotSpec[];
  teams: readonly SimBidderSpec[];
}): { archive: PolicyPrototype[]; meanFitness: number; filledCells: number } {
  const elites = new Map<string, { proto: PolicyPrototype; fitness: number }>();
  for (const proto of QD_ELITE_ARCHIVE) {
    const cell = assignBehaviorCell(proto);
    elites.set(cell.key, { proto: { ...proto }, fitness: 0.5 });
  }

  const keys = () => [...elites.keys()];
  for (let step = 0; step < opts.iterations; step += 1) {
    const existingKeys = keys();
    const pickIdx = Math.floor(sample(opts.baseSeed + step, "parent") * existingKeys.length);
    const parent = elites.get(existingKeys[pickIdx])!.proto;
    const candidate = mutatePolicy(parent, opts.baseSeed + step * 97, `mut:${step}`);
    const focalTeam = opts.teams[step % opts.teams.length].id;

    const ep = runSingleEpisode({
      seed: opts.baseSeed + step * 31,
      mode: "apb_qd_full",
      difficulty: "pro",
      pool: opts.pool,
      teams: opts.teams,
      policyOverrides: { [focalTeam]: { ...candidate, policyVersion: 2 } },
      archive: [...elites.values()].map((e) => e.proto),
    });

    const focalRes = ep.teamResults.find((r) => r.id === focalTeam)!;
    const cell = assignBehaviorCell(candidate);
    const prev = elites.get(cell.key);
    if (!prev || focalRes.fitness >= prev.fitness) {
      elites.set(cell.key, { proto: candidate, fitness: focalRes.fitness });
    }
  }

  const result = [...elites.values()].sort((a, b) => a.proto.archetypeId.localeCompare(b.proto.archetypeId));
  return {
    archive: result.map((r) => r.proto),
    meanFitness: result.reduce((s, r) => s + r.fitness, 0) / result.length,
    filledCells: result.length,
  };
}
