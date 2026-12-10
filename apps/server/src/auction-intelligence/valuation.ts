import { countFeasibleCategorySupply, estimateContinuationReserve, getPoolSummary } from "./portfolio.js";
import { buildMarketBeliefs, type RoomMarketBeliefs } from "./marketModel.js";
import { sample } from "./prng.js";
import type { Bidder, Observation, Opportunity, PoolSummary } from "./types.js";

/**
 * Computes score-free, risk-adjusted maximum willingness-to-pay for a bidder on the active lot.
 * Combines budget pacing, category scarcity pressure, diversification utility, scarce-slot option value,
 * Bayesian market beliefs, and optional verified performance evidence (neutral "unknown" when absent).
 */
export function evaluateWillingness(
  b: Bidder,
  o: Observation,
  poolSummary: PoolSummary,
  beliefs: RoomMarketBeliefs,
): number {
  if (
    !Number.isFinite(o.bid) ||
    o.bid <= 0 ||
    b.id === o.leader ||
    b.slots <= 0 ||
    b.budget < o.bid ||
    (o.lot.scarceSlot && b.scarceSlots <= 0)
  ) {
    return 0;
  }

  const difficulty = o.difficulty ?? "pro";
  const reserve = estimateContinuationReserve(
    b,
    o.lot,
    poolSummary.sortedFuture,
    beliefs.competitionIntensity,
    difficulty,
  );
  const ceiling = b.budget - reserve.amount;
  if (ceiling < o.lot.minimum) return 0;

  const needed = Math.max(0, b.needs[o.lot.category] || 0);
  const feasibleSupply = countFeasibleCategorySupply(b, o.lot, poolSummary, difficulty);

  // Target is bounded by remaining slots and realistic future supply
  const effectiveRemainingTarget = Math.max(1, Math.min(b.slots, b.target - b.holdings, poolSummary.totalRemaining + 1));
  const perSlot = b.budget / effectiveRemainingTarget;

  // Post-target behavior: do not force unneeded buys; allow only genuine bargains if depth slots remain
  const targetFilled = b.holdings >= b.target;
  if (targetFilled && needed === 0) {
    if (difficulty === "beginner" || b.slots <= 0 || b.policy.selectivity > 0.65) return 0;
    // Allow opportunistic depth buy only near minimum when surplus purse per remaining slot is high
    const surplusRatio = perSlot / Math.max(1, o.lot.minimum);
    if (surplusRatio < 1.8) return 0;
    const bargainCeiling = Math.round(o.lot.minimum * (1.05 + 0.35 * b.policy.bargainSensitivity));
    return Math.max(0, Math.floor(Math.min(ceiling, b.budget, bargainCeiling)));
  }

  const urgent = needed > 0 && feasibleSupply < needed;
  const tight = needed > 0 && feasibleSupply <= needed + Math.max(1, Math.floor(beliefs.hungryContenders * 0.6));

  // Marginal diversification penalty when category holdings already satisfy/exceed deficit
  const catHeld = b.categoryHoldings?.[o.lot.category] ?? 0;
  const overConcentrated = needed === 0 && catHeld >= 3 ? Math.min(0.25, 0.08 * (catHeld - 2) * b.policy.diversification) : 0;

  // Scarce-slot option value: preserve limited scarce slots for needed roles unless scarce quota is generous
  let scarcePenalty = 1.0;
  if (o.lot.scarceSlot && difficulty !== "beginner") {
    const scarcePerRemaining = b.scarceSlots / Math.max(1, effectiveRemainingTarget);
    if (needed === 0 && b.scarceSlots <= 2 && scarcePerRemaining < 0.35) {
      scarcePenalty = 1.0 - (0.22 + 0.25 * b.policy.scarcitySensitivity);
    } else if (needed > 0 && urgent) {
      scarcePenalty = 1.0 + 0.1 * b.policy.scarcitySensitivity;
    }
  }

  // Endgame awareness: if remaining supply tightens while holdings remain below target, reduce excessive passivity
  const shortfall = Math.max(0, b.target - b.holdings);
  const supplyPerShortfall = poolSummary.totalRemaining / Math.max(1, shortfall * Math.max(1.5, beliefs.eligibleContenders * 0.55));
  const endgameBoost = shortfall > 0 && supplyPerShortfall < 2.2 ? Math.min(0.28, (2.2 - supplyPerShortfall) * 0.16) : 0;

  // Portfolio urgency & preference multiplier derived purely from structural role deficits and traits
  const basePreference = urgent
    ? 1.34 + 0.24 * b.policy.scarcitySensitivity
    : tight
      ? 1.08 + 0.12 * b.policy.scarcitySensitivity
      : needed > 0
        ? 0.98 + 0.08 * b.policy.aggression - 0.08 * b.policy.selectivity + endgameBoost
        : Math.max(0.32, 0.72 - 0.34 * b.policy.selectivity - overConcentrated + endgameBoost);

  // Risk & discipline modulation around affordable per-slot budget
  const pacingEdge = 0.88 + 0.34 * b.policy.riskTolerance + 0.18 * b.policy.aggression - 0.32 * b.policy.budgetDiscipline;
  const spendingPower = perSlot * basePreference * pacingEdge * scarcePenalty;

  // Bayesian-smoothed market clearing expectation (anti-inflation guarded)
  const marketAnchor = Math.max(o.lot.minimum, beliefs.categoryBelief.expectedPrice);
  const adaptBlend = difficulty === "beginner" ? 0.2 : 0.25 + 0.45 * b.policy.adaptability;
  const blendedAnchor = adaptBlend * marketAnchor + (1 - adaptBlend) * spendingPower;

  // Elite difficulty anticipates competition pressure and guards surplus in balanced rounds
  let strategicAdjustment = 1.0;
  if (difficulty === "elite") {
    const bargainBonus = o.bid <= o.lot.minimum * 1.15 ? 1 + 0.12 * b.policy.bargainSensitivity : 1.0;
    const commitmentSupport = o.bidCount > 0 ? 1 + 0.06 * b.policy.commitment * Math.min(1, beliefs.competitionIntensity) : 1.0;
    strategicAdjustment = bargainBonus * commitmentSupport;
  } else if (difficulty === "beginner") {
    // Beginner exhibits slight noise & looser discipline (never unfair info)
    const err = (sample(o.seed, `${b.id}:${o.lot.id}:err`) - 0.5) * 0.18;
    strategicAdjustment = 1 + err;
  }

  // Optional verified performance evidence (never invented when unknown)
  let evidenceMultiplier = 1.0;
  if (o.evidenceProvider) {
    const ev = o.evidenceProvider.evaluate(o.lot.id);
    if (ev.status === "verified" && Number.isFinite(ev.score) && ev.score >= 0 && ev.score <= 1 &&
        Number.isFinite(ev.uncertainty) && ev.uncertainty >= 0 && ev.uncertainty <= 1 &&
        Number.isSafeInteger(ev.sampleSize) && ev.sampleSize > 0) {
      // Conservative shrinkage on verified evidence score in [0, 1] centered around 0.5
      const shrinkage = ev.sampleSize / (ev.sampleSize + 8);
      const centered = (ev.score - 0.5) * shrinkage * (1 - ev.uncertainty);
      evidenceMultiplier = Math.max(0.7, Math.min(1.4, 1 + centered * 0.5));
    }
  }

  const slotCapMultiplier = urgent ? 1.75 + 0.2 * b.policy.riskTolerance : tight ? 1.45 : needed > 0 ? 1.25 : 0.95;
  const hardSlotCap = perSlot * slotCapMultiplier;

  const rawWtp = Math.min(Math.max(spendingPower, blendedAnchor * strategicAdjustment) * evidenceMultiplier, hardSlotCap);

  // Genuine intent guard: never value an item above ceiling minus reserve or total remaining budget
  const safeCap = Math.max(0, Math.min(ceiling, b.budget, Math.max(o.lot.minimum, rawWtp)));
  return Math.floor(safeCap);
}

/**
 * Backward-compatible willingness entrypoint preserving the original 4-argument contract
 * while delegating to the full modular valuation pipeline.
 */
export function willingness(
  b: Bidder,
  o: Observation,
  sortedFuture: readonly Opportunity[],
  marketMedian: number | undefined,
): number {
  const poolSummary = o.poolSummary ?? getPoolSummary(sortedFuture, o.lot.id);
  const catSupply = poolSummary.byCategory[o.lot.category]?.total ?? 0;
  const syntheticObs: Observation =
    marketMedian !== undefined && (!o.market[o.lot.category] || !o.market[o.lot.category].length)
      ? { ...o, market: { ...o.market, [o.lot.category]: [marketMedian] } }
      : o;
  const beliefs = buildMarketBeliefs(syntheticObs, catSupply);
  return evaluateWillingness(b, syntheticObs, poolSummary, beliefs);
}
