import type { AuctionEvent, LotStateDelta, RoomState } from "../types.js";
import type { PersistedRoomSnapshot } from "./engineTypes.js";
import { appendRoomEvent, appendSystemChatRecord, buildAuditEventRecord, buildBidTickDelta, buildLotStateDelta, buildPresenceDelta, formatWebhookSummary } from "./engineBroadcasts.js";
import type { computeRoomStats } from "./poolQuery.js";
import { isAllowedWebhookDestination } from "./rules.js";
import type { MutationSession } from "./mutationSession.js";

/** Narrow application ports: publication neither owns room maps nor performs network I/O itself. */
interface PublicationContext {
  findRoom(roomId: string): RoomState | undefined;
  requireRoom(roomId: string): RoomState;
  hasRoom(roomId: string): boolean;
  exportRoomSnapshot(roomId: string, opts?: { omitDefaultQueue?: boolean }): PersistedRoomSnapshot | null;
  getState(roomId: string): RoomState;
  getSeatId(raw?: string | null): string | null;
  buildRoomStats(state: RoomState): ReturnType<typeof computeRoomStats>;
  advanceRevision(state: RoomState, forcePoolBump: boolean): void;
  totalBids(roomId: string): number;
  touchRoom(roomId: string): void;
  emit(event: string, ...args: unknown[]): boolean;
  deliverWebhook(url: string, payload: string): Promise<void>;
  mutation: MutationSession;
}

/** Owns versioned output, staged event buffering and bounded webhook dispatch. */
export class EnginePublication {
  private webhookInFlight = 0;
  private readonly pending = new Map<string, { broadcast: boolean }>();

  forgetRoom(roomId: string): void { this.pending.delete(roomId); }
  constructor(private readonly ctx:PublicationContext) {}

  emitAudit(
    roomId: string,
    eventType: string,
    actorSeat: string | null,
    payload: Record<string, unknown>,
    includeSnapshot: boolean,
  ): void {
    const state = this.ctx.findRoom(roomId);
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
    if (!this.ctx.mutation.bufferAudit(state.roomId, event)) this.ctx.emit("auditEvent", event);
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
    if (this.ctx.mutation.general?.roomId === state.roomId) {
      this.ctx.mutation.general.chats.push({ roomId: state.roomId, msg });
    } else {
      this.ctx.emit("chat", state.roomId, msg);
    }
  }

  dispatchWebhook(state: RoomState, event: string, data: Record<string, unknown>): void {
    const url = state.settings.webhookUrl;
    if (!url || !isAllowedWebhookDestination(url) || this.webhookInFlight >= 8) return;
    const summary = formatWebhookSummary(state.roomId, event, data);
    if (this.ctx.mutation.general?.roomId === state.roomId) {
      this.ctx.mutation.general.webhooks.push({ event, summary, data, url });
      return;
    }
    this.executeWebhook(state.roomId, url, event, summary, data);
  }

  executeWebhook(roomId: string, url: string, event: string, summary: string, data: Record<string, unknown>): void {
    if (this.webhookInFlight >= 8) return;
    this.webhookInFlight += 1;
    void this.ctx.deliverWebhook(url, JSON.stringify({ event, content: summary, text: summary, data, at: new Date().toISOString() }))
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
    const delta = buildBidTickDelta(state, auction, this.ctx.totalBids(state.roomId));
    if (recordActivity) this.ctx.touchRoom(state.roomId);
    if (this.ctx.mutation.bid?.roomId === state.roomId) {
      this.ctx.mutation.bid.delta = delta;
      return;
    }
    if (this.ctx.mutation.general?.roomId === state.roomId) { this.ctx.mutation.general.bidDelta = delta; return; }
    this.ctx.emit("bidTick", state.roomId, delta);
    this.ctx.emit("persist", state.roomId, this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  publishLotDelta(
    roomId: string,
    opts?: { includeUpcoming?: boolean; bidTimerSeconds?: number; soldPurchase?: LotStateDelta["soldPurchase"] },
  ): void {
    const state = this.ctx.requireRoom(roomId);
    this.ctx.advanceRevision(state, false);
    const delta = buildLotStateDelta(state, this.ctx.buildRoomStats(state), opts);
    if (this.ctx.mutation.general?.roomId === state.roomId) {
      this.ctx.mutation.general.shouldPublish = true;
      this.ctx.mutation.general.lotDeltas.push(delta);
      return;
    }
    this.ctx.emit("lotDelta", state.roomId, delta);
    this.ctx.emit("persist", state.roomId, this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  publishPresenceDelta(roomId: string): void {
    const state = this.ctx.requireRoom(roomId);
    this.ctx.advanceRevision(state, false);
    const delta = buildPresenceDelta(state, (raw) => this.ctx.getSeatId(raw));
    if (this.ctx.mutation.general?.roomId === state.roomId) {
      this.ctx.mutation.general.shouldPublish = true;
      this.ctx.mutation.general.presenceDeltas.push(delta);
      return;
    }
    this.ctx.emit("presence", state.roomId, delta);
    this.ctx.emit("persist", state.roomId, this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  publish(roomId: string, forcePoolBump = false, skipUpdateBroadcast = false): void {
    const state = this.ctx.requireRoom(roomId);
    this.ctx.advanceRevision(state, forcePoolBump);
    if(this.ctx.mutation.trade?.roomId===state.roomId)return;
    if(this.ctx.mutation.general?.roomId===state.roomId){
      this.ctx.mutation.general.shouldPublish = true;
      if (!skipUpdateBroadcast) this.ctx.mutation.general.broadcastUpdate = true;
      return;
    }
    const existing = this.pending.get(state.roomId);
    if (existing) {
      existing.broadcast ||= !skipUpdateBroadcast;
      return;
    }
    const pending = { broadcast: !skipUpdateBroadcast };
    this.pending.set(state.roomId, pending);
    queueMicrotask(() => {
      // Eviction/recreation must not publish an older room's queued output.
      if (this.pending.get(state.roomId) !== pending) return;
      this.pending.delete(state.roomId);
      if (this.ctx.hasRoom(state.roomId)) {
        if (pending.broadcast) this.ctx.emit("update", state.roomId, this.ctx.getState(state.roomId));
        this.ctx.emit("persist", state.roomId, this.ctx.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
      }
    });
  }
}
