import type { RoomState } from "../types.js";
import type { EngineAuditEvent, PersistedRoomSnapshot, PreparedBid, PreparedGeneral, PreparedTrade } from "./engineTypes.js";
import type { BidCandidate, GeneralCandidate, TradeCandidate } from "./roomMutationStore.js";

/** Stages a trade command against isolated room and ledger clones. */
export function runPreparedTradeMutation<T>(
  candidate: TradeCandidate,
  id: string,
  fn: () => T,
  exportCompact: (roomId: string) => PersistedRoomSnapshot | null,
  setStagedTrade: (stage: { roomId: string; events: EngineAuditEvent[] } | null) => void,
  invalidatePoolCache: (roomId: string) => void,
): PreparedTrade<T> {
  const { beforeVersion } = candidate;
  const events: EngineAuditEvent[] = [];
  setStagedTrade({ roomId: id, events });
  try {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") {
      throw new Error("Trade domain commands must be synchronous.");
    }
    const snapshot = candidate.version() !== beforeVersion ? exportCompact(id) : null;
    return { result, snapshot, events, beforeVersion, ...candidate.timing() };
  } finally {
    setStagedTrade(null);
    candidate.rollback();
    invalidatePoolCache(id);
  }
}

/** Stages only the fields touched by a synchronous human bid. */
export function runPreparedBidMutation<T>(
  candidate: BidCandidate,
  id: string,
  fn: () => T,
  exportCompact: (roomId: string) => PersistedRoomSnapshot | null,
  setStagedBid: (stage: { roomId: string; events: EngineAuditEvent[]; delta?: PreparedBid<T>["delta"] } | null) => void,
): PreparedBid<T> {
  const { state: staged, beforeVersion } = candidate;
  const events: EngineAuditEvent[] = [];
  const stage: { roomId: string; events: EngineAuditEvent[]; delta?: PreparedBid<T>["delta"] } = { roomId: id, events };
  setStagedBid(stage);
  try {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === "function") {
      throw new Error("Bid commands must be synchronous.");
    }
    const snapshot = exportCompact(id);
    if (!stage.delta || !snapshot || snapshot.state.version !== beforeVersion + 1) {
      throw new Error("Bid did not produce a valid state transition.");
    }
    return {
      result,
      beforeVersion,
      snapshot,
      state: staged,
      delta: stage.delta,
      events,
      ...candidate.timing(),
    };
  } finally {
    setStagedBid(null);
    candidate.rollback();
  }
}

/** Stages a general room mutation against isolated state copies and defers side effects. */
export function runPreparedGeneralMutation<T>(
  candidate: GeneralCandidate,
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
  const { beforeVersion } = candidate;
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
    const changed = candidate.version() !== beforeVersion;
    const snapshot = changed ? exportCompact(id) : null;
    if (snapshot) {
      const terminal = [...stage.events].reverse().find(event => event.version === snapshot.state.version);
      const singleReplayable = stage.events.length === 1 && terminal && (terminal.eventType === "BID_PLACED" || terminal.eventType === "CHAT_SENT");
      if (!singleReplayable && !terminal?.snapshot) {
        if (terminal) terminal.snapshot = snapshot;
        else stage.events.push({ roomId: id, version: snapshot.state.version!, eventType: "STATE_CHECKPOINT", actorSeat: null, payload: {}, snapshot });
      }
    }
    return {
      roomId: id,
      result,
      beforeVersion,
      snapshot,
      ...candidate.fields(),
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
    candidate.rollback();
    invalidatePoolCache(id);
  }
}

/** Emits committed bid outputs after storage installs candidate state. */
export function emitCommittedBidOutputs<T>(
  prepared: PreparedBid<T>,
  touchRoom: (roomId: string) => void,
  emit: (event: string, ...args: unknown[]) => void,
): void {
  const id = prepared.snapshot.state.roomId;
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
