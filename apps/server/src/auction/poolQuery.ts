import type {
  Player,
  PlayerPrimaryImage,
  Purchase,
  RoomPoolItem,
  RoomPoolResponse,
  RoomState,
  RoomStats,
} from "../types.js";
import { poolCategoryMask, POOL_CATEGORIES } from "./rules.js";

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
  const needsHistory=purchases.some(p=>p.auctionPriceLakh===undefined||!p.auctionTeamCode);
  const traded=new Set<string>();
  if(needsHistory){
    for(const t of state.transfers??[])if(t.status==="sold")traded.add(t.playerId);
    for(const s of state.swaps??[])if(s.status==="accepted"){traded.add(s.fromPlayerId);traded.add(s.toPlayerId);}
  }
  for (const p of purchases) {
    const price=p.auctionPriceLakh??(!traded.has(p.playerId)?p.priceLakh:undefined);
    const originalTeam=p.auctionTeamCode??(!traded.has(p.playerId)?p.teamCode:undefined);
    if(price!==undefined&&originalTeam&&(!topSale||price>topSale.priceLakh))topSale={playerName:p.playerName,teamCode:originalTeam,priceLakh:price};
  }
  // Cold completed snapshots omit unsold indices. Championship counts are immutable.
  const completedProcessed=state.status==="complete" ? state.result?.processedLots : undefined;
  const processedCount=completedProcessed!==undefined&&completedProcessed>=purchases.length
    ? completedProcessed : purchases.length + unsoldList.length;
  return {
    soldCount: purchases.length,
    unsoldCount: processedCount - purchases.length,
    processedCount,
    remainingCount: Math.max(0, state.queueLength - processedCount),
    totalSpentLakh,
    totalRemainingPurseLakh,
    totalBids,
    topSale,
  };
}

export type PoolQueryOptions={status?:string;category?:string;q?:string;sortBy?:string;limit?:number;offset?:number;set?:string;origin?:string;capped?:string;ids?:string[]};

const playerMetaCache = new WeakMap<Player, { search: string; mask: number }>();
function getPlayerMeta(player: Player): { search: string; mask: number } {
  let cached = playerMetaCache.get(player);
  if (!cached) {
    cached = {
      search: `${player.name}\0${player.set}\0${player.country}\0${player.specialization || ""}`.toLowerCase(),
      mask: poolCategoryMask(player),
    };
    playerMetaCache.set(player, cached);
  }
  return cached;
}

// Rank names once per queue and retain the original stable order for equal
// collation keys. Check the names themselves: admin edits replace entries in
// place, so array identity or length alone is not a safe invalidation key.
const nameRankCache = new WeakMap<readonly Player[], { names: string[]; ranks: number[] }>();
function getNameRanks(queue: readonly Player[]): readonly number[] {
  const cached = nameRankCache.get(queue);
  if (cached && cached.names.length === queue.length && queue.every((p, i) => p.name === cached.names[i])) {
    return cached.ranks;
  }
  const names = queue.map(p => p.name);
  const ordered = names.map((_, i) => i).sort((a, b) => names[a].localeCompare(names[b]) || a - b);
  const ranks = new Array<number>(names.length);
  ordered.forEach((idx, rank) => { ranks[idx] = rank; });
  nameRankCache.set(queue, { names, ranks });
  return ranks;
}

/** Auction-order queries scan once and retain only the requested page; other sorts retain matches. */
export function queryRoomPool(
  state: RoomState,
  queue: Player[],
  purchases: Purchase[],
  unsoldIndices: number[],
  opts: PoolQueryOptions = {},
): RoomPoolResponse {
  const unsoldSet = new Set(unsoldIndices);
  const purchaseByIdx = new Map<number, Purchase>();
  for (const p of purchases) purchaseByIdx.set(p.playerIndex, p);

  const status = String(opts.status || "pending").toLowerCase();
  const category = String(opts.category || "all").toLowerCase();
  const query = String(opts.q || "").trim().toLowerCase();
  const sortBy = String(opts.sortBy || "order").toLowerCase();
  const activeAuction = state.status==="active"&&state.currentAuction?.status === "active";
  const offset=Math.max(0,Math.trunc(Number(opts.offset)||0));
  const limit=Math.min(24,Math.max(1,Math.trunc(Number(opts.limit)||24)));
  const sorted= ["base-desc","base-asc","name","matches"].includes(sortBy);
  const setFilter=opts.set??"";
  const origin=opts.origin??"all";
  const cappedFilter=String(opts.capped||"all").toLowerCase();
  const ids=opts.ids!==undefined?new Set(opts.ids):null;
  const categoryIndex=POOL_CATEGORIES.indexOf(category as typeof POOL_CATEGORIES[number]);
  const setStats=new Map<string,{name:string;total:number;pending:number;sold:number;unsold:number;firstLot:number;lastLot:number}>();
  let total=0;
  let nextSet:string|null=null;

  let pendingCount = 0;
  let soldCount = 0;
  let unsoldCount = 0;
  let batsmen = 0;
  let bowlers = 0;
  let allRounders = 0;
  let wicketkeepers = 0;
  let spin = 0;
  let pace = 0;

  const nameRanks = sortBy === "name" ? getNameRanks(queue) : null;
  const matched: Array<{ player: Player; poolStatus: RoomPoolItem["poolStatus"]; bought?: Purchase; queueIndex: number }> = [];

  for (let idx = 0; idx < queue.length; idx += 1) {
    const player = queue[idx];
    if(nextSet===null&&idx>state.currentPlayerIndex&&player.set!==state.currentAuction?.player.set)nextSet=player.set;
    const bought = purchaseByIdx.get(player.auctionIndex);
    const poolStatus: RoomPoolItem["poolStatus"] = bought
      ? "sold"
      : unsoldSet.has(player.auctionIndex)
        ? "unsold"
        : idx === state.currentPlayerIndex && activeAuction
          ? "active"
          : "pending";

    let group=setStats.get(player.set);
    if(!group){group={name:player.set,total:0,pending:0,sold:0,unsold:0,firstLot:idx+1,lastLot:idx+1};setStats.set(player.set,group);}
    group.total++;group.lastLot=idx+1;
    if(poolStatus==="active"||poolStatus==="pending")group.pending++;else group[poolStatus]++;
    if (poolStatus === "sold") soldCount += 1;
    else if (poolStatus === "unsold") unsoldCount += 1;
    else pendingCount += 1;

    const statusMatches =
      status === "pending"
        ? poolStatus === "pending" || poolStatus === "active"
        : status === "sold"
          ? poolStatus === "sold"
          : status === "unsold"
            ? poolStatus === "unsold"
            : true;

    if (!statusMatches || (setFilter&&player.set!==setFilter) || (origin==="overseas"&&!player.isOverseas)||(origin==="domestic"&&player.isOverseas)||(cappedFilter==="capped"&&!player.isCapped)||(cappedFilter==="uncapped"&&player.isCapped)||(ids&&!ids.has(player.id)))continue;
    const meta = getPlayerMeta(player);
    if (query && !meta.search.includes(query)) {
      continue;
    }

    const mask = meta.mask;
    if(mask&1)batsmen++;if(mask&2)bowlers++;if(mask&4)allRounders++;if(mask&8)wicketkeepers++;if(mask&16)spin++;if(mask&32)pace++;
    if (categoryIndex<0 || (mask&(1<<categoryIndex))) {
      if(sorted||(total>=offset&&total<offset+limit))matched.push({player,poolStatus,bought,queueIndex:idx});
      total++;
    }
  }

  if (sortBy === "base-desc") {
    matched.sort((a, b) => b.player.basePrice - a.player.basePrice || a.player.auctionIndex - b.player.auctionIndex);
  } else if (sortBy === "base-asc") {
    matched.sort((a, b) => a.player.basePrice - b.player.basePrice || a.player.auctionIndex - b.player.auctionIndex);
  } else if (sortBy === "name") {
    matched.sort((a, b) => nameRanks![a.queueIndex] - nameRanks![b.queueIndex]);
  } else if (sortBy === "matches") {
    matched.sort((a, b) => (b.player.stats?.matches ?? 0) - (a.player.stats?.matches ?? 0) || a.player.auctionIndex - b.player.auctionIndex);
  }



  // Project minimal display fields only for the paginated slice
  const items: RoomPoolItem[] = (sorted?matched.slice(offset,offset+limit):matched).map(({ player, poolStatus, bought }) => ({
    id: player.id,
    auctionIndex: player.auctionIndex,
    name: player.name,
    role: player.role,
    country: player.country,
    isCapped: player.isCapped,
    isOverseas: player.isOverseas,
    set: player.set,
    basePrice: player.basePrice,
    auctionStatus: player.auctionStatus,
    specialization: player.specialization,
    bowlingCategory: player.bowlingCategory,
    battingStyle: player.battingStyle,
    bowlingStyle: player.bowlingStyle,
    stats: player.stats?.matches !== undefined ? { matches: player.stats.matches } : undefined,
    primaryImage: player.primaryImage || null,
    poolStatus,
    soldToTeamCode: bought ? bought.teamCode : null,
    soldPriceLakh: bought ? bought.priceLakh : null,
  }));

  return {
    roomId: state.roomId,
    total,
    sets:[...setStats.values()],
    currentSet:state.currentAuction?.player.set??null,
    nextSet,
    counts: {
      pending: pendingCount,
      sold: soldCount,
      unsold: unsoldCount,
      all: queue.length,
      batsmen,
      bowlers,
      allRounders,
      wicketkeepers,
      spin,
      pace,
    },
    items,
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
