import { randomUUID } from "node:crypto";
import type { Server } from "socket.io";
import type { AuctionEngine, EngineAuditEvent, PersistedRoomSnapshot } from "../auction/engine.js";
import { getParticipantTokenId } from "./participantSession.js";
import type { CacheClient } from "./redisCache.js";
import type { SupabaseStore } from "./supabaseStore.js";

const FANOUT_CHANNEL = "boundary:ws:fanout";

export type CoordinatorFanoutMessage = {
  originInstanceId: string;
  type: "update" | "bidTick" | "chat" | "revoke";
  roomId: string;
  payload: unknown;
};

/**
 * Coordinates multi-instance auction safety:
 *  - Per-room distributed mutex + Redis snapshot read/write barrier for multi-writer safety
 *  - Per-room short-TTL tick leases so only one instance advances timers or places AI bids
 *  - Cross-instance WebSocket fan-out and session revocation enforcement via Redis Pub/Sub
 */
export class RoomCoordinator {
  readonly instanceId: string;
  private draining=false;
  beginDrain(): void { this.draining=true; }
  async waitForMutations(): Promise<void> { await Promise.allSettled([...this.localChains.values()]); }
  private localChains = new Map<string, Promise<unknown>>();
  private revokedTokens = new Set<string>();
  private tickLeasesUntil = new Map<string, number>();
  private tickBusyRooms = new Set<string>();
  private unsubscribeFanout: (() => Promise<void>) | null = null;
  private onLocalRevokeCallbacks = new Set<(tokenId: string, reason: string) => void>();

  constructor(
    private readonly deps: {
      engine: AuctionEngine;
      cache: CacheClient;
      supabase: SupabaseStore;
      instanceId?: string;
      canMutate?:()=>boolean;
      onAuditEvent?: (event: EngineAuditEvent) => void;
    },
  ) {
    this.instanceId = deps.instanceId || process.env.RENDER_INSTANCE_ID || randomUUID();
  }

  async init(io?: Server): Promise<void> {
    const { engine, cache, supabase } = this.deps;
    if (supabase.enabled) {
      try {
        const active = await supabase.loadActiveRevokedSessions();
        for (const row of active) {
          this.revokedTokens.add(row.token_id);
          await cache.markRevoked(row.token_id, 24 * 3600);
        }
      } catch (err) {
        console.warn("Could not preload revoked sessions:", err instanceof Error ? err.message : err);
      }
    }

    this.unsubscribeFanout = await cache.subscribe(FANOUT_CHANNEL, (raw) => {
      try {
        const msg = JSON.parse(raw) as CoordinatorFanoutMessage;
        if (!msg || msg.originInstanceId === this.instanceId) return;
        if (msg.type === "revoke") {
          const data = (msg.payload || {}) as { tokenId?: string; reason?: string };
          if (data.tokenId) {
            this.revokedTokens.add(data.tokenId);
            for (const cb of this.onLocalRevokeCallbacks) cb(data.tokenId, data.reason || "Session revoked.");
          }
          return;
        }
        if (!io) return;
        const hasListeners = (io.sockets.adapter.rooms.get(msg.roomId)?.size || 0) > 0;
        if (!hasListeners) return;
        if (msg.type === "update") io.to(msg.roomId).emit("room:state", msg.payload);
        else if (msg.type === "bidTick") io.to(msg.roomId).emit("room:bid_tick", msg.payload);
        else if (msg.type === "chat") io.to(msg.roomId).emit("room:chat", msg.payload);
      } catch {
        /* ignore malformed pubsub message */
      }
    });

    if (this.deps.onAuditEvent) {
      engine.on("auditEvent", this.deps.onAuditEvent);
    }
  }

  onTokenRevoked(cb: (tokenId: string, reason: string) => void): () => void {
    this.onLocalRevokeCallbacks.add(cb);
    return () => { this.onLocalRevokeCallbacks.delete(cb); };
  }

  async publishFanout(type: CoordinatorFanoutMessage["type"], roomId: string, payload: unknown): Promise<void> {
    const msg: CoordinatorFanoutMessage = {
      originInstanceId: this.instanceId,
      type,
      roomId: roomId.trim().toUpperCase(),
      payload,
    };
    await this.deps.cache.publish(FANOUT_CHANNEL, JSON.stringify(msg));
  }

  async revokeToken(rawToken: string, roomId: string, seatId: string | null, reason = "Session revoked"): Promise<void> {
    const tokenId = getParticipantTokenId(rawToken);
    if (!tokenId) return;
    this.revokedTokens.add(tokenId);
    const expiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
    await this.deps.cache.markRevoked(tokenId, 30 * 24 * 3600);
    if (this.deps.supabase.enabled) {
      await this.deps.supabase.revokeSession({
        tokenId,
        roomId: roomId.trim().toUpperCase(),
        seatId,
        reason,
        expiresAt,
      });
    }
    for (const cb of this.onLocalRevokeCallbacks) cb(tokenId, reason);
    await this.publishFanout("revoke", roomId, { tokenId, reason });
  }

  async isTokenRevoked(rawToken: string): Promise<boolean> {
    const tokenId = getParticipantTokenId(rawToken);
    if (!tokenId) return false;
    if (this.revokedTokens.has(tokenId)) return true;
    if (await this.deps.cache.isRevoked(tokenId)) {
      this.revokedTokens.add(tokenId);
      return true;
    }
    if (this.deps.supabase.enabled && this.deps.cache.mode === "memory") {
      try {
        if (await this.deps.supabase.isSessionRevoked(tokenId)) {
          this.revokedTokens.add(tokenId);
          return true;
        }
      } catch { /* degrade safely when DB check fails transiently */ }
    }
    return false;
  }

  /** Serializes a room mutation locally and across instances via Redis lock + version barrier. */
  async withRoomMutation<T>(
    roomId: string,
    fn: () => Promise<T> | T,
    opts?: { skipPreRead?: boolean },
  ): Promise<T> {
    if(this.deps.canMutate && !this.deps.canMutate()) throw new Error("Storage backlog; mutations temporarily unavailable.");
    if(this.deps.cache.mode==="redis"&&!this.deps.cache.isConnected())throw new Error("Shared coordination unavailable; retry shortly.");
    if(this.draining) throw new Error("Server is restarting; retry shortly.");
    const id = roomId.trim().toUpperCase();
    const prev = this.localChains.get(id) || Promise.resolve();
    const task = prev.catch(() => undefined).then(() => this.runLockedMutation(id, fn, opts));
    this.localChains.set(id, task);
    try {
      return await task;
    } finally {
      if (this.localChains.get(id) === task) this.localChains.delete(id);
    }
  }

  private async runLockedMutation<T>(
    id: string,
    fn: () => Promise<T> | T,
    opts?: { skipPreRead?: boolean },
  ): Promise<T> {
    const lockKey = `boundary:lock:${id}`;
    const lockToken = `${this.instanceId}:${randomUUID()}`;
    let acquired = false;
    const deadline = Date.now() + 1500;
    let delayMs = 15;

    while (Date.now() < deadline) {
      if (await this.deps.cache.acquireLock(lockKey, lockToken, 30000)) {
        acquired = true;
        break;
      }
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs = Math.min(80, Math.round(delayMs * 1.5));
    }
    if (!acquired) {
      throw new Error("Room is temporarily busy on another node. Please retry.");
    }

    try {
      if (!opts?.skipPreRead) {
        const sharedSnap = this.deps.cache.getSharedJson ? await this.deps.cache.getSharedJson<PersistedRoomSnapshot>(`boundary:room:${id}`) : await this.deps.cache.getJson<PersistedRoomSnapshot>(`boundary:room:${id}`);
        if (sharedSnap?.state && (sharedSnap.state.version ?? 0) > this.deps.engine.getRoomVersion(id)) {
          this.deps.engine.replaceRoomSnapshot(sharedSnap);
        }
      }
      const before=this.deps.engine.getRoomVersion(id);
      const result=await fn();
      const changed=this.deps.engine.getRoomVersion(id)!==before;
      const updated=changed?this.deps.engine.exportRoomSnapshot(id):null;
      if (updated) {
        // Finalization must reach durable storage before reporting success.
        if(updated.state.status==="complete" && this.deps.supabase.enabled)await this.deps.supabase.saveRoomSnapshot(id,updated,"complete");
        const ttl=updated.state.status==="complete"?1200:6*3600;
        if(this.deps.cache.commitRoomSnapshot){if(!await this.deps.cache.commitRoomSnapshot(`boundary:room:${id}`,lockKey,lockToken,updated,ttl))throw new Error("Shared state confirmation failed; refresh before retrying.");}
        else await this.deps.cache.setJson(`boundary:room:${id}`,updated,ttl);
      }
      return result;
    } finally {
      await this.deps.cache.releaseLock(lockKey, lockToken);
    }
  }

  /** Runs periodic ticks across rooms while enforcing single-owner Redis tick leases. */
  async runTickCycle(now = Date.now()): Promise<void> {
    if(this.draining || (this.deps.cache.mode==="redis"&&!this.deps.cache.isConnected())) return;
    const ids = this.deps.engine.listRoomIds();
    for (const id of ids) {
      if (this.tickBusyRooms.has(id)||!this.deps.engine.needsTick(id,now)) continue;
      const state = this.deps.engine.getRoomVersion(id);
      if (!state) continue;
      const cachedLeaseUntil = this.tickLeasesUntil.get(id) || 0;
      if (now < cachedLeaseUntil) {
        this.tickBusyRooms.add(id);
        void this.withRoomMutation(id,()=>this.deps.engine.tickRoom(id,now)).catch(()=>undefined).finally(()=>this.tickBusyRooms.delete(id));
        continue;
      }
      this.tickBusyRooms.add(id);
      const wasHeld = this.tickLeasesUntil.has(id);
      void (async () => {
        try {
          const granted = await this.deps.cache.acquireOrRenewLease(`boundary:ticklease:${id}`, this.instanceId, 8000);
          if (granted) {
            if (!wasHeld) {
              const sharedSnap = await this.deps.cache.getJson<PersistedRoomSnapshot>(`boundary:room:${id}`);
              if (sharedSnap?.state && (sharedSnap.state.version ?? 0) > this.deps.engine.getRoomVersion(id)) {
                this.deps.engine.replaceRoomSnapshot(sharedSnap);
              }
            }
            this.tickLeasesUntil.set(id, Date.now() + 3000);
            await this.withRoomMutation(id,()=>this.deps.engine.tickRoom(id,Date.now())).catch(()=>undefined);
          } else {
            this.tickLeasesUntil.delete(id);
          }
        } finally {
          this.tickBusyRooms.delete(id);
        }
      })();
    }
    this.deps.engine.sweepIdleRooms(now);
  }

  async close(): Promise<void> {
    if (this.unsubscribeFanout) {
      await this.unsubscribeFanout();
      this.unsubscribeFanout = null;
    }
    this.localChains.clear();
    this.onLocalRevokeCallbacks.clear();
  }
}
