import type { RoomState } from "../types.js";
import type { EngineAuditEvent, PersistedRoomSnapshot, PreparedBid, PreparedGeneral, PreparedTrade } from "./engineTypes.js";
import { applyPreparedRoomMaps, captureAndCloneRoomMaps, restoreCapturedRoomMaps, type RoomMapSet } from "./roomStoreBags.js";

function restoreEntry<T>(map: Map<string, T>, id: string, value: T | undefined): void {
  if (value === undefined) map.delete(id);
  else map.set(id, value);
}

/** Stages a trade command against isolated room and ledger clones. */
export function runPreparedTradeMutation<T>(
  maps: RoomMapSet,
  id: string,
  original: RoomState,
  fn: () => T,
  exportCompact: (roomId: string) => PersistedRoomSnapshot | null,
  setStagedTrade: (stage: { roomId: string; events: EngineAuditEvent[] } | null) => void,
  invalidatePoolCache: (roomId: string) => void,
): PreparedTrade<T> {
  const ledger = maps.purchases.get(id) || [];
  const beforeVersion = original.version || 0;
  const digest = maps.lastPoolDigest.get(id);
  const previousAi = maps.aiNextActionAt.get(id);
  const previousAiStep = maps.aiStepStartedAt.get(id);
  const previousActivity = maps.lastActivityAt.get(id);
  const events: EngineAuditEvent[] = [];
  maps.rooms.set(id, structuredClone(original));
  maps.purchases.set(id, structuredClone(ledger));
  setStagedTrade({ roomId: id, events });
  try {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") {
      throw new Error("Trade domain commands must be synchronous.");
    }
    const snapshot = (maps.rooms.get(id)?.version || 0) !== beforeVersion ? exportCompact(id) : null;
    return { result, snapshot, events, beforeVersion, aiNextActionAt: maps.aiNextActionAt.get(id), aiStepStartedAt: maps.aiStepStartedAt.get(id) };
  } finally {
    setStagedTrade(null);
    maps.rooms.set(id, original);
    maps.purchases.set(id, ledger);
    if (digest === undefined) maps.lastPoolDigest.delete(id);
    else maps.lastPoolDigest.set(id, digest);
    restoreEntry(maps.aiNextActionAt, id, previousAi);
    restoreEntry(maps.aiStepStartedAt, id, previousAiStep);
    restoreEntry(maps.lastActivityAt, id, previousActivity);
    invalidatePoolCache(id);
  }
}

/** Stages only the fields touched by a synchronous human bid. */
export function runPreparedBidMutation<T>(
  maps: RoomMapSet,
  id: string,
  original: RoomState,
  fn: () => T,
  exportCompact: (roomId: string) => PersistedRoomSnapshot | null,
  setStagedBid: (stage: { roomId: string; events: EngineAuditEvent[]; delta?: PreparedBid<T>["delta"] } | null) => void,
): PreparedBid<T> {
  const previousTotal = maps.totalBidsByRoom.get(id);
  const previousAi = maps.aiNextActionAt.get(id);
  const previousAiStep = maps.aiStepStartedAt.get(id);
  const previousActivity = maps.lastActivityAt.get(id);
  const staged: RoomState = {
    ...original,
    currentAuction: original.currentAuction ? { ...original.currentAuction } : original.currentAuction,
    events: [...original.events],
    auctionBidCounts: original.auctionBidCounts ? { ...original.auctionBidCounts } : undefined,
  };
  const events: EngineAuditEvent[] = [];
  maps.rooms.set(id, staged);
  const stage: { roomId: string; events: EngineAuditEvent[]; delta?: PreparedBid<T>["delta"] } = { roomId: id, events };
  setStagedBid(stage);
  try {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") {
      throw new Error("Bid commands must be synchronous.");
    }
    const snapshot = exportCompact(id);
    if (!stage.delta || !snapshot || snapshot.state.version !== (original.version ?? 0) + 1) {
      throw new Error("Bid did not produce a valid state transition.");
    }
    return {
      result,
      beforeVersion: original.version ?? 0,
      snapshot,
      state: staged,
      delta: stage.delta,
      events,
      aiNextActionAt: maps.aiNextActionAt.get(id),
      aiStepStartedAt: maps.aiStepStartedAt.get(id),
    };
  } finally {
    setStagedBid(null);
    maps.rooms.set(id, original);
    if (previousTotal === undefined) maps.totalBidsByRoom.delete(id); else maps.totalBidsByRoom.set(id, previousTotal);
    if (previousAi === undefined) maps.aiNextActionAt.delete(id); else maps.aiNextActionAt.set(id, previousAi);
    if (previousAiStep === undefined) maps.aiStepStartedAt.delete(id); else maps.aiStepStartedAt.set(id, previousAiStep);
    if (previousActivity === undefined) maps.lastActivityAt.delete(id); else maps.lastActivityAt.set(id, previousActivity);
  }
}

/** Stages a general room mutation against isolated state copies and defers side effects. */
export function runPreparedGeneralMutation<T>(
  maps: RoomMapSet,
  id: string,
  fn: () => T,
  exportCompact: (roomId: string) => PersistedRoomSnapshot | null,
  setStagedGeneral: (stage: {
    roomId: string;
    events: EngineAuditEvent[];
    chats: PreparedGeneral<T>["chats"];
    purchases: PreparedGeneral<T>["purchases"];
    webhooks: PreparedGeneral<T>["webhooks"];
    bidDelta?: PreparedGeneral<T>["bidDelta"];
    lotDeltas: PreparedGeneral<T>["lotDeltas"];
    presenceDeltas: PreparedGeneral<T>["presenceDeltas"];
    shouldPublish: boolean;
    broadcastUpdate: boolean;
    createdPersist?: PersistedRoomSnapshot | null;
  } | null) => void,
  invalidatePoolCache: (roomId: string) => void,
): PreparedGeneral<T> {
  const cap = captureAndCloneRoomMaps(maps, id);
  const beforeVersion = cap.original?.version || 0;
  const stage = {
    roomId: id,
    events: [] as EngineAuditEvent[],
    chats: [] as PreparedGeneral<T>["chats"],
    purchases: [] as PreparedGeneral<T>["purchases"],
    webhooks: [] as PreparedGeneral<T>["webhooks"],
    lotDeltas: [] as PreparedGeneral<T>["lotDeltas"],
    presenceDeltas: [] as PreparedGeneral<T>["presenceDeltas"],
    shouldPublish: false,
    broadcastUpdate: false,
    bidDelta: undefined as PreparedGeneral<T>["bidDelta"],
    createdPersist: undefined as PreparedGeneral<T>["createdPersist"],
    disbandReason: undefined as string | undefined,
  };
  setStagedGeneral(stage);
  try {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") {
      throw new Error("Coordinated room commands must be synchronous.");
    }
    const changed = (maps.rooms.get(id)?.version || 0) !== beforeVersion;
    const snapshot = changed ? exportCompact(id) : null;
    return {
      roomId: id,
      result,
      beforeVersion,
      snapshot,
      stagedState: maps.rooms.get(id),
      stagedPurchases: maps.purchases.get(id),
      stagedUnsold: maps.unsold.get(id),
      stagedTotalBids: maps.totalBidsByRoom.get(id),
      stagedQueue: maps.queues.get(id),
      stagedAiStrategySeed: maps.aiStrategySeeds.get(id),
      stagedAiNextActionAt: maps.aiNextActionAt.get(id),
      stagedAiStepStartedAt: maps.aiStepStartedAt.get(id),
      stagedLastActivityAt: maps.lastActivityAt.get(id),
      stagedLastDisconnectAt: maps.lastDisconnectAt.get(id),
      stagedRoomCreatedAt: maps.roomCreatedAt.get(id),
      stagedPasscodeHash: maps.roomPasscodes.get(id),
      stagedPoolDigest: maps.lastPoolDigest.get(id),
      events: stage.events,
      chats: stage.chats,
      purchases: stage.purchases,
      webhooks: stage.webhooks,
      bidDelta: stage.bidDelta,
      lotDeltas: stage.lotDeltas,
      presenceDeltas: stage.presenceDeltas,
      shouldPublish: stage.shouldPublish,
      broadcastUpdate: stage.broadcastUpdate,
      createdPersist: stage.createdPersist,
      disbandReason: stage.disbandReason,
    };
  } finally {
    setStagedGeneral(null);
    restoreCapturedRoomMaps(maps, id, cap);
    invalidatePoolCache(id);
  }
}

export { applyPreparedRoomMaps };

/** Applies a committed PreparedBid onto engine maps and returns its roomId. */
export function applyCommittedBid<T>(
  maps: RoomMapSet,
  prepared: PreparedBid<T>,
  touchRoom: (roomId: string) => void,
  emit: (event: string, ...args: unknown[]) => void,
): void {
  const id = prepared.snapshot.state.roomId;
  maps.rooms.set(id, prepared.state);
  maps.totalBidsByRoom.set(id, prepared.snapshot.totalBids);
  if (prepared.aiNextActionAt === undefined) maps.aiNextActionAt.delete(id);
  else maps.aiNextActionAt.set(id, prepared.aiNextActionAt);
  restoreEntry(maps.aiStepStartedAt, id, prepared.aiStepStartedAt);
  if (!prepared.isSystemActor) touchRoom(id);
  for (const event of prepared.events) emit("auditEvent", event);
  emit("bidTick", id, prepared.delta);
  emit("persist", id, prepared.snapshot, true);
}

/** Emits all deferred side effects after a PreparedGeneral mutation commits. */
export function emitCommittedGeneralOutputs<T>(
  prepared: PreparedGeneral<T>,
  sharedCommitted: boolean,
  emit: (event: string, ...args: unknown[]) => void,
  getState: (roomId: string) => RoomState,
  executeWebhook: (roomId: string, url: string, event: string, summary: string, data: Record<string, unknown>) => void,
): void {
  const id = prepared.roomId;
  for (const event of prepared.events) emit("auditEvent", event);
  for (const item of prepared.purchases) emit("purchase", item.roomId, item.purchase);
  for (const item of prepared.chats) emit("chat", item.roomId, item.msg);
  if (prepared.bidDelta) emit("bidTick", id, prepared.bidDelta);
  if (prepared.shouldPublish && prepared.broadcastUpdate) {
    emit("update", id, getState(id));
  } else {
    for (const delta of prepared.lotDeltas) emit("lotDelta", id, delta);
    for (const delta of prepared.presenceDeltas) emit("presence", id, delta);
  }
  const persistSnap = prepared.snapshot ?? prepared.createdPersist;
  if (persistSnap && (prepared.shouldPublish || prepared.bidDelta || prepared.createdPersist)) {
    emit("persist", id, persistSnap, sharedCommitted);
  }
  for (const hook of prepared.webhooks) {
    executeWebhook(id, hook.url, hook.event, hook.summary, hook.data);
  }
}
