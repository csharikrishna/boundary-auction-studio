import { createHash, randomInt } from "node:crypto";
import type { Player, Purchase, RoomState } from "../types.js";
import type { PersistedRoomSnapshot, PreparedGeneral } from "./engineTypes.js";
import { buildQueue } from "./rules.js";
import { resolveRoomEvidenceProvider } from "./ai/playerEvidence.js";

export interface RoomMapSet {
  rooms: Map<string, RoomState>;
  queues: Map<string, Player[]>;
  purchases: Map<string, Purchase[]>;
  unsold: Map<string, number[]>;
  totalBidsByRoom: Map<string, number>;
  aiStrategySeeds: Map<string, number>;
  aiNextActionAt: Map<string, number>;
  aiStepStartedAt: Map<string, number>;
  lastActivityAt: Map<string, number>;
  lastDisconnectAt: Map<string, number>;
  roomCreatedAt: Map<string, number>;
  roomPasscodes: Map<string, string>;
  lastPoolDigest: Map<string, string>;
}

export interface RoomSnapshotCapture {
  existed: boolean;
  original?: RoomState;
  prevPurchases?: Purchase[];
  prevUnsold?: number[];
  prevTotalBids?: number;
  prevQueue?: Player[];
  prevAiSeed?: number;
  prevAiNext?: number;
  prevAiStepStart?: number;
  prevActivity?: number;
  prevDisconnect?: number;
  prevCreated?: number;
  prevPasscode?: string;
  prevDigest?: string;
}

/** Captures per-room map entries and clones mutable state/ledgers for isolated execution. */
export function captureAndCloneRoomMaps(maps: RoomMapSet, id: string): RoomSnapshotCapture {
  const existed = maps.rooms.has(id);
  const original = maps.rooms.get(id);
  const prevPurchases = maps.purchases.get(id);
  const prevUnsold = maps.unsold.get(id);
  const cap: RoomSnapshotCapture = {
    existed,
    original,
    prevPurchases,
    prevUnsold,
    prevTotalBids: maps.totalBidsByRoom.get(id),
    prevQueue: maps.queues.get(id),
    prevAiSeed: maps.aiStrategySeeds.get(id),
    prevAiNext: maps.aiNextActionAt.get(id),
    prevAiStepStart: maps.aiStepStartedAt.get(id),
    prevActivity: maps.lastActivityAt.get(id),
    prevDisconnect: maps.lastDisconnectAt.get(id),
    prevCreated: maps.roomCreatedAt.get(id),
    prevPasscode: maps.roomPasscodes.get(id),
    prevDigest: maps.lastPoolDigest.get(id),
  };
  if (existed && original) {
    maps.rooms.set(id, structuredClone(original));
    maps.purchases.set(id, structuredClone(prevPurchases || []));
    maps.unsold.set(id, [...(prevUnsold || [])]);
  }
  return cap;
}

/** Restores original per-room map entries after staging finishes or throws. */
export function restoreCapturedRoomMaps(maps: RoomMapSet, id: string, cap: RoomSnapshotCapture): void {
  if (cap.existed && cap.original) {
    maps.rooms.set(id, cap.original);
    if (cap.prevPurchases === undefined) maps.purchases.delete(id); else maps.purchases.set(id, cap.prevPurchases);
    if (cap.prevUnsold === undefined) maps.unsold.delete(id); else maps.unsold.set(id, cap.prevUnsold);
    if (cap.prevTotalBids === undefined) maps.totalBidsByRoom.delete(id); else maps.totalBidsByRoom.set(id, cap.prevTotalBids);
    if (cap.prevQueue === undefined) maps.queues.delete(id); else maps.queues.set(id, cap.prevQueue);
    if (cap.prevAiSeed === undefined) maps.aiStrategySeeds.delete(id); else maps.aiStrategySeeds.set(id, cap.prevAiSeed);
    if (cap.prevAiNext === undefined) maps.aiNextActionAt.delete(id); else maps.aiNextActionAt.set(id, cap.prevAiNext);
    if (cap.prevAiStepStart === undefined) maps.aiStepStartedAt.delete(id); else maps.aiStepStartedAt.set(id, cap.prevAiStepStart);
    if (cap.prevActivity === undefined) maps.lastActivityAt.delete(id); else maps.lastActivityAt.set(id, cap.prevActivity);
    if (cap.prevDisconnect === undefined) maps.lastDisconnectAt.delete(id); else maps.lastDisconnectAt.set(id, cap.prevDisconnect);
    if (cap.prevCreated === undefined) maps.roomCreatedAt.delete(id); else maps.roomCreatedAt.set(id, cap.prevCreated);
    if (cap.prevPasscode === undefined) maps.roomPasscodes.delete(id); else maps.roomPasscodes.set(id, cap.prevPasscode);
    if (cap.prevDigest === undefined) maps.lastPoolDigest.delete(id); else maps.lastPoolDigest.set(id, cap.prevDigest);
    return;
  }
  maps.rooms.delete(id);
  maps.queues.delete(id);
  maps.purchases.delete(id);
  maps.unsold.delete(id);
  maps.totalBidsByRoom.delete(id);
  maps.aiStrategySeeds.delete(id);
  maps.aiNextActionAt.delete(id);
  maps.aiStepStartedAt.delete(id);
  maps.lastActivityAt.delete(id);
  maps.lastDisconnectAt.delete(id);
  maps.roomCreatedAt.delete(id);
  maps.roomPasscodes.delete(id);
  maps.lastPoolDigest.delete(id);
}

/** Commits staged per-room map entries after shared storage confirmation succeeds. */
export function applyPreparedRoomMaps<T>(maps: RoomMapSet, id: string, prepared: PreparedGeneral<T>): void {
  if (prepared.stagedState) maps.rooms.set(id, prepared.stagedState);
  if (prepared.stagedPurchases !== undefined) maps.purchases.set(id, prepared.stagedPurchases);
  if (prepared.stagedUnsold !== undefined) maps.unsold.set(id, prepared.stagedUnsold);
  if (prepared.stagedTotalBids !== undefined) maps.totalBidsByRoom.set(id, prepared.stagedTotalBids);
  if (prepared.stagedQueue !== undefined) maps.queues.set(id, prepared.stagedQueue);
  if (prepared.stagedAiStrategySeed !== undefined) maps.aiStrategySeeds.set(id, prepared.stagedAiStrategySeed);
  if (prepared.stagedAiNextActionAt !== undefined) maps.aiNextActionAt.set(id, prepared.stagedAiNextActionAt);
  else maps.aiNextActionAt.delete(id);
  if (prepared.stagedAiStepStartedAt !== undefined) maps.aiStepStartedAt.set(id, prepared.stagedAiStepStartedAt);
  else maps.aiStepStartedAt.delete(id);
  if (prepared.stagedLastActivityAt !== undefined) maps.lastActivityAt.set(id, prepared.stagedLastActivityAt);
  if (prepared.stagedLastDisconnectAt !== undefined) maps.lastDisconnectAt.set(id, prepared.stagedLastDisconnectAt);
  else maps.lastDisconnectAt.delete(id);
  if (prepared.stagedRoomCreatedAt !== undefined) maps.roomCreatedAt.set(id, prepared.stagedRoomCreatedAt);
  if (prepared.stagedPasscodeHash !== undefined) maps.roomPasscodes.set(id, prepared.stagedPasscodeHash);
  if (prepared.stagedPoolDigest !== undefined) maps.lastPoolDigest.set(id, prepared.stagedPoolDigest);
}

/** Removes all per-room state entries from engine maps during room eviction. */
export function deleteRoomFromMaps(maps: RoomMapSet, id: string): void {
  maps.rooms.delete(id);
  maps.queues.delete(id);
  maps.purchases.delete(id);
  maps.unsold.delete(id);
  maps.totalBidsByRoom.delete(id);
  maps.aiStrategySeeds.delete(id);
  maps.aiNextActionAt.delete(id);
  maps.aiStepStartedAt.delete(id);
  maps.lastActivityAt.delete(id);
  maps.lastDisconnectAt.delete(id);
  maps.roomCreatedAt.delete(id);
  maps.roomPasscodes.delete(id);
  maps.lastPoolDigest.delete(id);
}

// Default queues are only mutated for portraits; gameplay updates mark them custom.
const queueFingerprints = new WeakMap<readonly Player[], string>();
const retainedCatalogues = new Map<string, readonly Player[]>();
const MAX_RETAINED_CATALOGUES = 16;

export function registerCatalogueVersion(queue: readonly Player[]): string {
  const fp = queueFingerprint(queue);
  if (!retainedCatalogues.has(fp)) {
    if (retainedCatalogues.size >= MAX_RETAINED_CATALOGUES) {
      const oldest = retainedCatalogues.keys().next().value;
      if (oldest !== undefined) retainedCatalogues.delete(oldest);
    }
    retainedCatalogues.set(fp, queue.map(p => structuredClone(p)));
  }
  return fp;
}

export function resolveCatalogueVersion(fingerprint: string): Player[] | null {
  const stored = retainedCatalogues.get(fingerprint);
  return stored ? stored.map(p => structuredClone(p)) : null;
}
export function queueFingerprint(queue: readonly Player[]): string {
  const cached = queueFingerprints.get(queue);
  if (cached) return cached;
  const hash = createHash("sha256");
  for (const player of queue) {
    const { primaryImage: _image, ...fields } = player;
    hash.update(JSON.stringify(Object.entries(fields).filter(([,v])=>v !== undefined).sort(([a],[b])=>a.localeCompare(b))));
    hash.update("\n");
  }
  const result = hash.digest("hex");
  queueFingerprints.set(queue, result);
  return result;
}

/** Serializes a clone-safe PersistedRoomSnapshot, optionally omitting the deterministic queue. */
export function buildExportSnapshot(
  maps: RoomMapSet,
  id: string,
  customQueueRooms: Set<string>,
  opts?: { omitDefaultQueue?: boolean },
): import("./engineTypes.js").PersistedRoomSnapshot | null {
  const state = maps.rooms.get(id);
  if (!state) return null;
  const passcodeHash = maps.roomPasscodes.get(id);
  const isComplete = state.status === "complete";
  const omitQueue = Boolean(opts?.omitDefaultQueue && !isComplete && !customQueueRooms.has(id));
  return {
    state: structuredClone(state),
    purchases: structuredClone(maps.purchases.get(id) || []),
    unsoldIndices: isComplete ? [] : [...(maps.unsold.get(id) || [])],
    totalBids: maps.totalBidsByRoom.get(id) || 0,
    ...(omitQueue ? { queueFingerprint: queueFingerprint(maps.queues.get(id) || []) } : { queue: isComplete ? [] : [...(maps.queues.get(id) || [])] }),
    ...(!isComplete && customQueueRooms.has(id) ? { customQueue: true as const } : {}),
    aiStrategySeed: isComplete ? undefined : maps.aiStrategySeeds.get(id),
    aiPolicyVersion: isComplete || !maps.aiStrategySeeds.has(id) ? undefined : 2,
    ...(passcodeHash ? { passcodeHash } : {}),
  };
}

/** Stores a newly initialized room and its supporting collections in engine maps. */
export function storeNewRoomInMaps(
  maps: RoomMapSet,
  roomId: string,
  state: RoomState,
  queue: Player[],
  passcodeHash?: string,
): void {
  if (state.settings.isPrivate && passcodeHash) {
    maps.roomPasscodes.set(roomId, passcodeHash);
  }
  maps.rooms.set(roomId, state);
  if (state.settings.aiBotsEnabled) maps.aiStrategySeeds.set(roomId, randomInt(0, 2**32));
  maps.queues.set(roomId, queue);
  maps.purchases.set(roomId, []);
  maps.unsold.set(roomId, []);
  maps.totalBidsByRoom.set(roomId, 0);
  maps.roomCreatedAt.set(roomId, Date.now());
}

/** Hydrates a PersistedRoomSnapshot into engine maps with cold-restore timer safety. */
export function applySnapshotToMaps(
  maps: RoomMapSet,
  snapshotData: PersistedRoomSnapshot,
  _isColdRestore: boolean,
  defaultPlayers: Player[],
  enrichPlayer: (player: Player) => Player,
): string {
  const state = structuredClone(snapshotData.state);
  // Validate before changing any engine maps. Legacy snapshots retain their
  // historical default semantics; drain them before replacing the default.
  if (state.status !== "complete" && state.evidenceVersion !== undefined) resolveRoomEvidenceProvider(state.evidenceVersion);
  const id = state.roomId.toUpperCase();
  const defaultQueue = buildQueue(defaultPlayers, state.settings.auctionMode).map((player) => enrichPlayer(player));
  registerCatalogueVersion(defaultQueue);
  let queue: Player[];
  if (snapshotData.queue) {
    queue = snapshotData.queue;
  } else if (snapshotData.queueFingerprint) {
    if (queueFingerprint(defaultQueue) === snapshotData.queueFingerprint) {
      queue = defaultQueue;
    } else {
      const retained = resolveCatalogueVersion(snapshotData.queueFingerprint);
      if (!retained) throw new Error("Auction catalogue mismatch; restore the original catalogue or full queue checkpoint.");
      queue = retained;
    }
  } else {
    if (typeof state.queueLength === "number" && state.status !== "complete" && state.queueLength !== defaultQueue.length) {
      throw new Error("Legacy compact snapshot catalogue mismatch; queue length does not match.");
    }
    queue = defaultQueue;
  }
  if (state.settings.aiBotsEnabled && state.status !== "complete") {
    const seed = snapshotData.aiStrategySeed;
    if (typeof seed === "number" && Number.isInteger(seed) && seed >= 0 && seed < 2**32) maps.aiStrategySeeds.set(id, seed);
    else maps.aiStrategySeeds.set(id, createHash("sha256").update("legacy-ai:" + id).digest().readUInt32BE(0));
  } else maps.aiStrategySeeds.delete(id);
  maps.aiNextActionAt.delete(id);
  maps.aiStepStartedAt.delete(id);
  if (snapshotData.passcodeHash) maps.roomPasscodes.set(id, snapshotData.passcodeHash);
  state.queueLength = state.status === "complete" && snapshotData.queue?.length === 0 ? state.queueLength : queue.length;
  if (state.settings.aiBotsEnabled && state.status === "active" && !state.paused && state.currentAuction?.status === "active") {
    const step = state.currentAuction.deadlineAt - state.settings.bidTimerSeconds * 1000;
    maps.aiStepStartedAt.set(id, step);
    maps.aiNextActionAt.set(id, Math.min(state.currentAuction.deadlineAt, step + 250));
  }
  if (!state.transfers) state.transfers = [];
  if (!state.swaps) state.swaps = [];
  maps.rooms.set(id, state);
  maps.queues.set(id, queue);
  maps.purchases.set(id, structuredClone(snapshotData.purchases || []));
  maps.unsold.set(id, [...(snapshotData.unsoldIndices || [])]);
  maps.totalBidsByRoom.set(id, snapshotData.totalBids || 0);
  if (!maps.roomCreatedAt.has(id)) maps.roomCreatedAt.set(id, Date.now());
  return id;
}
