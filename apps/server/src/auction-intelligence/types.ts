/** Pure, domain-neutral contracts for adaptive portfolio auction intelligence. */

export type DifficultyLevel = "beginner" | "pro" | "elite";

export type Opportunity = {
  id: string;
  category: string;
  minimum: number;
  scarceSlot: boolean;
  scarcityWeight?: number;
};

/** Correlated 11-trait behavioral policy with QD archive provenance. */
export type Policy = {
  archetypeId: string;
  policyVersion: number;
  riskTolerance: number;
  patience: number;
  budgetDiscipline: number;
  selectivity: number;
  aggression: number;
  adaptability: number;
  bargainSensitivity: number;
  diversification: number;
  scarcitySensitivity: number;
  commitment: number;
  reactionTiming: number;
};

export type Bidder = {
  id: string;
  budget: number;
  slots: number;
  scarceSlots: number;
  holdings: number;
  target: number;
  needs: Readonly<Record<string, number>>;
  categoryHoldings?: Readonly<Record<string, number>>;
  policy: Policy;
};

export type SaleObservation = {
  category: string;
  minimum: number;
  price: number;
  buyerId?: string;
  bidCount?: number;
};

export type RivalObservation = {
  id: string;
  budget: number;
  slots: number;
  scarceSlots: number;
  holdings: number;
  needs?: Readonly<Record<string, number>>;
  observedBidCount?: number;
  maxObservedBid?: number;
  isActiveContender?: boolean;
};

/** Optional external performance-evidence hook; missing evidence must stay "unknown". */
export type PerformanceEvidenceResult =
  | { status: "unknown" }
  | {
      status: "verified";
      score: number;
      uncertainty: number;
      sampleSize: number;
      provenance: string;
    };

export interface PerformanceEvidenceProvider {
  readonly sourceVersion: string;
  evaluate(opportunityId: string): PerformanceEvidenceResult;
}

export type PoolCategorySummary = {
  total: number;
  scarce: number;
  nonScarce: number;
  minMinimum: number;
  medianMinimum: number;
};

export type PoolSummary = {
  totalRemaining: number;
  byCategory: Readonly<Record<string, PoolCategorySummary>>;
  sortedFuture: readonly Opportunity[];
};

export type Observation = {
  seed: number;
  difficulty?: DifficultyLevel;
  policyVersion?: number;
  lot: Opportunity;
  bid: number;
  bidCount: number;
  leader: string | null;
  openedAt: number;
  deadline: number;
  now: number;
  future: readonly Opportunity[];
  market: Readonly<Record<string, readonly number[]>>;
  sales?: readonly SaleObservation[];
  bidders: readonly Bidder[];
  rivals?: readonly RivalObservation[];
  totalContenders?: number;
  poolSummary?: PoolSummary;
  evidenceProvider?: PerformanceEvidenceProvider;
  /** Deterministic maximum estimated detailed-planning work units, not elapsed milliseconds. */
  computeWorkBudget?: number;
  /** Legacy compatibility: zero explicitly disables detailed planning. */
  computeBudgetMs?: number;
};

export type Decision =
  | { kind: "bid"; bidder: string; amount: number; reason?: string }
  | { kind: "wait"; at: number }
  | { kind: "withdraw" };
