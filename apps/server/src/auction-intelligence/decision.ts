/**
 * Domain-neutral Adaptive Portfolio Bidding with Quality Diversity (APB-QD) engine.
 * Zero domain-specific types, persistence, HTTP, Socket.IO, or UI dependencies.
 */

export type {
  Bidder,
  Decision,
  DifficultyLevel,
  Observation,
  Opportunity,
  PerformanceEvidenceProvider,
  PerformanceEvidenceResult,
  Policy,
  PoolCategorySummary,
  PoolSummary,
  RivalObservation,
  SaleObservation,
} from "./types.js";

export { hashString, sample, sampleNormal } from "./prng.js";
export {
  CURRENT_POLICY_VERSION,
  QD_ELITE_ARCHIVE,
  assignBehaviorCell,
  computePolicyDiversity,
  createPolicy,
  mutatePolicy,
  type PolicyPrototype,
} from "./strategy.js";
export { buildMarketBeliefs, type CategoryMarketBelief, type RoomMarketBeliefs } from "./marketModel.js";
export {
  countFeasibleCategorySupply,
  estimateContinuationReserve,
  getPoolSummary,
  reserveForFuture,
} from "./portfolio.js";
export { evaluateWillingness, willingness } from "./valuation.js";
export { selectTacticalDecision as decide } from "./tactics.js";
