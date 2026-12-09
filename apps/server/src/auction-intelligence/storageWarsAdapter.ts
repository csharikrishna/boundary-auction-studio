import {
  createPolicy,
  decide,
  type Bidder,
  type DifficultyLevel,
  type Observation,
  type Opportunity,
  type RivalObservation,
  type SaleObservation,
} from "./decision.js";

export type LockerCategory = "furniture" | "tools" | "electronics" | "collectibles" | "mixed";

export type StorageLockerLot = {
  id: string;
  facility: string;
  teaserCategory: LockerCategory;
  reservePrice: number;
  climateControlled: boolean;
  increment: number;
};

export type StorageBuyer = {
  id: string;
  cashRemaining: number;
  truckSlotsMax: number;
  climateVaultMax: number;
  acquired: StorageLockerLot[];
  desiredCategories: Partial<Record<LockerCategory, number>>;
  autonomous: boolean;
};

export type StorageAuctionState = {
  seed: number;
  difficulty?: DifficultyLevel;
  currentIndex: number;
  currentBid: number;
  highestBuyerId: string | null;
  bidCount: number;
  openedAt: number;
  deadlineAt: number;
  lockers: readonly StorageLockerLot[];
  buyers: StorageBuyer[];
  completedSales: Array<{ lot: StorageLockerLot; buyerId: string; price: number; bidCount: number }>;
};

function toOpportunity(lot: StorageLockerLot): Opportunity {
  return {
    id: lot.id,
    category: lot.teaserCategory,
    minimum: lot.reservePrice,
    scarceSlot: lot.climateControlled,
  };
}

/** Translates a Storage Wars-style locker auction into a domain-neutral Observation. */
export function observeStorageAuction(state: StorageAuctionState, now: number): Observation | null {
  const lot = state.lockers[state.currentIndex];
  if (!lot || now >= state.deadlineAt) return null;

  const future = state.lockers.slice(state.currentIndex + 1).map(toOpportunity);
  const market: Record<string, number[]> = {};
  const sales: SaleObservation[] = [];
  for (const s of state.completedSales) {
    (market[s.lot.teaserCategory] ??= []).push(s.price);
    sales.push({
      category: s.lot.teaserCategory,
      minimum: s.lot.reservePrice,
      price: s.price,
      buyerId: s.buyerId,
      bidCount: s.bidCount,
    });
  }

  const nextBid = state.highestBuyerId ? state.currentBid + lot.increment : lot.reservePrice;
  const bidders: Bidder[] = [];
  const rivals: RivalObservation[] = [];

  for (const buyer of state.buyers) {
    const needs: Record<string, number> = {};
    const categoryHoldings: Record<string, number> = {};
    for (const [cat, wanted] of Object.entries(buyer.desiredCategories)) {
      needs[cat] = Math.max(0, wanted ?? 0);
    }
    let climateUsed = 0;
    for (const won of buyer.acquired) {
      if (won.climateControlled) climateUsed += 1;
      categoryHoldings[won.teaserCategory] = (categoryHoldings[won.teaserCategory] || 0) + 1;
      if (needs[won.teaserCategory] !== undefined) {
        needs[won.teaserCategory] = Math.max(0, needs[won.teaserCategory] - 1);
      }
    }
    const target = Object.values(buyer.desiredCategories).reduce<number>((sum, n) => sum + (n ?? 0), 0);
    const slots = Math.max(0, buyer.truckSlotsMax - buyer.acquired.length);
    const scarceSlots = Math.max(0, buyer.climateVaultMax - climateUsed);

    rivals.push({
      id: buyer.id,
      budget: buyer.cashRemaining,
      slots,
      scarceSlots,
      holdings: buyer.acquired.length,
      needs,
    });

    if (buyer.autonomous) {
      bidders.push({
        id: buyer.id,
        budget: buyer.cashRemaining,
        slots,
        scarceSlots,
        holdings: buyer.acquired.length,
        target: Math.max(1, target),
        needs,
        categoryHoldings,
        policy: createPolicy(state.seed, buyer.id, state.difficulty ?? "pro"),
      });
    }
  }

  return {
    seed: state.seed,
    difficulty: state.difficulty ?? "pro",
    lot: toOpportunity(lot),
    bid: nextBid,
    bidCount: state.bidCount,
    leader: state.highestBuyerId,
    openedAt: state.openedAt,
    deadline: state.deadlineAt,
    now,
    future,
    market,
    sales,
    bidders,
    rivals,
    totalContenders: state.buyers.length,
  };
}

/** Runs a full deterministic Storage Wars simulation verifying portability and constraints. */
export function simulateStorageWarsAuction(
  seed: number,
  lockers: readonly StorageLockerLot[],
  initialBuyers: readonly Omit<StorageBuyer, "acquired">[],
  difficulty: DifficultyLevel = "pro",
): { buyers: StorageBuyer[]; sales: StorageAuctionState["completedSales"]; unsoldCount: number } {
  const buyers: StorageBuyer[] = initialBuyers.map((b) => ({
    ...b,
    desiredCategories: { ...b.desiredCategories },
    acquired: [],
  }));
  const completedSales: StorageAuctionState["completedSales"] = [];
  let unsoldCount = 0;

  for (let i = 0; i < lockers.length; i += 1) {
    const lot = lockers[i];
    const state: StorageAuctionState = {
      seed,
      difficulty,
      currentIndex: i,
      currentBid: lot.reservePrice,
      highestBuyerId: null,
      bidCount: 0,
      openedAt: 0,
      deadlineAt: 5000,
      lockers,
      buyers,
      completedSales,
    };

    let guard = 0;
    while (guard < 40) {
      guard += 1;
      const obs = observeStorageAuction(state, state.openedAt + 4200);
      if (!obs) break;
      const decision = decide(obs);
      if (decision.kind === "wait") {
        const execObs = observeStorageAuction(state, Math.min(state.deadlineAt - 1, decision.at));
        const exec = execObs ? decide(execObs) : { kind: "withdraw" as const };
        if (exec.kind !== "bid") break;
        state.currentBid = exec.amount;
        state.highestBuyerId = exec.bidder;
        state.bidCount += 1;
      } else if (decision.kind === "bid") {
        state.currentBid = decision.amount;
        state.highestBuyerId = decision.bidder;
        state.bidCount += 1;
      } else {
        break;
      }
    }

    if (state.highestBuyerId) {
      const winner = buyers.find((b) => b.id === state.highestBuyerId)!;
      winner.cashRemaining -= state.currentBid;
      winner.acquired.push(lot);
      completedSales.push({ lot, buyerId: winner.id, price: state.currentBid, bidCount: state.bidCount });
    } else {
      unsoldCount += 1;
    }
  }

  return { buyers, sales: completedSales, unsoldCount };
}
