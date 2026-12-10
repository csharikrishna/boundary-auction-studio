import type { Player, Purchase, RoomState } from "../../types.js";
import { normalizeRole } from "../ranking.js";
import { computeNextBidLakh } from "../rules.js";
import { resolveRoomEvidenceProvider } from "./playerEvidence.js";
import {
  CURRENT_POLICY_VERSION,
  createPolicy,
  decide,
  getPoolSummary,
  type Bidder,
  type DifficultyLevel,
  type Observation,
  type Opportunity,
  type PerformanceEvidenceProvider,
  type PoolSummary,
  type RivalObservation,
  type SaleObservation,
} from "../../auction-intelligence/decision.js";

type RoleKey = "wk" | "bat" | "ar" | "bowl";

const opportunityListCache = new WeakMap<readonly Player[], { version: number; len: number; ops: Opportunity[] }>();
const poolSummaryByLotCache = new Map<string, { opsRef: readonly Opportunity[]; index: number; lotId: string; summary: PoolSummary }>();

function toOpportunity(p: Player): Opportunity {
  return {
    id: p.id,
    category: normalizeRole(p.role),
    minimum: p.basePrice,
    scarceSlot: p.isOverseas,
  };
}

function getCachedOpportunities(queue: readonly Player[], poolVersion: number): Opportunity[] {
  const existing = opportunityListCache.get(queue);
  if (existing && existing.version === poolVersion && existing.len === queue.length) return existing.ops;
  const ops = queue.map(toOpportunity);
  opportunityListCache.set(queue, { version: poolVersion, len: queue.length, ops });
  return ops;
}

function getCachedFutureAndSummary(
  roomId: string,
  queue: readonly Player[],
  poolVersion: number,
  currentIndex: number,
  lotId: string,
): { future: Opportunity[]; summary: PoolSummary } {
  const ops = getCachedOpportunities(queue, poolVersion);
  const future = ops.slice(currentIndex + 1);
  const cached = poolSummaryByLotCache.get(roomId);
  if (cached && cached.opsRef === ops && cached.index === currentIndex && cached.lotId === lotId) {
    return { future, summary: cached.summary };
  }
  const summary = getPoolSummary(future, lotId);
  if (poolSummaryByLotCache.size >= 300) {
    const oldest = poolSummaryByLotCache.keys().next().value;
    if (oldest !== undefined) poolSummaryByLotCache.delete(oldest);
  }
  poolSummaryByLotCache.set(roomId, { opsRef: ops, index: currentIndex, lotId, summary });
  return { future, summary };
}

function buildDesiredRoles(target: number, summary: PoolSummary, lotRole: RoleKey): Record<RoleKey, number> {
  const raw: Record<RoleKey, number> = {
    wk: Math.max(1, Math.round((target * 2) / 18)),
    bat: Math.max(1, Math.round((target * 6) / 18)),
    ar: Math.max(1, Math.round((target * 4) / 18)),
    bowl: Math.max(1, Math.round((target * 6) / 18)),
  };
  // Trim highest non-keeper roles gently if rounding overshoots target
  let sum = raw.wk + raw.bat + raw.ar + raw.bowl;
  const trimOrder: RoleKey[] = ["bat", "bowl", "ar", "wk"];
  let idx = 0;
  while (sum > target && idx < trimOrder.length * 3) {
    const key = trimOrder[idx % trimOrder.length];
    if (raw[key] > (key === "wk" ? 1 : 0)) {
      raw[key] -= 1;
      sum -= 1;
    }
    idx += 1;
  }
  // Never demand more of a role than exists in upcoming public supply + current lot
  const roles: RoleKey[] = ["wk", "bat", "ar", "bowl"];
  for (const r of roles) {
    const avail = (summary.byCategory[r]?.total ?? 0) + (r === lotRole ? 1 : 0);
    if (avail === 0) raw[r] = 0;
  }
  return raw;
}

export type ObserveIplOptions = {
  stepStartedAt?: number;
  evidenceProvider?: PerformanceEvidenceProvider;
};

/** Converts public pool, team, and completed-sale state into a domain-neutral Observation. */
export function observeIpl(
  state: RoomState,
  queue: readonly Player[],
  sales: readonly Purchase[],
  seed: number,
  now: number,
  opts?: ObserveIplOptions,
): Observation | null {
  const auction = state.currentAuction;
  if (!auction || auction.status !== "active" || state.paused || state.status !== "active") return null;

  const difficulty: DifficultyLevel = state.settings.aiDifficulty ?? "pro";
  const fairShare = Math.max(1, Math.floor(queue.length / Math.max(1, state.teams.length)));
  const lot = toOpportunity(auction.player);
  const { future, summary } = getCachedFutureAndSummary(
    state.roomId,
    queue,
    state.poolVersion || 1,
    state.currentPlayerIndex,
    lot.id,
  );

  const market: Record<string, number[]> = {};
  const saleObs: SaleObservation[] = [];
  for (const p of sales) {
    const role = normalizeRole(p.role);
    const price = p.auctionPriceLakh ?? p.priceLakh;
    const min = p.basePriceLakh || 20;
    if (Number.isFinite(price) && price > 0) {
      (market[role] ??= []).push(price);
      saleObs.push({
        category: role,
        minimum: min,
        price,
        buyerId: p.auctionTeamCode ?? p.teamCode,
        bidCount: p.bidCount,
      });
    }
  }

  const desiredBase = buildDesiredRoles(Math.min(25, 18, fairShare), summary, lot.category as RoleKey);
  const bidders: Bidder[] = [];
  const rivals: RivalObservation[] = [];

  for (const team of state.teams) {
    const target = Math.min(team.maxSquadSize, 18, fairShare);
    const desired =
      target === Math.min(25, 18, fairShare)
        ? desiredBase
        : buildDesiredRoles(target, summary, lot.category as RoleKey);

    const needs: Record<RoleKey, number> = { ...desired };
    const categoryHoldings: Record<RoleKey, number> = { wk: 0, bat: 0, ar: 0, bowl: 0 };
    let overseas = 0;

    for (const p of team.squad) {
      const role = normalizeRole(p.role);
      categoryHoldings[role] += 1;
      needs[role] -= 1;
      if (p.isOverseas) overseas += 1;
    }
    for (const key of ["wk", "bat", "ar", "bowl"] as const) {
      needs[key] = Math.max(0, needs[key]);
    }

    const slots = Math.max(0, team.maxSquadSize - team.squad.length);
    const scarceSlots = Math.max(0, team.maxOverseasPlayers - overseas);

    rivals.push({
      id: team.code,
      budget: team.purseLakh,
      slots,
      scarceSlots,
      holdings: team.squad.length,
      needs,
      observedBidCount: state.auctionBidCounts?.[team.code] ?? 0,
    });

    if (!team.isAiControlled || team.ownerParticipantId) continue;

    bidders.push({
      id: team.code,
      budget: team.purseLakh,
      slots,
      scarceSlots,
      holdings: team.squad.length,
      target,
      needs,
      categoryHoldings,
      policy: createPolicy(seed, team.code, difficulty, CURRENT_POLICY_VERSION),
    });
  }

  const defaultOpenedAt = auction.deadlineAt - state.settings.bidTimerSeconds * 1000;
  const rawOpenedAt = opts?.stepStartedAt !== undefined ? Math.max(defaultOpenedAt, opts.stepStartedAt) : defaultOpenedAt;
  const openedAt = Math.min(rawOpenedAt, auction.deadlineAt);

  return {
    seed,
    difficulty,
    policyVersion: CURRENT_POLICY_VERSION,
    lot,
    bid: computeNextBidLakh(auction, state.settings),
    bidCount: auction.bidCount,
    leader: auction.highestTeamCode,
    openedAt,
    deadline: auction.deadlineAt,
    now,
    future,
    market,
    sales: saleObs,
    bidders,
    rivals,
    totalContenders: state.teams.length,
    poolSummary: summary,
    evidenceProvider: opts?.evidenceProvider ?? resolveRoomEvidenceProvider(state.evidenceVersion),
  };
}

export function decideIpl(
  state: RoomState,
  queue: readonly Player[],
  sales: readonly Purchase[],
  seed: number,
  now: number,
  opts?: ObserveIplOptions,
) {
  const observation = observeIpl(state, queue, sales, seed, now, opts);
  return observation ? decide(observation) : ({ kind: "withdraw" as const });
}
