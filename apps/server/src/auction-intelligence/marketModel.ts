import type { Observation, SaleObservation } from "./types.js";

export type CategoryMarketBelief = {
  expectedMultiple: number;
  expectedPrice: number;
  uncertainty: number;
  sampleCount: number;
};

export type RoomMarketBeliefs = {
  categoryBelief: CategoryMarketBelief;
  globalInflation: number;
  eligibleContenders: number;
  hungryContenders: number;
  competitionIntensity: number;
  averageContenderBudget: number;
  budgetRatioForLot: number;
};

function median(values: readonly number[]): number | undefined {
  if (!values.length) return undefined;
  const xs = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!xs.length) return undefined;
  const m = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
}

/**
 * Winsorizes log-multiples to prevent expensive outlier bidding wars from creating
 * runaway positive feedback loops across subsequent lots.
 */
function summarizeMultiples(
  sales: readonly SaleObservation[],
  category: string,
  lotMinimum: number,
  legacyPrices: readonly number[],
  priorMultiple: number,
): CategoryMarketBelief {
  const minLog = Math.log(1.0);
  const maxLog = Math.log(6.0);
  const catLogs: number[] = [];

  for (const s of sales) {
    if (s.category !== category || s.price <= 0 || s.minimum <= 0) continue;
    const rawLog = Math.log(Math.max(1.0, s.price / s.minimum));
    catLogs.push(Math.min(maxLog, Math.max(minLog, rawLog)));
  }

  // Fallback for direct Observation.market arrays without minimum metadata
  if (!catLogs.length && legacyPrices.length > 0 && lotMinimum > 0) {
    const cap = lotMinimum * 6.0;
    for (const p of legacyPrices) {
      if (!Number.isFinite(p) || p <= 0) continue;
      const clipped = Math.min(cap, Math.max(lotMinimum, p));
      catLogs.push(Math.log(clipped / lotMinimum));
    }
  }

  const priorWeight = 4.0;
  const priorLog = Math.log(Math.max(1.0, priorMultiple));

  if (!catLogs.length) {
    return {
      expectedMultiple: priorMultiple,
      expectedPrice: lotMinimum * priorMultiple,
      uncertainty: 0.45,
      sampleCount: 0,
    };
  }

  catLogs.sort((a, b) => a - b);
  // Huber/trimmed robustness: drop extreme top tail when enough samples exist
  const trim = catLogs.length >= 6 ? Math.floor(catLogs.length * 0.15) : 0;
  const robust = catLogs.slice(0, catLogs.length - trim);
  const medLog = median(robust) ?? priorLog;
  const meanLog = robust.reduce((sum, x) => sum + x, 0) / robust.length;
  const robustObsLog = 0.55 * medLog + 0.45 * meanLog;
  const effectiveN = robust.length;

  const posteriorLog = (priorWeight * priorLog + effectiveN * robustObsLog) / (priorWeight + effectiveN);
  const expectedMultiple = Math.exp(Math.min(Math.log(4.5), posteriorLog));
  const uncertainty = 0.45 / Math.sqrt(1 + effectiveN * 0.5);

  return {
    expectedMultiple,
    expectedPrice: lotMinimum * expectedMultiple,
    uncertainty,
    sampleCount: catLogs.length,
  };
}

/**
 * Builds Bayesian-smoothed market and censored-opponent beliefs from public observations.
 * Note: An opponent's highest observed bid is treated strictly as a lower bound on willingness,
 * never as their true maximum reservation price.
 */
export function buildMarketBeliefs(
  o: Observation,
  categoryRemainingSupply: number,
  priorMultiple = 1.45,
): RoomMarketBeliefs {
  const sales = o.sales ?? [];
  const legacyPrices = o.market[o.lot.category] ?? [];
  const categoryBelief = summarizeMultiples(sales, o.lot.category, o.lot.minimum, legacyPrices, priorMultiple);

  // Global inflation stays tightly clamped in [0.85, 1.55]
  let globalInflation = 1.0;
  if (sales.length >= 3) {
    const allLogs = sales
      .filter((s) => s.price > 0 && s.minimum > 0)
      .map((s) => Math.min(Math.log(5.5), Math.max(0, Math.log(s.price / s.minimum))));
    if (allLogs.length >= 3) {
      const avgMult = Math.exp(allLogs.reduce((a, b) => a + b, 0) / allLogs.length);
      globalInflation = Math.min(1.55, Math.max(0.85, 0.5 + 0.34 * avgMult));
    }
  }

  const rivals = o.rivals ?? [];
  const contenderPool = rivals.length > 0
    ? rivals
    : o.bidders.map((b) => ({
        id: b.id,
        budget: b.budget,
        slots: b.slots,
        scarceSlots: b.scarceSlots,
        holdings: b.holdings,
        needs: b.needs,
      }));

  let eligibleContenders = 0;
  let hungryContenders = 0;
  let totalContenderBudget = 0;
  let contenderCount = 0;

  for (const r of contenderPool) {
    if (r.slots <= 0) continue;
    contenderCount += 1;
    totalContenderBudget += Math.max(0, r.budget);
    if (r.id === o.leader) continue;
    if (r.budget < o.bid) continue;
    if (o.lot.scarceSlot && r.scarceSlots <= 0) continue;
    eligibleContenders += 1;
    if ((r.needs?.[o.lot.category] ?? 0) > 0) {
      hungryContenders += 1;
    }
  }

  const averageContenderBudget = contenderCount > 0 ? totalContenderBudget / contenderCount : o.bid * 4;
  const supplyDenom = Math.max(1, categoryRemainingSupply + 1);
  const demandPressure = hungryContenders / supplyDenom;
  const contenderPressure = eligibleContenders / Math.max(2, supplyDenom * 0.65);
  const bidHeat = Math.min(0.6, o.bidCount * 0.04);

  const competitionIntensity = Math.min(
    2.0,
    Math.max(0.1, 0.45 * contenderPressure + 0.45 * demandPressure + bidHeat),
  );

  return {
    categoryBelief,
    globalInflation,
    eligibleContenders,
    hungryContenders,
    competitionIntensity,
    averageContenderBudget,
    budgetRatioForLot: averageContenderBudget > 0 ? o.bid / averageContenderBudget : 1,
  };
}
