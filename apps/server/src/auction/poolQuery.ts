import type {
  CurrentAuction,
  Franchise,
  Player,
  PlayerPrimaryImage,
  Purchase,
  RoomPoolItem,
  RoomPoolResponse,
  RoomSettings,
  RoomState,
  RoomStats,
} from "../types.js";
import { computeNextBidLakh, matchesPoolCategory } from "./rules.js";

export type ImageResolverFn = (playerId: string, playerName?: string) => PlayerPrimaryImage | null;

/** Computes room-level live totals and highest sale telemetry without mutating room state. */
export function computeRoomStats(
  state: RoomState,
  purchases: Purchase[],
  unsoldList: number[],
  totalBids: number,
): RoomStats {
  const totalSpentLakh = state.teams.reduce((sum, team) => sum + team.spentLakh, 0);
  const totalRemainingPurseLakh = state.teams.reduce((sum, team) => sum + team.purseLakh, 0);
  let topSale: RoomStats["topSale"] = null;
  for (const p of purchases) {
    if (!topSale || p.priceLakh > topSale.priceLakh) {
      topSale = { playerName: p.playerName, teamCode: p.teamCode, priceLakh: p.priceLakh };
    }
  }
  const processedCount = purchases.length + unsoldList.length;
  return {
    soldCount: purchases.length,
    unsoldCount: unsoldList.length,
    processedCount,
    remainingCount: Math.max(0, state.queueLength - processedCount),
    totalSpentLakh,
    totalRemainingPurseLakh,
    totalBids,
    topSale,
  };
}

/** Filters and paginates a room's master player queue with live sold/unsold/active badges. */
export function queryRoomPool(
  state: RoomState,
  queue: Player[],
  purchases: Purchase[],
  unsoldIndices: number[],
  opts: { status?: string; category?: string; q?: string; limit?: number; offset?: number } = {},
): RoomPoolResponse {
  const unsoldSet = new Set(unsoldIndices);
  const purchaseByIdx = new Map<number, Purchase>();
  for (const p of purchases) purchaseByIdx.set(p.playerIndex, p);

  const enriched: RoomPoolItem[] = queue.map((playerWithImage, idx) => {
    const bought = purchaseByIdx.get(playerWithImage.auctionIndex);
    if (bought) {
      return { ...playerWithImage, poolStatus: "sold", soldToTeamCode: bought.teamCode, soldPriceLakh: bought.priceLakh };
    }
    if (unsoldSet.has(playerWithImage.auctionIndex)) {
      return { ...playerWithImage, poolStatus: "unsold", soldToTeamCode: null, soldPriceLakh: null };
    }
    if (idx === state.currentPlayerIndex && state.currentAuction?.status === "active") {
      return { ...playerWithImage, poolStatus: "active", soldToTeamCode: null, soldPriceLakh: null };
    }
    return { ...playerWithImage, poolStatus: "pending", soldToTeamCode: null, soldPriceLakh: null };
  });

  const status = String(opts.status || "pending").toLowerCase();
  const category = String(opts.category || "all").toLowerCase();
  const query = String(opts.q || "").trim().toLowerCase();

  const matchesStatus = (item: RoomPoolItem) => {
    if (status === "pending") return item.poolStatus === "pending" || item.poolStatus === "active";
    if (status === "sold") return item.poolStatus === "sold";
    if (status === "unsold") return item.poolStatus === "unsold";
    return true;
  };

  const statusScoped = enriched.filter(
    (item) =>
      matchesStatus(item) &&
      (!query ||
        item.name.toLowerCase().includes(query) ||
        item.set.toLowerCase().includes(query) ||
        item.country.toLowerCase().includes(query) ||
        (item.specialization || "").toLowerCase().includes(query)),
  );

  const counts = {
    pending: enriched.filter((i) => i.poolStatus === "pending" || i.poolStatus === "active").length,
    sold: enriched.filter((i) => i.poolStatus === "sold").length,
    unsold: enriched.filter((i) => i.poolStatus === "unsold").length,
    all: enriched.length,
    batsmen: statusScoped.filter((i) => matchesPoolCategory(i, "batsman")).length,
    bowlers: statusScoped.filter((i) => matchesPoolCategory(i, "bowler")).length,
    allRounders: statusScoped.filter((i) => matchesPoolCategory(i, "all-rounder")).length,
    wicketkeepers: statusScoped.filter((i) => matchesPoolCategory(i, "wicket-keeper")).length,
    spin: statusScoped.filter((i) => matchesPoolCategory(i, "spin")).length,
    pace: statusScoped.filter((i) => matchesPoolCategory(i, "pace")).length,
  };

  const finalList =
    category === "all" ? statusScoped : statusScoped.filter((item) => matchesPoolCategory(item, category));
  const offset = Math.max(0, Number(opts.offset || 0));
  const limit = Math.min(24, Math.max(1, Number(opts.limit || 24)));

  // Project minimal display fields so DevTools / Network inspection cannot dump raw CSV columns
  const stripForPoolList = (item: RoomPoolItem): RoomPoolItem => ({
    id: item.id,
    auctionIndex: item.auctionIndex,
    name: item.name,
    role: item.role,
    country: item.country,
    isCapped: item.isCapped,
    isOverseas: item.isOverseas,
    set: item.set,
    basePrice: item.basePrice,
    auctionStatus: item.auctionStatus,
    specialization: item.specialization,
    bowlingCategory: item.bowlingCategory,
    battingStyle: item.battingStyle,
    bowlingStyle: item.bowlingStyle,
    stats: item.stats?.matches !== undefined ? { matches: item.stats.matches } : undefined,
    primaryImage: item.primaryImage || null,
    poolStatus: item.poolStatus,
    soldToTeamCode: item.soldToTeamCode,
    soldPriceLakh: item.soldPriceLakh,
  });

  return {
    roomId: state.roomId,
    total: finalList.length,
    counts,
    items: finalList.slice(offset, offset + limit).map(stripForPoolList),
  };
}

/** Re-wires updated primary portraits across a room's queue, active stage, upcoming ticker, squads, and transfers. */
export function syncRoomPlayerImages(
  state: RoomState,
  queue: Player[] | undefined,
  roomPurchases: Purchase[] | undefined,
  resolveImage: ImageResolverFn,
  playerId?: string,
): boolean {
  let changed = false;
  if (queue) {
    for (let i = 0; i < queue.length; i += 1) {
      const item = queue[i];
      if (!playerId || item.id === playerId) {
        queue[i] = { ...item, primaryImage: resolveImage(item.id, item.name) || null };
        changed = true;
      }
    }
  }
  if (state.currentAuction?.player && (!playerId || state.currentAuction.player.id === playerId)) {
    const p = state.currentAuction.player;
    state.currentAuction.player = { ...p, primaryImage: resolveImage(p.id, p.name) || null };
    changed = true;
  }
  if (state.upcomingPlayers?.length) {
    state.upcomingPlayers = state.upcomingPlayers.map((item) => {
      if (!playerId || item.id === playerId) {
        changed = true;
        return { ...item, primaryImage: resolveImage(item.id, item.name) || null };
      }
      return item;
    });
  }
  for (const team of state.teams) {
    for (const item of team.squad) {
      if (!playerId || item.playerId === playerId) {
        item.primaryImage = resolveImage(item.playerId, item.playerName) || null;
        changed = true;
      }
    }
  }
  for (const listing of state.transfers || []) {
    if (!playerId || listing.playerId === playerId) {
      listing.primaryImage = resolveImage(listing.playerId, listing.playerName) || null;
      changed = true;
    }
  }
  if (roomPurchases?.length) {
    for (const item of roomPurchases) {
      if (!playerId || item.playerId === playerId) {
        item.primaryImage = resolveImage(item.playerId, item.playerName) || null;
      }
    }
  }
  return changed;
}

/** Syncs newly added or edited player attributes across a room's queue, live stage, squads, and transfers. */
export function syncRoomPlayerData(
  state: RoomState,
  queue: Player[] | undefined,
  roomPurchases: Purchase[] | undefined,
  updated: Player,
  isNew: boolean,
  resolveImage?: ImageResolverFn,
): boolean {
  const enriched: Player = resolveImage
    ? { ...updated, primaryImage: resolveImage(updated.id, updated.name) || updated.primaryImage || null }
    : updated;
  let changed = false;

  if (queue) {
    const idx = queue.findIndex((item) => item.id === updated.id);
    if (idx >= 0) {
      const existing = queue[idx];
      queue[idx] = { ...existing, ...enriched, auctionIndex: existing.auctionIndex,
        ...(idx <= state.currentPlayerIndex ? { basePrice: existing.basePrice, isOverseas: existing.isOverseas } : {}) };
      changed = true;
    } else if (isNew && state.status !== "complete") {
      queue.push(enriched);
      state.queueLength = queue.length;
      if ((state.upcomingPlayers?.length ?? 0) < 3) {
        state.upcomingPlayers = queue.slice(state.currentPlayerIndex + 1, state.currentPlayerIndex + 4);
      }
      changed = true;
    }
  }

  if (state.currentAuction?.player.id === updated.id) {
    state.currentAuction.player = {
      ...state.currentAuction.player,
      ...enriched,
      auctionIndex: state.currentAuction.player.auctionIndex,
      basePrice: state.currentAuction.player.basePrice,
      isOverseas: state.currentAuction.player.isOverseas,
    };
    changed = true;
  }

  if (state.upcomingPlayers?.length) {
    state.upcomingPlayers = state.upcomingPlayers.map((item) =>
      item.id === updated.id ? { ...item, ...enriched, auctionIndex: item.auctionIndex } : item,
    );
  }

  for (const team of state.teams) {
    for (const member of team.squad) {
      if (member.playerId === updated.id) {
        member.playerName = enriched.name;
        member.role = enriched.role;
        member.country = enriched.country;

        member.specialization = enriched.specialization;
        member.bowlingCategory = enriched.bowlingCategory ?? null;
        if (enriched.primaryImage) member.primaryImage = enriched.primaryImage;
        changed = true;
      }
    }
  }

  for (const listing of state.transfers || []) {
    if (listing.playerId === updated.id) {
      listing.playerName = enriched.name;
      listing.role = enriched.role;
      listing.country = enriched.country;

      listing.specialization = enriched.specialization;
      if (enriched.primaryImage) listing.primaryImage = enriched.primaryImage;
      changed = true;
    }
  }

  if (roomPurchases?.length) {
    for (const item of roomPurchases) {
      if (item.playerId === updated.id) {
        item.playerName = enriched.name;
        item.role = enriched.role;
        item.country = enriched.country;

        item.specialization = enriched.specialization;
        item.bowlingCategory = enriched.bowlingCategory ?? null;
      }
    }
  }

  return changed;
}

/** Selects an eligible AI-controlled franchise within cap, overseas (8 max), and reserve constraints. */
export function pickEligibleAiTeam(
  state: RoomState,
  auction: CurrentAuction,
  maxValuation: number,
  settings: RoomSettings,
): Franchise | null {
  const nextBid = computeNextBidLakh(auction, settings);
  if (nextBid > maxValuation) return null;

  const eligible = state.teams.filter((team) => {
    if (!team.isAiControlled) return false;
    if (auction.highestTeamCode === team.code) return false;
    if (team.squad.length >= team.maxSquadSize) return false;
    const overseasCount = team.squad.filter((p) => p.isOverseas).length;
    if (auction.player.isOverseas && overseasCount >= team.maxOverseasPlayers) return false;
    const reserveNeeded = Math.max(0, 15 - team.squad.length - 1) * 30;
    return team.purseLakh - reserveNeeded >= nextBid;
  });

  if (!eligible.length) return null;
  return eligible[Math.floor(Math.random() * eligible.length)];
}
