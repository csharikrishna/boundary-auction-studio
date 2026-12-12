import { randomUUID } from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import type { Server } from "socket.io";
import { OPEN_ROOM_TOMBSTONE_TTL_SECONDS } from "../auction/engineTypes.js";
import type { AuctionEngine, EngineAuditEvent, PersistedRoomSnapshot } from "../auction/engine.js";
import { getCredentialExpirySeconds, getParticipantTokenId } from "./participantSession.js";
import type { CacheClient } from "./redisCache.js";
import type { SupabaseStore, RevocationRecord } from "./supabaseStore.js";

type PendingRoomAction = PersistedRoomSnapshot | { kind: "disband"; reason: string } | { kind: "revocation"; snapshot: PersistedRoomSnapshot; beforeVersion: number; record: RevocationRecord };

const FANOUT_CHANNEL = "boundary:ws:fanout";

export type CoordinatorFanoutMessage = {
  originInstanceId: string;
  type: "update" | "bidTick" | "lotDelta" | "presence" | "chat" | "revoke" | "disbanded";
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
  // Non-durable mode has no database from which to reconcile an ambiguous outcome.
  private blockedTradeRooms=new Set<string>();
  beginDrain(): void { this.draining=true; }
  async waitForMutations(): Promise<void> { await Promise.allSettled([...this.localChains.values()]); }
  private localChains = new Map<string, Promise<unknown>>();
  private queuedByRoom = new Map<string, number>();
  private queuedMutations = 0;
  // Admission limits bound retained command closures during contention or storage outages.
  private readonly maxQueuedPerRoom = 32;
  private readonly maxQueuedTotal = 512;
  private revokedTokens = new Map<string, number>();
  private readonly maxLocalRevokedTokens = 5000;
  private revocationRestore: Promise<void> | null = null;
  private tickLeasesUntil = new Map<string, number>();
  private tickBusyRooms = new Set<string>();
  private lastPresenceSweepAt = new Map<string, number>();
  private presenceBusyRooms = new Set<string>();
  private unsubscribeFanout: (() => Promise<void>) | null = null;
  private fanoutListener: ((raw: string) => void) | null = null;
  private onLocalRevokeCallbacks = new Set<(tokenId: string, reason: string) => void>();

  constructor(
    private readonly deps: {
      engine: AuctionEngine;
      cache: CacheClient;
      supabase: SupabaseStore;
      instanceId?: string;
      canMutate?:(roomId: string)=>boolean;
      canEvict?: (roomId: string) => boolean;
      onAuditEvent?: (event: EngineAuditEvent) => void;
    },
  ) {
    this.instanceId = deps.instanceId || process.env.RENDER_INSTANCE_ID || randomUUID();
    deps.engine.on("evict",(id:string)=>{this.tickLeasesUntil.delete(id);this.lastPresenceSweepAt.delete(id);});
  }

  private rememberRevokedToken(tokenId: string, ttlSeconds = 3600): void {
    if (!tokenId) return;
    const now = Date.now();
    if (this.revokedTokens.size >= this.maxLocalRevokedTokens) {
      for (const [k, exp] of this.revokedTokens) if (exp <= now) this.revokedTokens.delete(k);
      if (this.revokedTokens.size >= this.maxLocalRevokedTokens && (this.deps.cache.mode === "redis" || this.deps.supabase.enabled)) {
        const oldest = this.revokedTokens.keys().next().value;
        if (oldest !== undefined) this.revokedTokens.delete(oldest);
      }
    }
    const expiresAt = now + Math.max(60, ttlSeconds) * 1000;
    this.revokedTokens.set(tokenId, Math.max(this.revokedTokens.get(tokenId) ?? 0, expiresAt));
  }

  private hasLocalRevokedToken(tokenId: string): boolean {
    const exp = this.revokedTokens.get(tokenId);
    if (!exp) return false;
    if (exp <= Date.now()) { this.revokedTokens.delete(tokenId); return false; }
    return true;
  }

  async renewPresenceLease(roomId: string, participantId: string, connectionId: string, ttlMs = 45_000): Promise<number> {
    return (await this.deps.cache.renewPresenceLease?.(roomId, participantId, connectionId, this.instanceId, ttlMs)) ?? 1;
  }

  async releasePresenceLease(roomId: string, participantId: string, connectionId: string): Promise<number> {
    return (await this.deps.cache.releasePresenceLease?.(roomId, participantId, connectionId, this.instanceId)) ?? 0;
  }

  async countActivePresence(roomId: string, participantId: string): Promise<number> {
    return (await this.deps.cache.countActivePresence?.(roomId, participantId)) ?? 0;
  }

  /** Reconciles participants whose distributed presence leases expired without a disconnect callback. */
  async reconcilePresence(roomId: string): Promise<void> {
    const id = roomId.trim().toUpperCase();
    const connectedIds = this.deps.engine.getConnectedParticipantIds?.(id) ?? [];
    if (!connectedIds.length) return;
    for (const pid of connectedIds) {
      const tracked = this.deps.cache.mode === "redis" || Boolean(this.deps.cache.wasPresenceTracked?.(id, pid));
      if (!tracked) continue;
      if ((await this.countActivePresence(id, pid)) > 0) continue;
      await this.withRoomMutation(
        id,
        () => {
          this.deps.engine.setParticipantConnection(id, pid, false);
        },
        {
          authorize: async () => {
            if ((await this.countActivePresence(id, pid)) > 0) {
              throw new Error("Presence still active.");
            }
          },
        },
      ).catch(() => undefined);
    }
  }

  private async ensureRevocationIndex(): Promise<void> {
    const { cache, supabase } = this.deps;
    if (!supabase.enabled || !cache.readRevocationStatus || !cache.restoreRevocationIndex) return;
    if (this.revocationRestore) return this.revocationRestore;
    const work = async () => {
      if (await cache.readRevocationStatus!("") === "ready") return;
      const lock = "boundary:revocation-index:restore-lock";
      const owner = randomUUID();
      const deadline = Date.now() + 2000;
      do {
        if (await cache.acquireLock(lock, owner, 30000)) {
          try {
            if (await cache.readRevocationStatus!("") === "ready") return;
            const active = await supabase.loadActiveRevokedSessions();
            const rows = active.map(row => ({
              tokenId: row.token_id,
              ttlSeconds: Math.ceil((Date.parse(row.expires_at) - Date.now()) / 1000),
            })).filter(row => row.ttlSeconds > 0);
            if (!await cache.restoreRevocationIndex!(owner, rows)) throw new Error("Revocation restore lease lost.");
            return;
          } finally { await cache.releaseLock(lock, owner); }
        }
        if (await cache.readRevocationStatus!("") === "ready") return;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      throw new Error("Revocation index is restoring; retry shortly.");
    };
    this.revocationRestore = work().finally(() => { this.revocationRestore = null; });
    return this.revocationRestore;
  }

  async init(io?: Server): Promise<void> {
    const { engine, cache, supabase } = this.deps;
    if (supabase.enabled) {
      try {
        if (cache.readRevocationStatus && cache.restoreRevocationIndex) {
          await this.ensureRevocationIndex();
        } else {
          const active = await supabase.loadActiveRevokedSessions();
          for (const row of active) {
            const ttl = Math.ceil((Date.parse(row.expires_at) - Date.now()) / 1000);
            if (ttl <= 0) continue;
            this.rememberRevokedToken(row.token_id, ttl);
            await cache.markRevoked(row.token_id, ttl);
          }
        }
      } catch (err) {
        console.warn("Could not preload revoked sessions:", err instanceof Error ? err.message : err);
      }
    }

    this.fanoutListener = (raw: string) => {
      try {
        const msg = JSON.parse(raw) as CoordinatorFanoutMessage;
        if (!msg || msg.originInstanceId === this.instanceId) return;
        if (msg.type === "revoke") {
          const data = (msg.payload || {}) as { tokenId?: string; reason?: string };
          if (data.tokenId) {
            this.rememberRevokedToken(data.tokenId, 3600);
            for (const cb of this.onLocalRevokeCallbacks) cb(data.tokenId, data.reason || "Session revoked.");
          }
          return;
        }
        if (!io) return;
        const hasListeners = (io.sockets.adapter.rooms.get(msg.roomId)?.size || 0) > 0;
        if (!hasListeners) return;
        if (msg.type === "update") io.to(msg.roomId).emit("room:state", msg.payload);
        else if (msg.type === "bidTick") io.to(msg.roomId).emit("room:bid_tick", msg.payload);
        else if (msg.type === "lotDelta") io.to(msg.roomId).emit("room:lot_delta", msg.payload);
        else if (msg.type === "presence") io.to(msg.roomId).emit("room:presence", msg.payload);
        else if (msg.type === "chat") io.to(msg.roomId).emit("room:chat", msg.payload);
        else if (msg.type === "disbanded") io.to(msg.roomId).emit("room:disbanded", msg.payload);
      } catch {
        /* ignore malformed pubsub message */
      }
    };
    this.unsubscribeFanout = await cache.subscribe(FANOUT_CHANNEL, this.fanoutListener);

    if (this.deps.onAuditEvent) {
      engine.on("auditEvent", this.deps.onAuditEvent);
    }
  }

  onTokenRevoked(cb: (tokenId: string, reason: string) => void): () => void {
    this.onLocalRevokeCallbacks.add(cb);
    return () => { this.onLocalRevokeCallbacks.delete(cb); };
  }

  async isRoomDisbanded(roomId: string): Promise<boolean> {
    return Boolean(await this.deps.cache.isRoomDisbanded?.(roomId.trim().toUpperCase()));
  }

  async publishFanout(type: CoordinatorFanoutMessage["type"], roomId: string, payload: unknown): Promise<void> {
    // A sole local subscriber discards our own envelope. Avoid encoding it.
    // Redis, unknown cache implementations, revocations and peers keep the original path.
    if (type !== "revoke" && this.deps.cache.mode === "memory" && this.unsubscribeFanout && this.fanoutListener && this.deps.cache.hasOtherLocalSubscribers?.(FANOUT_CHANNEL,this.fanoutListener) === false) return;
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
    const ttlSeconds = getCredentialExpirySeconds(rawToken);
    this.rememberRevokedToken(tokenId, ttlSeconds);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    await this.deps.cache.markRevoked(tokenId, ttlSeconds);
    if (this.deps.supabase.enabled) {
      await this.deps.supabase.revokeSession({
        tokenId,
        roomId: roomId.trim().toUpperCase(),
        seatId,
        reason,
        expiresAt,
      });
      // Reassert after durable acknowledgement in case Redis restarted during the DB write.
      await this.deps.cache.markRevoked(tokenId, ttlSeconds);
    }
    for (const cb of this.onLocalRevokeCallbacks) cb(tokenId, reason);
    await this.publishFanout("revoke", roomId, { tokenId, reason });
  }

  private async publishCommittedRevocation(record: RevocationRecord): Promise<void> {
    await this.deps.cache.markRevoked(record.tokenId, Math.max(60, Math.ceil((Date.parse(record.expiresAt)-Date.now())/1000)));
    this.rememberRevokedToken(record.tokenId, Math.max(60, Math.ceil((Date.parse(record.expiresAt)-Date.now())/1000)));
    for (const cb of this.onLocalRevokeCallbacks) cb(record.tokenId, record.reason);
    await this.publishFanout("revoke",record.roomId,{tokenId:record.tokenId,reason:record.reason});
  }

  async isTokenRevoked(rawToken: string): Promise<boolean> {
    const tokenId = getParticipantTokenId(rawToken);
    if (!tokenId) return false;
    if (this.hasLocalRevokedToken(tokenId)) return true;
    const { cache, supabase } = this.deps;
    if (supabase.enabled && cache.readRevocationStatus && cache.restoreRevocationIndex) {
      let status = await cache.readRevocationStatus(tokenId);
      if (status === "uninitialized") {
        await this.ensureRevocationIndex();
        status = await cache.readRevocationStatus(tokenId);
      }
      if (status === "uninitialized") throw new Error("Revocation index unavailable.");
      if (status === "revoked") { this.rememberRevokedToken(tokenId, 3600); return true; }
      return false;
    }
    if (await this.deps.cache.isRevoked(tokenId)) {
      this.rememberRevokedToken(tokenId, 3600);
      return true;
    }
    if (this.deps.supabase.enabled && this.deps.cache.mode === "memory") {
      try {
        if (await this.deps.supabase.isSessionRevoked(tokenId)) {
          this.rememberRevokedToken(tokenId, 3600);
          return true;
        }
      } catch { throw new Error("Durable revocation verification unavailable."); }
    }
    return false;
  }

  /** Serializes a room mutation locally and across instances via Redis lock + version barrier. */
  /** Refreshes the shared state under the room lock; the read callback is synchronous. */
  async withRoomRead<T>(roomId: string, read: () => T, authorize?: () => Promise<void>): Promise<T> {
    return this.withRoomMutation(roomId, read, { authorize, readOnly: true });
  }

  async recoverMissingRoom(roomId: string, load: () => Promise<PersistedRoomSnapshot | null>): Promise<void> {
    return this.withRoomMutation(roomId, () => {}, { readOnly: true, recover: load });
  }

  async withTradeMutation<T>(roomId:string,fn:()=>T,authorize?:()=>Promise<void>):Promise<T>{
    return this.withRoomMutation(roomId,fn,{trade:true,authorize});
  }

  async withRoomMutation<T>(
    roomId: string,
    fn: () => Promise<T> | T,
    opts?: { skipPreRead?: boolean; trade?:boolean; bid?:boolean; readOnly?:boolean; recover?:()=>Promise<PersistedRoomSnapshot|null>; revokeReason?:string; authorize?:()=>Promise<void> },
  ): Promise<T> {
    const id = roomId.trim().toUpperCase();
    if(!opts?.readOnly && this.deps.canMutate && !this.deps.canMutate(id)) throw new Error("Storage backlog; mutations temporarily unavailable.");
    if(this.deps.cache.mode==="redis"&&!this.deps.cache.isConnected())throw new Error("Shared coordination unavailable; retry shortly.");
    if(this.draining) throw new Error("Server is restarting; retry shortly.");
    if(this.blockedTradeRooms.has(id))throw new Error("Trade storage outcome is uncertain. Room requires recovery before further mutations.");
    const queued = this.queuedByRoom.get(id) ?? 0;
    if (queued >= this.maxQueuedPerRoom + (opts?.readOnly ? 4 : 0) || this.queuedMutations >= this.maxQueuedTotal + (opts?.readOnly ? 32 : 0)) {
      throw new Error("Server is busy; wait for current actions to complete.");
    }
    this.queuedByRoom.set(id, queued + 1);
    this.queuedMutations++;
    const prev = this.localChains.get(id) || Promise.resolve();
    const task = prev.catch(() => undefined).then(() => {
      if (!opts?.readOnly && this.deps.canMutate && !this.deps.canMutate(id)) throw new Error("Storage backlog; mutations temporarily unavailable.");
      return this.runLockedMutation(id, fn, opts);
    });
    this.localChains.set(id, task);
    try {
      return await task;
    } finally {
      if (this.localChains.get(id) === task) this.localChains.delete(id);
      const remaining = (this.queuedByRoom.get(id) ?? 1) - 1;
      if (remaining > 0) this.queuedByRoom.set(id, remaining); else this.queuedByRoom.delete(id);
      this.queuedMutations--;
    }
  }

  private async runLockedMutation<T>(
    id: string,
    fn: () => Promise<T> | T,
    opts?: { skipPreRead?: boolean; trade?:boolean; bid?:boolean; readOnly?:boolean; recover?:()=>Promise<PersistedRoomSnapshot|null>; revokeReason?:string; authorize?:()=>Promise<void> },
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
      if(this.blockedTradeRooms.has(id))throw new Error("Trade storage outcome is uncertain. Room requires recovery before further mutations.");
      // Check tombstone, pending barrier and version in a single shared read when supported.
      const cache = this.deps.cache;
      const checked = !opts?.skipPreRead && cache.readRoomForMutationChecked
        ? await cache.readRoomForMutationChecked<PendingRoomAction>(id, this.deps.engine.getRoomVersion(id))
        : undefined;
      if (checked?.disbanded || (!checked && !opts?.skipPreRead && await cache.isRoomDisbanded?.(id))) {
        throw new Error("This open room has been disbanded.");
      }
      // Shared recovery barrier: a different node must not overwrite a committed trade
      // if its original worker crashed before advancing the Redis snapshot.
      const sharedRead = checked ?? (!opts?.skipPreRead && cache.readRoomForMutation
        ? await cache.readRoomForMutation<PendingRoomAction>(id, this.deps.engine.getRoomVersion(id))
        : undefined);
      const pending = sharedRead ? sharedRead.pending : await cache.getPendingTrade?.<PendingRoomAction>(id);
      if (pending) {
        if ("kind" in pending && pending.kind === "disband") {
          if (!this.deps.supabase.disbandRoom || !this.deps.cache.commitRoomDisband) throw new Error("Disband recovery unavailable.");
          await this.deps.supabase.disbandRoom(id);
          if (!await this.deps.cache.commitRoomDisband(id,lockKey,lockToken,OPEN_ROOM_TOMBSTONE_TTL_SECONDS)) throw new Error("Disband recovery fence failed.");
          this.deps.engine.disbandRoom(id,pending.reason);
          throw new Error("This open room has been disbanded.");
        }
        const revocation = "kind" in pending && pending.kind === "revocation" ? pending : null;
        const snapshot = revocation ? revocation.snapshot : pending as PersistedRoomSnapshot;
        const stored = await this.deps.supabase.loadRoomSnapshot<PersistedRoomSnapshot>(id);
        const exact = isDeepStrictEqual(stored, snapshot);
        let accepted: boolean | undefined = exact;
        try {
          if (revocation) accepted = await this.deps.supabase.commitRevocationSnapshot?.(id,revocation.beforeVersion,snapshot,revocation.record);
          else if (!exact) accepted = await this.deps.supabase.commitTradeSnapshot?.(id,(snapshot.state.version ?? 0)-1,snapshot);
        } catch { throw new Error("Trade or session outcome is uncertain. Room requires storage recovery before further mutations."); }
        if (accepted === undefined) throw new Error("Transaction outcome is uncertain. Room requires storage recovery before further mutations.");
        if (accepted) {
          if (revocation) await this.publishCommittedRevocation(revocation.record);
          if (this.deps.cache.commitRoomSnapshot) {
            if (!await this.deps.cache.commitRoomSnapshot(`boundary:room:${id}`,lockKey,lockToken,snapshot,6*3600)) throw new Error("Shared transaction recovery failed.");
          } else await this.deps.cache.setJson(`boundary:room:${id}`,snapshot,6*3600);
          this.deps.engine.replaceRoomSnapshot(snapshot);
        }
        if (!await this.deps.cache.clearPendingTrade?.(id,lockKey,lockToken)) throw new Error("Shared transaction recovery acknowledgement failed.");
        if (accepted) this.deps.engine.emit("update",id,this.deps.engine.getState(id));
        else throw new Error("Pending transaction rejected by storage. Refresh the room before retrying.");
      }
      if (opts?.recover) {
        if (this.deps.engine.hasRoom(id)) return fn();
        const candidate = await opts.recover();
        if (candidate) {
          const ttl = candidate.state.settings.isTestRoom ? 3600 : candidate.state.status === "complete" ? 1200 : 6*3600;
          if (this.deps.cache.commitRoomSnapshot) {
            if (!await this.deps.cache.commitRoomSnapshot(`boundary:room:${id}`, lockKey, lockToken, candidate, ttl)) throw new Error("Recovery snapshot fence rejected; retry.");
          } else await this.deps.cache.setJson(`boundary:room:${id}`, candidate, ttl);
          this.deps.engine.replaceRoomSnapshot(candidate);
        }
        return fn();
      }
      if (!opts?.skipPreRead) {
        const key=`boundary:room:${id}`;
        const localVersion=this.deps.engine.getRoomVersion(id);
        const sharedSnap=sharedRead && !pending ? sharedRead.snapshot as PersistedRoomSnapshot | null : this.deps.cache.getRoomSnapshotIfNewer
          ? await this.deps.cache.getRoomSnapshotIfNewer<PersistedRoomSnapshot>(key,localVersion)
          : this.deps.cache.getSharedJson ? await this.deps.cache.getSharedJson<PersistedRoomSnapshot>(key) : await this.deps.cache.getJson<PersistedRoomSnapshot>(key);
        if (sharedSnap?.state && (sharedSnap.state.version ?? 0) > this.deps.engine.getRoomVersion(id)) {
          this.deps.engine.replaceRoomSnapshot(sharedSnap);
        }
      }
      await opts?.authorize?.();
      if (opts?.readOnly) return fn();
      if(opts?.trade){
        const prepared=this.deps.engine.prepareTradeMutation(id,fn as ()=>T);
        if(!prepared.snapshot)return prepared.result;
        const snapshot=prepared.snapshot;
        const durable=this.deps.supabase.enabled&&!snapshot.state.settings.isTestRoom&&id!=="TEST";
        let dbCommitted=false;
        let rejectedAndReleased=false;
        try{
          if(durable){
            if(!this.deps.supabase.commitTradeSnapshot||!this.deps.cache.markPendingTrade||!this.deps.cache.clearPendingTrade||!this.deps.cache.getPendingTrade)throw new Error("Trade storage contract unavailable.");
            if(!await this.deps.cache.markPendingTrade(id,lockKey,lockToken,snapshot))throw new Error("Shared trade reservation failed.");
            try{
              dbCommitted=await this.deps.supabase.commitTradeSnapshot(id,prepared.beforeVersion,snapshot);

            }catch(error){
              // A lost HTTP reply may conceal a successful commit. Check the exact stored snapshot.
              const stored=await this.deps.supabase.loadRoomSnapshot<PersistedRoomSnapshot>(id).catch(()=>null);
              dbCommitted=isDeepStrictEqual(stored,JSON.parse(JSON.stringify(snapshot)));
              if(!dbCommitted)throw error;
            }
            if (!dbCommitted) {
              rejectedAndReleased = await this.deps.cache.clearPendingTrade(id, lockKey, lockToken);
              throw new Error("Trade snapshot rejected by storage.");
            }
          }
          if(this.deps.cache.commitRoomSnapshot){if(!await this.deps.cache.commitRoomSnapshot(`boundary:room:${id}`,lockKey,lockToken,snapshot,6*3600))throw new Error("Shared trade confirmation failed.");}
          else await this.deps.cache.setJson(`boundary:room:${id}`,snapshot,6*3600);
          this.deps.engine.commitPreparedTrade({...prepared,snapshot},!durable);
          if(durable&&!await this.deps.cache.clearPendingTrade!(id,lockKey,lockToken))throw new Error("Shared trade completion acknowledgement failed.");
          return prepared.result;
        }catch(error){
          if(rejectedAndReleased)throw new Error("Trade rejected by storage. Refresh the room before retrying.");
          if(!durable)this.blockedTradeRooms.add(id);
          // A durable candidate remains in the shared barrier until recovery verifies it.
          // Do not publish merely staged state on an ambiguous failure.
          console.error("Trade storage confirmation failed:",id,error instanceof Error?error.message:"unknown");
          throw new Error("Trade outcome requires storage recovery. Check room status; do not submit a new transaction.");
        }
      }
      if (opts?.bid) {
        const prepared = this.deps.engine.prepareBidMutation(id, fn as () => T);
        const snapshot = prepared.snapshot;
        const key = `boundary:room:${id}`;
        const ttl = snapshot.state.settings.isTestRoom || id === "TEST" ? 3600 : 6 * 3600;
        if (this.deps.cache.commitRoomSnapshot) {
          if (!await this.deps.cache.commitRoomSnapshot(key, lockKey, lockToken, snapshot, ttl)) {
            throw new Error("Bid confirmation uncertain; refresh before retrying.");
          }
        } else {
          await this.deps.cache.setJson(key, snapshot, ttl);
        }
        this.deps.engine.commitPreparedBid(prepared);
        return prepared.result;
      }
      const prepared = this.deps.engine.prepareGeneralMutation(id, fn as () => T);
      if (prepared.disbandReason) {
        if (this.deps.supabase.enabled && !this.deps.engine.isTestRoom(id) && id !== "TEST") {
          if (!this.deps.supabase.disbandRoom || !this.deps.cache.markPendingTrade || !this.deps.cache.commitRoomDisband) throw new Error("Room disband storage is unavailable; retry shortly.");
          if (!await this.deps.cache.markPendingTrade(id,lockKey,lockToken,{kind:"disband",reason:prepared.disbandReason})) throw new Error("Room disband reservation failed.");
          await this.deps.supabase.disbandRoom(id);
        }
        if (this.deps.cache.commitRoomDisband) {
          if (!await this.deps.cache.commitRoomDisband(id,lockKey,lockToken,OPEN_ROOM_TOMBSTONE_TTL_SECONDS)) throw new Error("Room disband fence failed.");
        } else await this.deps.cache.markRoomDisbanded?.(id, OPEN_ROOM_TOMBSTONE_TTL_SECONDS);
        this.deps.engine.commitPreparedGeneral(prepared, true);
        return prepared.result;
      }
      const updated = prepared.snapshot;
      let revocation: RevocationRecord | undefined;
      let durableRevocation = false;
      if (updated && opts?.revokeReason && prepared.result && typeof prepared.result === "object") {
        const result = prepared.result as {revokedRawParticipantId?:string;revokedSeatId?:string};
        if (result.revokedRawParticipantId) {
          const ttlSeconds = getCredentialExpirySeconds(result.revokedRawParticipantId);
          revocation = { tokenId:getParticipantTokenId(result.revokedRawParticipantId),roomId:id,seatId:result.revokedSeatId,reason:opts.revokeReason,expiresAt:new Date(Date.now()+ttlSeconds*1000).toISOString() };
          durableRevocation = this.deps.supabase.enabled && !updated.state.settings.isTestRoom && id !== "TEST";
          if (durableRevocation) {
            if (!this.deps.supabase.commitRevocationSnapshot || !this.deps.cache.markPendingTrade || !this.deps.cache.clearPendingTrade) throw new Error("Atomic session storage unavailable.");
            if (!await this.deps.cache.markPendingTrade(id,lockKey,lockToken,{kind:"revocation",snapshot:updated,beforeVersion:prepared.beforeVersion,record:revocation})) throw new Error("Session reservation failed.");
            const accepted = await this.deps.supabase.commitRevocationSnapshot(id,prepared.beforeVersion,updated,revocation);
            if (!accepted) {
              if (!await this.deps.cache.clearPendingTrade(id,lockKey,lockToken)) throw new Error("Session recovery acknowledgement failed.");
              throw new Error("Session removal rejected by storage.");
            }
          }
          await this.publishCommittedRevocation(revocation);
        }
      }
      if (updated) {
        // Finalization must reach durable storage before reporting success.
        if(updated.state.status==="complete" && this.deps.supabase.enabled && !updated.state.settings.isTestRoom && id !== "TEST")await this.deps.supabase.saveRoomSnapshot(id,updated,"complete");
        const ttl=updated.state.status==="complete"?1200:6*3600;
        if(this.deps.cache.commitRoomSnapshot){if(!await this.deps.cache.commitRoomSnapshot(`boundary:room:${id}`,lockKey,lockToken,updated,ttl))throw new Error("Shared state confirmation failed; refresh before retrying.");}
        else await this.deps.cache.setJson(`boundary:room:${id}`,updated,ttl);
        if (updated.state.settings.isOpenMatchmaking) {
          if (updated.state.status === "complete") await this.deps.cache.unregisterOpenRoom?.(id);
          else await this.deps.cache.registerOpenRoom?.(id);
        }
      }
      this.deps.engine.commitPreparedGeneral(prepared, Boolean(updated));
      if (durableRevocation && !await this.deps.cache.clearPendingTrade!(id,lockKey,lockToken)) throw new Error("Session removal requires recovery acknowledgement.");
      return prepared.result;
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
      void (async () => {
        try {
          const granted = await this.deps.cache.acquireOrRenewLease(`boundary:ticklease:${id}`, this.instanceId, 8000);
          if (granted) {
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
    for (const id of ids) {
      if (this.presenceBusyRooms.has(id) || (now - (this.lastPresenceSweepAt.get(id) ?? 0)) < 10_000) continue;
      if (!(this.deps.engine.getConnectedParticipantIds?.(id).length ?? 0)) continue;
      this.lastPresenceSweepAt.set(id, now);
      this.presenceBusyRooms.add(id);
      void (async () => {
        try {
          const cachedLeaseUntil = this.tickLeasesUntil.get(id) || 0;
          const granted = now < cachedLeaseUntil || await this.deps.cache.acquireOrRenewLease(`boundary:ticklease:${id}`, this.instanceId, 8000);
          if (granted) {
            if (now >= cachedLeaseUntil) this.tickLeasesUntil.set(id, Date.now() + 3000);
            await this.reconcilePresence(id);
          }
        } catch {
          /* ignore transient sweep errors */
        } finally {
          this.presenceBusyRooms.delete(id);
        }
      })();
    }
    if(this.localChains.size===0){
      const autoPauseIds: string[] = [];
      this.deps.engine.sweepIdleRooms(now, {
        canEvict: (id) => !this.blockedTradeRooms.has(id) && !this.tickBusyRooms.has(id) && (this.deps.canEvict?.(id) ?? true),
        deferAutoPause: true,
        autoPauseIds,
      });
      for (const id of autoPauseIds) {
        if (!this.tickBusyRooms.has(id)) {
          this.tickBusyRooms.add(id);
          void this.withRoomMutation(id, () => this.deps.engine.pauseIdleRoom(id, Date.now())).catch(() => undefined).finally(() => this.tickBusyRooms.delete(id));
        }
      }
    }
  }

  async close(): Promise<void> {
    if (this.unsubscribeFanout) {
      await this.unsubscribeFanout();
      this.unsubscribeFanout = null;
      this.fanoutListener = null;
    }
    this.localChains.clear();
    this.onLocalRevokeCallbacks.clear();
    this.lastPresenceSweepAt.clear();
    this.presenceBusyRooms.clear();
  }
}
