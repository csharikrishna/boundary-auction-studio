import type {
  Bidder,
  DifficultyLevel,
  Opportunity,
  PoolCategorySummary,
  PoolSummary,
} from "./types.js";

const futureSummaryCache = new WeakMap<readonly Opportunity[], PoolSummary>();

function computeMedianSorted(sortedAscending: readonly number[]): number {
  if (!sortedAscending.length) return 0;
  const mid = Math.floor(sortedAscending.length / 2);
  return sortedAscending.length % 2
    ? sortedAscending[mid]
    : (sortedAscending[mid - 1] + sortedAscending[mid]) / 2;
}

/** Builds or reuses a cached sorted summary of public upcoming opportunities. */
export function getPoolSummary(future: readonly Opportunity[], currentLotId?: string): PoolSummary {
  const cached = !currentLotId ? futureSummaryCache.get(future) : undefined;
  if (cached) return cached;

  const sortedFuture = future
    .filter((p) => p.id !== currentLotId && Number.isFinite(p.minimum) && p.minimum > 0)
    .sort((a, b) => a.minimum - b.minimum || a.id.localeCompare(b.id));

  const minsByCategory = new Map<string, { scarce: number; nonScarce: number; mins: number[] }>();
  for (const p of sortedFuture) {
    let bucket = minsByCategory.get(p.category);
    if (!bucket) {
      bucket = { scarce: 0, nonScarce: 0, mins: [] };
      minsByCategory.set(p.category, bucket);
    }
    if (p.scarceSlot) bucket.scarce += 1;
    else bucket.nonScarce += 1;
    bucket.mins.push(p.minimum);
  }

  const byCategory: Record<string, PoolCategorySummary> = {};
  for (const [cat, bucket] of minsByCategory.entries()) {
    byCategory[cat] = {
      total: bucket.mins.length,
      scarce: bucket.scarce,
      nonScarce: bucket.nonScarce,
      minMinimum: bucket.mins[0] ?? 0,
      medianMinimum: computeMedianSorted(bucket.mins),
    };
  }

  const summary: PoolSummary = {
    totalRemaining: sortedFuture.length,
    byCategory,
    sortedFuture,
  };
  if (!currentLotId && !futureSummaryCache.has(future)) {
    futureSummaryCache.set(future, summary);
  }
  return summary;
}

/**
 * Reserves distinct feasible future minimum prices for wanted continuation slots,
 * prioritizing deficit categories and respecting remaining scarce-slot quota.
 */
export function reserveForFuture(
  b: Bidder,
  lot: Opportunity,
  sortedFuture: readonly Opportunity[],
): { amount: number; count: number } {
  const wanted = Math.max(0, Math.min(b.slots - 1, b.target - b.holdings - 1));
  if (wanted <= 0 || !sortedFuture.length) return { amount: 0, count: 0 };

  const remaining: Record<string, number> = { ...b.needs };
  remaining[lot.category] = Math.max(0, (remaining[lot.category] || 0) - 1);
  let scarce = b.scarceSlots - Number(lot.scarceSlot);
  let amount = 0;
  let count = 0;
  const chosen = new Set<string>();

  const take = (p: Opportunity) => {
    if (count >= wanted || chosen.has(p.id) || (p.scarceSlot && scarce <= 0)) return;
    chosen.add(p.id);
    count += 1;
    amount += p.minimum;
    if (p.scarceSlot) scarce -= 1;
    remaining[p.category] = Math.max(0, (remaining[p.category] || 0) - 1);
  };

  for (const p of sortedFuture) {
    if ((remaining[p.category] || 0) > 0) take(p);
    if (count >= wanted) break;
  }
  for (const p of sortedFuture) {
    if (count >= wanted) break;
    take(p);
  }
  return { amount, count };
}

/**
 * Competition-aware continuation reserve: accounts for contender density and avoids
 * assuming every remaining contender can claim future items at bare base price.
 */
export function estimateContinuationReserve(
  b: Bidder,
  lot: Opportunity,
  sortedFuture: readonly Opportunity[],
  competitionIntensity: number,
  difficulty: DifficultyLevel,
): { amount: number; count: number } {
  const effectiveFuture = difficulty === "beginner" ? sortedFuture.slice(0, 12) : sortedFuture;
  const baseReserve = reserveForFuture(b, lot, effectiveFuture);
  if (difficulty === "beginner" || baseReserve.count <= 0) return baseReserve;

  const disciplineFactor = 0.08 + 0.14 * b.policy.budgetDiscipline;
  const heatBump = Math.min(0.32, Math.max(0.05, competitionIntensity * disciplineFactor));
  const scaled = Math.round(baseReserve.amount * (1 + heatBump));
  // Never reserve more than leaves base minimum affordable unless base floor itself exceeds budget
  const maxSafe = Math.max(baseReserve.amount, b.budget - lot.minimum);
  return {
    amount: Math.min(scaled, maxSafe),
    count: baseReserve.count,
  };
}

/** Evaluates remaining public supply in the lot's category accessible under scarce-slot limits. */
export function countFeasibleCategorySupply(
  b: Bidder,
  lot: Opportunity,
  summary: PoolSummary,
  difficulty: DifficultyLevel,
): number {
  const catStats = summary.byCategory[lot.category];
  if (!catStats) return 0;
  const scarceCapacity = Math.max(0, b.scarceSlots - Number(lot.scarceSlot));
  if (difficulty === "beginner") {
    let count = 0;
    let scarceCount = 0;
    const limit = Math.min(10, summary.sortedFuture.length);
    for (let i = 0; i < limit; i += 1) {
      const p = summary.sortedFuture[i];
      if (p.category !== lot.category) continue;
      if (p.scarceSlot) {
        if (scarceCount >= scarceCapacity) continue;
        scarceCount++;
      }
      count++;
    }
    return count;
  }
  return catStats.nonScarce + Math.min(scarceCapacity, catStats.scarce);
}
