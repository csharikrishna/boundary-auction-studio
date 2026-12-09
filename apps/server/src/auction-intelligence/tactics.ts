import { buildMarketBeliefs, type RoomMarketBeliefs } from "./marketModel.js";
import { getPoolSummary } from "./portfolio.js";
import { sample } from "./prng.js";
import { evaluateWillingness } from "./valuation.js";
import type { Bidder, Decision, Observation, PoolSummary } from "./types.js";

/** Lightweight heuristic fallback when detailed planning is explicitly disabled. */
function fastFallbackWillingness(b: Bidder, o: Observation): number {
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
  const needed = Math.max(0, b.needs[o.lot.category] || 0);
  const reserveFloor = Math.max(0, Math.min(b.slots - 1, b.target - b.holdings - 1)) * o.lot.minimum;
  const ceiling = b.budget - reserveFloor;
  if (ceiling < o.bid) return 0;
  const slots = Math.max(1, Math.min(b.slots, b.target - b.holdings));
  const cap = (b.budget / slots) * (needed > 0 ? 1.25 : 0.7);
  return Math.floor(Math.min(ceiling, cap));
}

function computeReactionTimestamp(
  b: Bidder,
  maxWtp: number,
  o: Observation,
  effectiveStart: number,
  duration: number,
): number {
  const noise = sample(o.seed, `${b.id}:${o.lot.id}:${o.bidCount}:time`);
  const headroom = Math.min(1, (maxWtp - o.bid) / Math.max(1, maxWtp));
  const paceTrait = 0.55 * b.policy.patience + 0.45 * b.policy.reactionTiming;
  const eagerness = 0.2 * b.policy.aggression + 0.22 * headroom;
  const fraction = Math.max(0.08, Math.min(0.78, 0.14 + 0.52 * paceTrait + 0.18 * noise - eagerness));
  const tailGuard = Math.min(350, Math.floor(duration * 0.15));
  const headGuard = Math.min(250, Math.floor(duration * 0.25));
  const offset = Math.min(Math.max(0, duration - tailGuard), Math.max(headGuard, Math.round(duration * fraction)));
  return effectiveStart + offset;
}

/**
 * Selects bid, wait, or withdraw deterministically for all autonomous bidders
 * using cached pool summaries, Bayesian market beliefs, and bounded runtime budget.
 */
export function selectTacticalDecision(o: Observation): Decision {
  if (!Number.isFinite(o.bid) || o.bid <= 0 || o.now >= o.deadline || !o.bidders.length) {
    return { kind: "withdraw" };
  }

  const poolSummary: PoolSummary = o.poolSummary ?? getPoolSummary(o.future, o.lot.id);
  // Budget the same estimated work for every bidder; never use wall-clock time or bidder order.
  const requested = o.computeWorkBudget ?? 100_000;
  const budget = Number.isFinite(requested) ? Math.max(0, Math.min(100_000, requested)) : 100_000;
  const useFallback = o.computeBudgetMs === 0 || o.bidders.length * (64 + 4 * o.future.length) > budget;
  const catSupply = poolSummary.byCategory[o.lot.category]?.total ?? 0;
  const beliefs: RoomMarketBeliefs = buildMarketBeliefs(o, catSupply);

  const effectiveStart = o.openedAt <= o.deadline ? o.openedAt : Math.max(0, o.deadline - 1000);
  const duration = Math.max(1, o.deadline - effectiveStart);

  let chosen: { id: string; at: number } | undefined;

  for (let idx = 0; idx < o.bidders.length; idx += 1) {
    const b = o.bidders[idx];
    const maxWtp = useFallback
      ? fastFallbackWillingness(b, o)
      : evaluateWillingness(b, o, poolSummary, beliefs);

    if (maxWtp < o.bid) continue;

    const at = computeReactionTimestamp(b, maxWtp, o, effectiveStart, duration);
    if (!chosen || at < chosen.at || (at === chosen.at && b.id < chosen.id)) {
      chosen = { id: b.id, at };
    }
  }

  if (!chosen) return { kind: "withdraw" };
  if (chosen.at > o.now) return { kind: "wait", at: chosen.at };
  return { kind: "bid", bidder: chosen.id, amount: o.bid };
}
