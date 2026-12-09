import type { Franchise, Player, PlayerPrimaryImage, Purchase, RoomPoolResponse, RoomState } from "../types.js";
import { queryRoomPool, syncRoomPlayerData, syncRoomPlayerImages, type PoolQueryOptions } from "./poolQuery.js";
import { DEFAULT_TEAMS, EXPANSION_COLORS, MAX_TEAMS_PER_ROOM } from "./rules.js";

/** Evaluates rooms for idle auto-pause and eviction without mutating RoomState directly. */
export function collectIdleRoomActions(
  rooms: Map<string, RoomState>,
  lastActivityAt: Map<string, number>,
  lastDisconnectAt: Map<string, number>,
  roomCreatedAt: Map<string, number>,
  now: number,
  opts: { idleTtlMs: number; aiPauseMs: number; testTtlMs: number },
): { clearDisconnect: string[]; pauseIds: string[]; evictIds: string[] } {
  const clearDisconnect: string[] = [];
  const pauseIds: string[] = [];
  const evictIds: string[] = [];

  for (const [roomId, state] of rooms.entries()) {
    if (roomId === "STARTER") continue;
    const participants = state.participants || [];
    const connectedCount = participants.filter((p) => p.connected).length;
    const createdAt = roomCreatedAt.get(roomId) ?? lastActivityAt.get(roomId) ?? now;
    const isTest = Boolean(state.settings.isTestRoom) || roomId === "TEST";
    if (isTest && connectedCount < 3 && now - createdAt >= opts.testTtlMs) {
      evictIds.push(roomId);
      continue;
    }
    if (state.settings.isOpenMatchmaking && state.status !== "complete") {
      // Open matchmaking rooms use explicit lifecycle rules (waitingExpiresAt, inactivity, disbandAt) via tickRoom.
      continue;
    }
    if (connectedCount > 0) {
      clearDisconnect.push(roomId);
      continue;
    }

    const lastActive = lastActivityAt.get(roomId) ?? 0;
    const emptySince = lastDisconnectAt.get(roomId) ?? lastActive;
    if (
      state.status === "active" &&
      !state.paused &&
      state.currentAuction &&
      participants.length > 0 &&
      now - emptySince >= opts.aiPauseMs
    ) {
      pauseIds.push(roomId);
    }
    if (now - Math.max(lastActive, emptySince) >= opts.idleTtlMs) {
      evictIds.push(roomId);
    }
  }
  return { clearDisconnect, pauseIds, evictIds };
}

/** Validates and creates a new expansion franchise on a waiting room. */
export function addExpansionFranchise(
  state: RoomState,
  payload: { code: string; name: string; color?: string },
): Franchise {
  if (state.status !== "waiting") throw new Error("Expansion teams can only be added before the auction starts.");
  if (state.teams.length >= MAX_TEAMS_PER_ROOM) {
    throw new Error(`Maximum of ${MAX_TEAMS_PER_ROOM} teams per room reached.`);
  }
  const cleanCode = payload.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const cleanName = payload.name.trim().replace(/\s+/g, " ");
  if (cleanCode.length < 2 || cleanCode.length > 5) throw new Error("Team code must be 2–5 letters or numbers.");
  if (cleanName.length < 2 || cleanName.length > 32) throw new Error("Team name must be 2–32 characters.");
  if (state.teams.some((t) => t.code === cleanCode)) throw new Error(`Team code ${cleanCode} already exists in this room.`);
  if (state.teams.some((t) => t.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error(`Team name "${cleanName}" already exists in this room.`);
  }

  const extraIndex = Math.max(0, state.teams.length - DEFAULT_TEAMS.length);
  const team: Franchise = {
    code: cleanCode,
    name: cleanName,
    color: payload.color || EXPANSION_COLORS[extraIndex % EXPANSION_COLORS.length],
    purseLakh: state.settings.startingPurseLakh,
    spentLakh: 0,
    tradeNetLakh: 0,
    squad: [],
    maxSquadSize: state.settings.maxSquadSize,
    maxOverseasPlayers: state.settings.maxOverseasPlayers,
    ownerName: null,
    ownerParticipantId: null,
    isAiControlled: Boolean(state.settings.aiBotsEnabled),
  };
  state.teams.push(team);
  return team;
}

/** Applies idle auto-pause and eviction actions collected across active rooms. */
export function applyIdleSweep(
  rooms: Map<string, RoomState>,
  lastActivityAt: Map<string, number>,
  lastDisconnectAt: Map<string, number>,
  roomCreatedAt: Map<string, number>,
  now: number,
  opts: {
    idleTtlMs: number;
    aiPauseMs: number;
    testTtlMs: number;
    canEvict?: (roomId: string) => boolean;
    deferAutoPause?: boolean;
    autoPauseIds?: string[];
  },
  pauseIdleRoom: (roomId: string, now: number) => void,
  evictRoom: (roomId: string) => boolean,
): string[] {
  const { clearDisconnect, pauseIds, evictIds } = collectIdleRoomActions(
    rooms,
    lastActivityAt,
    lastDisconnectAt,
    roomCreatedAt,
    now,
    opts,
  );
  for (const roomId of clearDisconnect) lastDisconnectAt.delete(roomId);
  for (const roomId of pauseIds) {
    if (opts.deferAutoPause) opts.autoPauseIds?.push(roomId);
    else pauseIdleRoom(roomId, now);
  }
  const evicted: string[] = [];
  for (const roomId of evictIds) {
    if ((opts.canEvict?.(roomId) ?? true) && evictRoom(roomId)) evicted.push(roomId);
  }
  return evicted;
}

/** Queries a room's player pool with bounded LRU caching keyed by poolVersion. */
export function queryCachedRoomPool(
  state: RoomState,
  queues: Map<string, Player[]>,
  purchases: Map<string, Purchase[]>,
  unsold: Map<string, number[]>,
  poolResponseCache: Map<string, { version: number; data: RoomPoolResponse }>,
  opts: PoolQueryOptions = {},
): RoomPoolResponse {
  const id = state.roomId;
  const status = String(opts.status || "pending").toLowerCase();
  const category = String(opts.category || "all").toLowerCase();
  const query = String(opts.q || "").trim().toLowerCase().slice(0, 100);
  const sortBy = String(opts.sortBy || "order").toLowerCase();
  const offset = Math.max(0, Math.min(10000, Math.trunc(Number(opts.offset) || 0)));
  const limit = Math.min(24, Math.max(1, Math.trunc(Number(opts.limit) || 24)));
  const version = state.poolVersion || 1;
  const ids = opts.ids === undefined ? undefined : [...new Set(opts.ids.slice(0, 100))].sort();
  const set = String(opts.set ?? "").slice(0, 120);
  const origin = String(opts.origin ?? "all");
  const capped = String(opts.capped ?? "all").toLowerCase();
  const cacheKey = `${id}:${JSON.stringify([status, category, query, sortBy, offset, limit, set, origin, capped, ids])}`;
  const cached = poolResponseCache.get(cacheKey);
  if (cached && cached.version === version) {
    poolResponseCache.delete(cacheKey);
    poolResponseCache.set(cacheKey, cached);
    return cached.data;
  }
  const response = queryRoomPool(
    state,
    queues.get(id) || [],
    purchases.get(id) || [],
    unsold.get(id) || [],
    { ...opts, q: query, sortBy, offset, limit, set, origin, capped, ids },
  );
  if (poolResponseCache.size >= 120) {
    const first = poolResponseCache.keys().next().value;
    if (first !== undefined) poolResponseCache.delete(first);
  }
  poolResponseCache.set(cacheKey, { version, data: response });
  return response;
}

/** Propagates updated player images across all active rooms and publishes changed rooms. */
export function refreshRoomsPlayerImages(
  rooms: Map<string, RoomState>,
  queues: Map<string, Player[]>,
  purchases: Map<string, Purchase[]>,
  resolveImage: ((playerId: string, playerName?: string) => PlayerPrimaryImage | null) | undefined,
  publish: (roomId: string, forcePoolBump: boolean) => void,
  playerId?: string,
): void {
  if (!resolveImage) return;
  for (const [roomId, state] of rooms.entries()) {
    if (syncRoomPlayerImages(state, queues.get(roomId), purchases.get(roomId), resolveImage, playerId)) {
      publish(roomId, true);
    }
  }
}

/** Pushes an upserted canonical player into all active rooms and publishes changed rooms. */
export function syncRoomsPlayerUpsert(
  rooms: Map<string, RoomState>,
  queues: Map<string, Player[]>,
  purchases: Map<string, Purchase[]>,
  markCustomQueue: (roomId: string) => void,
  player: Player,
  isNew: boolean,
  resolveImage: ((playerId: string, playerName?: string) => PlayerPrimaryImage | null) | undefined,
  publish: (roomId: string, forcePoolBump: boolean) => void,
): void {
  for (const [roomId, state] of rooms.entries()) {
    if (syncRoomPlayerData(state, queues.get(roomId), purchases.get(roomId), player, isNew, resolveImage)) {
      markCustomQueue(roomId);
      publish(roomId, true);
    }
  }
}
