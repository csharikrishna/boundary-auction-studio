import type { AuctionEvent, BidTickDelta, LotStateDelta, Purchase, RoomState } from "../types.js";
import type { EngineAuditEvent, PersistedRoomSnapshot, StagedGeneralBuffer } from "./engineTypes.js";
import { appendRoomEvent, appendSystemChatRecord, buildAuditEventRecord, buildBidTickDelta, buildLotStateDelta, buildPresenceDelta, formatWebhookSummary } from "./engineBroadcasts.js";
import type { computeRoomStats } from "./poolQuery.js";
import { isAllowedWebhookDestination } from "./rules.js";
import { deliverWebhook } from "../infra/webhookDelivery.js";

/** Shared live maps and staging accessors; no copied state or independent authority. */
interface PublicationContext {
  rooms: Map<string,RoomState>;
  purchases: Map<string,Purchase[]>;
  unsold: Map<string,number[]>;
  totalBidsByRoom: Map<string,number>;
  lastPoolDigest: Map<string,string>;
  pendingPublishRooms: Set<string>;
  readonly stagedTrade: {roomId:string;events:EngineAuditEvent[]}|null;
  readonly stagedBid: {roomId:string;events:EngineAuditEvent[];delta?:BidTickDelta}|null;
  readonly stagedGeneral: StagedGeneralBuffer|null;
  requireRoom(roomId:string):RoomState;
  exportRoomSnapshot(roomId:string,opts?:{omitDefaultQueue?:boolean}):PersistedRoomSnapshot|null;
  getState(roomId:string):RoomState;
  getSeatId(raw?:string|null):string|null;
  buildRoomStats(state:RoomState):ReturnType<typeof computeRoomStats>;
  invalidatePoolCache(roomId:string):void;
  touchRoom(roomId:string):void;
  emit(event:string,...args:unknown[]):boolean;
}

/** Owns versioned output, staged event buffering and bounded webhook dispatch. */
export class EnginePublication {
  private webhookInFlight=0;
  constructor(private readonly ctx:PublicationContext) {}

  emitAudit(
    roomId: string,
    eventType: string,
    actorSeat: string | null,
    payload: Record<string, unknown>,
    includeSnapshot: boolean,
  ): void {
    const state = this.ctx.rooms.get(roomId.toUpperCase());
    if (!state) return;
    const event = buildAuditEventRecord(
      state.roomId,
      state.version || 1,
      eventType,
      actorSeat,
      payload,
      includeSnapshot,
      () => this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }),
    );
    if (this.ctx.stagedTrade?.roomId === state.roomId) this.ctx.stagedTrade.events.push(event);
    else if (this.ctx.stagedBid?.roomId === state.roomId) this.ctx.stagedBid.events.push(event);
    else if (this.ctx.stagedGeneral?.roomId === state.roomId) this.ctx.stagedGeneral.events.push(event);
    else this.ctx.emit("auditEvent", event);
  }

  addEvent(
    roomId: string,
    type: string,
    message: string,
    extra: Partial<Pick<AuctionEvent, "teamCode" | "playerName" | "priceLakh">> = {},
  ): void {
    appendRoomEvent(this.ctx.requireRoom(roomId), type, message, extra);
  }

  addSystemChat(roomId: string, message: string): void {
    const state = this.ctx.requireRoom(roomId);
    const msg = appendSystemChatRecord(state, message);
    if (this.ctx.stagedGeneral?.roomId === state.roomId) {
      this.ctx.stagedGeneral.chats.push({ roomId: state.roomId, msg });
    } else {
      this.ctx.emit("chat", state.roomId, msg);
    }
  }

  dispatchWebhook(state: RoomState, event: string, data: Record<string, unknown>): void {
    const url = state.settings.webhookUrl;
    if (!url || !isAllowedWebhookDestination(url) || this.webhookInFlight >= 8) return;
    const summary = formatWebhookSummary(state.roomId, event, data);
    if (this.ctx.stagedGeneral?.roomId === state.roomId) {
      this.ctx.stagedGeneral.webhooks.push({ event, summary, data, url });
      return;
    }
    this.executeWebhook(state.roomId, url, event, summary, data);
  }

  executeWebhook(roomId: string, url: string, event: string, summary: string, data: Record<string, unknown>): void {
    if (this.webhookInFlight >= 8) return;
    this.webhookInFlight += 1;
    void deliverWebhook(url, JSON.stringify({ event, content: summary, text: summary, data, at: new Date().toISOString() }))
      .catch(() => { console.warn("Webhook delivery failed for room", roomId); })
      .finally(() => { this.webhookInFlight -= 1; });
  }

  publishBidDelta(roomId: string, recordActivity = true): void {
    const state = this.ctx.requireRoom(roomId);
    const auction = state.currentAuction;
    if (!auction) {
      this.publish(roomId);
      return;
    }
    state.version = (state.version || 0) + 1;
    const delta = buildBidTickDelta(state, auction, this.ctx.totalBidsByRoom.get(state.roomId) || 0);
    if (recordActivity) this.ctx.touchRoom(state.roomId);
    if (this.ctx.stagedBid?.roomId === state.roomId) {
      this.ctx.stagedBid.delta = delta;
      return;
    }
    if (this.ctx.stagedGeneral?.roomId === state.roomId) { this.ctx.stagedGeneral.bidDelta = delta; return; }
    this.ctx.emit("bidTick", state.roomId, delta);
    this.ctx.emit("persist", state.roomId, this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  private bumpVersionAndPool(state: RoomState, forcePoolBump = false): void {
    this.ctx.touchRoom(state.roomId);
    state.version = (state.version || 0) + 1;
    const poolDigest = `${this.ctx.purchases.get(state.roomId)?.length || 0}:${this.ctx.unsold.get(state.roomId)?.length || 0}:${state.currentPlayerIndex}:${state.currentAuction?.status || ""}:${state.status}`;
    if (forcePoolBump || this.ctx.lastPoolDigest.get(state.roomId) !== poolDigest) {
      this.ctx.lastPoolDigest.set(state.roomId, poolDigest);
      state.poolVersion = (state.poolVersion || 1) + 1;
      this.ctx.invalidatePoolCache(state.roomId);
    }
  }

  publishLotDelta(
    roomId: string,
    opts?: { includeUpcoming?: boolean; bidTimerSeconds?: number; soldPurchase?: LotStateDelta["soldPurchase"] },
  ): void {
    const state = this.ctx.requireRoom(roomId);
    this.bumpVersionAndPool(state, false);
    const delta = buildLotStateDelta(state, this.ctx.buildRoomStats(state), opts);
    if (this.ctx.stagedGeneral?.roomId === state.roomId) {
      this.ctx.stagedGeneral.shouldPublish = true;
      this.ctx.stagedGeneral.lotDeltas.push(delta);
      return;
    }
    this.ctx.emit("lotDelta", state.roomId, delta);
    this.ctx.emit("persist", state.roomId, this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  publishPresenceDelta(roomId: string): void {
    const state = this.ctx.requireRoom(roomId);
    this.bumpVersionAndPool(state, false);
    const delta = buildPresenceDelta(state, (raw) => this.ctx.getSeatId(raw));
    if (this.ctx.stagedGeneral?.roomId === state.roomId) {
      this.ctx.stagedGeneral.shouldPublish = true;
      this.ctx.stagedGeneral.presenceDeltas.push(delta);
      return;
    }
    this.ctx.emit("presence", state.roomId, delta);
    this.ctx.emit("persist", state.roomId, this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  publish(roomId: string, forcePoolBump = false, skipUpdateBroadcast = false): void {
    const state = this.ctx.requireRoom(roomId);
    this.bumpVersionAndPool(state, forcePoolBump);
    if(this.ctx.stagedTrade?.roomId===state.roomId)return;
    if(this.ctx.stagedGeneral?.roomId===state.roomId){
      this.ctx.stagedGeneral.shouldPublish = true;
      if (!skipUpdateBroadcast) this.ctx.stagedGeneral.broadcastUpdate = true;
      return;
    }
    if (this.ctx.pendingPublishRooms.has(state.roomId)) return;
    this.ctx.pendingPublishRooms.add(state.roomId);
    queueMicrotask(() => {
      this.ctx.pendingPublishRooms.delete(state.roomId);
      if (this.ctx.rooms.has(state.roomId)) {
        if (!skipUpdateBroadcast) this.ctx.emit("update", state.roomId, this.ctx.getState(state.roomId));
        this.ctx.emit("persist", state.roomId, this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
      }
    });
  }
}
