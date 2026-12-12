import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { Redis } from "ioredis";

export interface CacheClient {
  mode: "redis" | "memory";
  isConnected(): boolean;
  getJson<T>(key: string): Promise<T | null>;
  getSharedJson?<T>(key:string):Promise<T|null>;
  /** Read authoritative Redis snapshot only when its version is ahead of the local engine. */
  getRoomSnapshotIfNewer?<T>(key:string,localVersion:number):Promise<T|null>;
  commitRoomSnapshot?(key:string,lockKey:string,owner:string,value:unknown,ttl:number):Promise<boolean>;
  getPendingTrade?<T>(roomId:string):Promise<T|null>;
  readRoomForMutation?<T>(roomId: string, localVersion: number): Promise<{ pending: T | null; snapshot: T | null }>;
  readRoomForMutationChecked?<T>(roomId: string, localVersion: number): Promise<{ pending: T | null; snapshot: T | null; disbanded?: boolean }>;
  markPendingTrade?(roomId:string,lockKey:string,owner:string,value:unknown):Promise<boolean>;
  clearPendingTrade?(roomId:string,lockKey:string,owner:string):Promise<boolean>;
  setJson(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  consumeRateLimit(key: string, max: number, windowMs: number): Promise<boolean>;
  /** No local fallback: paid external resource admission must fail closed. */
  consumeSharedQuota?(key: string, max: number, windowMs: number): Promise<boolean>;
  acquireLock(key: string, ownerToken: string, ttlMs: number): Promise<boolean>;
  releaseLock(key: string, ownerToken: string): Promise<void>;
  acquireOrRenewLease(key: string, ownerToken: string, ttlMs: number): Promise<boolean>;
  publish(channel: string, payload: string): Promise<void>;
  subscribe(channel: string, handler: (payload: string) => void): Promise<() => Promise<void>>;
  /** Only implemented by an isolated memory bus; unknown handlers fail safe. */
  hasOtherLocalSubscribers?(channel: string, own: (payload: string) => void): boolean;
  markRevoked(tokenId: string, ttlSeconds: number): Promise<void>;
  isRevoked(tokenId: string): Promise<boolean>;
  readRevocationStatus?(tokenId: string): Promise<"revoked" | "ready" | "uninitialized">;
  restoreRevocationIndex?(owner: string, rows: Array<{ tokenId: string; ttlSeconds: number }>): Promise<boolean>;
  registerOpenRoom?(roomId: string): Promise<void>;
  unregisterOpenRoom?(roomId: string): Promise<void>;
  listOpenRoomIds?(): Promise<string[]>;
  markRoomDisbanded?(roomId: string, ttlSeconds?: number): Promise<void>;
  commitRoomDisband?(roomId:string,lockKey:string,owner:string,ttlSeconds:number):Promise<boolean>;
  isRoomDisbanded?(roomId: string): Promise<boolean>;
  renewPresenceLease?(roomId: string, participantId: string, connectionId: string, workerId: string, ttlMs: number): Promise<number>;
  releasePresenceLease?(roomId: string, participantId: string, connectionId: string, workerId: string): Promise<number>;
  countActivePresence?(roomId: string, participantId: string): Promise<number>;
  wasPresenceTracked?(roomId: string, participantId: string): boolean;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/** Creates a Redis-backed JSON cache when REDIS_URL is configured, degrading safely to an in-memory TTL store. */
export async function createCacheClient(redisUrl: string): Promise<CacheClient> {
  const memoryFallback = new Map<string, { raw: string; expiresAt: number; bytes: number; version?: number }>();
  // Redis-backed fallback copies are disposable; memory-only room snapshots are not.
  const configuredBudget = Number(process.env.LOCAL_CACHE_MAX_BYTES ?? 32 * 1024 * 1024);
  const cacheBudget = Number.isSafeInteger(configuredBudget) && configuredBudget > 0
    ? Math.min(configuredBudget, 96 * 1024 * 1024) : 32 * 1024 * 1024;
  let disposableBytes = 0;
  let disposableCount = 0;
  const protectedRoom = (key: string) => !redisUrl && key.startsWith("boundary:room:");
  const memDelete = (key: string) => {
    const entry = memoryFallback.get(key);
    if (!entry) return;
    if (!protectedRoom(key)) { disposableBytes -= entry.bytes; disposableCount--; }
    memoryFallback.delete(key);
  };
  const sweepExpired = () => {
    const now = Date.now();
    for (const [key, entry] of memoryFallback) if (entry.expiresAt && entry.expiresAt <= now) memDelete(key);
    for (const [key, value] of localLocks) if (value.until <= now) localLocks.delete(key);
    for (const [key, value] of windows) if (value.until <= now) windows.delete(key);
    for (const [key, expiry] of localRevoked) if (expiry <= now) localRevoked.delete(key);
    for (const [key, expiry] of localDisbanded) if (expiry <= now) localDisbanded.delete(key);
    for (const [key, leases] of localPresence) {
      for (const [member, exp] of leases) if (exp <= now) leases.delete(member);
      if (leases.size === 0) localPresence.delete(key);
    }
  };
  const windows = new Map<string, {count:number; until:number}>();
  const localLocks = new Map<string, { owner: string; until: number }>();
  const pendingTrades=new Map<string,string>();
  const ownsLocalLock=(key:string,owner:string)=>{const l=localLocks.get(key);return !!l&&l.owner===owner&&l.until>Date.now();};
  const localRevoked = new Map<string, number>();
  const localOpenRooms = new Set<string>();
  const localDisbanded = new Map<string, number>();
  const localPresence = new Map<string, Map<string, number>>();
  const localBus = new EventEmitter();
  localBus.setMaxListeners(100);

  function localAcquire(key: string, owner: string, ttlMs: number, allowRenew: boolean): boolean {
    const now = Date.now();
    const cur = localLocks.get(key);
    if (!cur || cur.until <= now || (allowRenew && cur.owner === owner)) {
      localLocks.set(key, { owner, until: now + ttlMs });
      return true;
    }
    return false;
  }

  function localRelease(key: string, owner: string): void {
    const cur = localLocks.get(key);
    if (cur && cur.owner === owner) localLocks.delete(key);
  }

  function localMarkRevoked(tokenId: string, ttlSeconds: number): void {
    if (!tokenId) return;
    if (localRevoked.size >= 5000) {
      const now = Date.now();
      for (const [k, exp] of localRevoked) if (exp <= now) localRevoked.delete(k);
      if (redisUrl && localRevoked.size >= 5000) {
        const oldest = localRevoked.keys().next().value;
        if (oldest !== undefined) localRevoked.delete(oldest);
      }
    }
    localRevoked.set(tokenId, Math.max(localRevoked.get(tokenId) ?? 0, Date.now() + Math.max(60, ttlSeconds) * 1000));
  }
  function localMarkDisbanded(roomId: string, ttlSeconds: number): void {
    if (localDisbanded.size >= 5000) {
      const now = Date.now();
      for (const [k, exp] of localDisbanded) if (exp <= now) localDisbanded.delete(k);
      if (redisUrl && localDisbanded.size >= 5000) {
        const oldest = localDisbanded.keys().next().value;
        if (oldest !== undefined) localDisbanded.delete(oldest);
      }
    }
    localDisbanded.set(roomId, Math.max(localDisbanded.get(roomId) ?? 0, Date.now() + Math.max(60, ttlSeconds) * 1000));
  }
  const localPresenceTracked = new Set<string>();
  function localRenewPresence(roomId: string, participantId: string, connectionId: string, workerId: string, ttlMs: number): number {
    const key = `${roomId}:${participantId}`;
    if (localPresenceTracked.size >= 5000 && !localPresenceTracked.has(key)) localPresenceTracked.clear();
    localPresenceTracked.add(key);
    const now = Date.now();
    let leases = localPresence.get(key);
    if (!leases) {
      if (localPresence.size >= 5000) sweepExpired();
      leases = new Map();
      localPresence.set(key, leases);
    }
    for (const [m, exp] of leases) if (exp <= now) leases.delete(m);
    leases.set(`${workerId}:${connectionId}`, now + Math.max(50, ttlMs));
    return leases.size;
  }
  function localReleasePresence(roomId: string, participantId: string, connectionId: string, workerId: string): number {
    const key = `${roomId}:${participantId}`;
    const leases = localPresence.get(key);
    if (!leases) return 0;
    const now = Date.now();
    leases.delete(`${workerId}:${connectionId}`);
    for (const [m, exp] of leases) if (exp <= now) leases.delete(m);
    if (leases.size === 0) { localPresence.delete(key); return 0; }
    return leases.size;
  }
  function localCountPresence(roomId: string, participantId: string): number {
    const key = `${roomId}:${participantId}`;
    const leases = localPresence.get(key);
    if (!leases) return 0;
    const now = Date.now();
    for (const [m, exp] of leases) if (exp <= now) leases.delete(m);
    if (leases.size === 0) { localPresence.delete(key); return 0; }
    return leases.size;
  }

  function localIsRevoked(tokenId: string): boolean {
    if (!tokenId) return false;
    const exp = localRevoked.get(tokenId);
    if (!exp) return false;
    if (exp <= Date.now()) { localRevoked.delete(tokenId); return false; }
    return true;
  }
  function localLimit(key:string,max:number,windowMs:number):boolean {
    const now=Date.now();
    let value=windows.get(key);
    if(!value||value.until<=now){
      if(windows.size>=4000){for(const [k,v] of windows)if(v.until<=now)windows.delete(k);}
      if(!windows.has(key)&&windows.size>=4000)return false;
      value={count:0,until:now+windowMs};windows.set(key,value);
    }
    if(value.count>=max)return false;
    value.count++;return true;
  }

  const memGet = <T>(key: string): T | null => {
    const entry = memoryFallback.get(key);
    if (!entry) return null;
    if (entry.expiresAt > 0 && Date.now() > entry.expiresAt) {
      memDelete(key);
      return null;
    }
    try {
      const value = JSON.parse(entry.raw) as T;
      memoryFallback.delete(key);
      memoryFallback.set(key, entry);
      return value;
    } catch {
      return null;
    }
  };

  const extractRoomVersion = (key: string, value: unknown): number | undefined => {
    if (!protectedRoom(key)) return undefined;
    const version = (value as { state?: { version?: number } } | null)?.state?.version;
    return Number.isSafeInteger(version) ? version : undefined;
  };

  const memSetRaw = (key: string, raw: string, ttlSeconds = 300, version?: number) => {
    memDelete(key);
    // Approximate JS string storage conservatively, including per-entry overhead.
    const bytes = 2 * (key.length + raw.length) + 128;
    if (!protectedRoom(key)) {
      if (bytes > cacheBudget) return;
      if (disposableBytes + bytes > cacheBudget || disposableCount >= 500) sweepExpired();
      for (const oldestKey of memoryFallback.keys()) {
        if (disposableBytes + bytes <= cacheBudget && disposableCount < 500) break;
        if (!protectedRoom(oldestKey)) memDelete(oldestKey);
      }
      disposableBytes += bytes;
      disposableCount++;
    }
    memoryFallback.set(key, { raw, bytes, version, expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0 });
  };
  const sweepTimer = setInterval(sweepExpired, 60_000).unref();

  const memSet=(key:string,value:unknown,ttlSeconds=300)=>memSetRaw(key,JSON.stringify(value),ttlSeconds,extractRoomVersion(key,value));

  if (!redisUrl) {
    return {
      mode: "memory",
      isConnected: () => true,
      async readRoomForMutationChecked<T>(id: string, localVersion: number) {
        const normId = id.trim().toUpperCase();
        const disbandExp = localDisbanded.get(normId);
        if (disbandExp) {
          if (disbandExp > Date.now()) return { pending: null, snapshot: null, disbanded: true };
          localDisbanded.delete(normId);
        }
        const pending = pendingTrades.get(normId);
        if (pending) return { pending: JSON.parse(pending) as T, snapshot: null };
        const key = "boundary:room:" + normId, entry = memoryFallback.get(key);
        if (!entry) return { pending: null, snapshot: null };
        if (entry.expiresAt > 0 && Date.now() > entry.expiresAt) { memDelete(key); return { pending: null, snapshot: null }; }
        if (entry.version !== undefined && entry.version <= localVersion) return { pending: null, snapshot: null };
        const snapshot = memGet<T>(key);
        return { pending: null, snapshot };
      },
      async getPendingTrade<T>(id:string){const raw=pendingTrades.get(id);return raw?JSON.parse(raw) as T:null;},
      async markPendingTrade(id,key,owner,value){if(!ownsLocalLock(key,owner)||pendingTrades.has(id))return false;pendingTrades.set(id,JSON.stringify(value));return true;},
      async clearPendingTrade(id,key,owner){if(!ownsLocalLock(key,owner))return false;pendingTrades.delete(id);return true;},
      async getJson<T>(key: string) {
        return memGet<T>(key);
      },
      async setJson(key: string, value: unknown, ttlSeconds = 300) {
        if (key.startsWith("boundary:room:") && (localDisbanded.get(key.slice("boundary:room:".length)) ?? 0) > Date.now()) return;
        memSet(key, value, ttlSeconds);
      },
      async del(key: string) {
        memDelete(key);
      },
      async consumeRateLimit(key,max,windowMs) { return localLimit(key,max,windowMs); },
      async acquireLock(key, ownerToken, ttlMs) { return localAcquire(key, ownerToken, ttlMs, false); },
      async releaseLock(key, ownerToken) { localRelease(key, ownerToken); },
      async acquireOrRenewLease(key, ownerToken, ttlMs) { return localAcquire(key, ownerToken, ttlMs, true); },
      hasOtherLocalSubscribers(channel, own) { const listeners = localBus.listeners(channel); return listeners.length !== 1 || listeners[0] !== own; },
      async publish(channel, payload) { queueMicrotask(() => localBus.emit(channel, payload)); },
      async subscribe(channel, handler) {
        localBus.on(channel, handler);
        return async () => { localBus.off(channel, handler); };
      },
      async markRevoked(tokenId, ttlSeconds) { localMarkRevoked(tokenId, ttlSeconds); },
      async isRevoked(tokenId) { return localIsRevoked(tokenId); },
      async registerOpenRoom(roomId) { localOpenRooms.add(roomId.trim().toUpperCase()); },
      async unregisterOpenRoom(roomId) { localOpenRooms.delete(roomId.trim().toUpperCase()); },
      async listOpenRoomIds() { return [...localOpenRooms]; },
      async commitRoomDisband(id,lockKey,owner,ttlSeconds) {
        if (!ownsLocalLock(lockKey,owner)) return false;
        localOpenRooms.delete(id); memDelete(`boundary:room:${id}`); pendingTrades.delete(id);
        localMarkDisbanded(id, ttlSeconds);
        return true;
      },
      async markRoomDisbanded(roomId, ttlSeconds = 86400) {
        const id = roomId.trim().toUpperCase();
        localOpenRooms.delete(id);
        memDelete(`boundary:room:${id}`);
        localMarkDisbanded(id, ttlSeconds);
      },
      async isRoomDisbanded(roomId) {
        const id = roomId.trim().toUpperCase();
        const exp = localDisbanded.get(id);
        if (!exp) return false;
        if (exp <= Date.now()) { localDisbanded.delete(id); return false; }
        return true;
      },
      async renewPresenceLease(roomId, participantId, connectionId, workerId, ttlMs) {
        return localRenewPresence(roomId.trim().toUpperCase(), participantId, connectionId, workerId, ttlMs);
      },
      async releasePresenceLease(roomId, participantId, connectionId, workerId) {
        return localReleasePresence(roomId.trim().toUpperCase(), participantId, connectionId, workerId);
      },
      async countActivePresence(roomId, participantId) {
        return localCountPresence(roomId.trim().toUpperCase(), participantId);
      },
      wasPresenceTracked(roomId, participantId) {
        return localPresenceTracked.has(`${roomId.trim().toUpperCase()}:${participantId}`);
      },
      async ping() {
        return true;
      },
      async close() {
        clearInterval(sweepTimer);
        memoryFallback.clear();
        disposableBytes = 0;
        disposableCount = 0;
        windows.clear();
        localLocks.clear();
        pendingTrades.clear();
        localRevoked.clear();
        localOpenRooms.clear();
        localDisbanded.clear();
        localPresence.clear();
        localPresenceTracked.clear();
        localBus.removeAllListeners();
      },
    };
  }

  let ready = false;
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 4000,
    maxRetriesPerRequest: 1,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 400, 5000),
  });

  client.on("ready", () => {
    ready = true;
  });
  client.on("close", () => {
    ready = false;
  });
  client.on("error", () => {
    ready = false;
  });

  try {
    await client.connect();
    ready = true;
  } catch {
    ready = false;
  }

  // Exact retries are safe; conflicting snapshots with the same room version are not.
  const snapshotFence=`
    local function equal(a,b)
      if type(a)~=type(b) then return false end
      if type(a)~='table' then return a==b end
      for k,v in pairs(a) do if not equal(v,b[k]) then return false end end
      for k,_ in pairs(b) do if a[k]==nil then return false end end
      return true
    end
    local function valid(old,new)
      if not old or old==new then return true end
      local a=cjson.decode(old); local b=cjson.decode(new)
      local o=a.state; local n=b.state
      if (o.version or 0)>(n.version or 0) or (o.status=='complete' and n.status~='complete') then return false end
      if (o.version or 0)==(n.version or 0) then return equal(a,b) end
      return true
    end
  `;
  return {
    mode: "redis",
    isConnected: () => ready && client.status === "ready",
    async getPendingTrade<T>(id:string){if(!ready||client.status!=="ready")throw new Error("Shared coordination unavailable.");const raw=await client.get(`boundary:trade-pending:${id}`);return raw?JSON.parse(raw) as T:null;},
    async markPendingTrade(id,key,owner,value){if(!ready||client.status!=="ready")return false;return Number(await client.eval("if redis.call('GET',KEYS[1])~=ARGV[1] or redis.call('EXISTS',KEYS[2])==1 then return 0 end; redis.call('SET',KEYS[2],ARGV[2]); return 1",2,key,`boundary:trade-pending:${id}`,owner,JSON.stringify(value)))===1;},
    async clearPendingTrade(id,key,owner){if(!ready||client.status!=="ready")return false;return Number(await client.eval("if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; redis.call('DEL',KEYS[2]); return 1",2,key,`boundary:trade-pending:${id}`,owner))===1;},
    async getSharedJson<T>(key:string){if(!ready||client.status!=="ready")throw new Error("Shared Redis unavailable.");const raw=await client.get(key);return raw?JSON.parse(raw) as T:null;},
    async readRoomForMutationChecked<T>(id: string, localVersion: number) {
      const normId = id.trim().toUpperCase();
      const disbandExp = localDisbanded.get(normId);
      if (disbandExp) {
        if (disbandExp > Date.now()) return { pending: null, snapshot: null, disbanded: true };
        localDisbanded.delete(normId);
      }
      if (!ready || client.status !== "ready") throw new Error("Shared coordination unavailable.");
      const result = await client.eval(
        "if redis.call('EXISTS',KEYS[3])==1 then return {false,false,1} end; local p=redis.call('GET',KEYS[1]); if p then return {p,false,0} end; local v=redis.call('GET',KEYS[2]); if v then local ok,d=pcall(cjson.decode,v); if not ok or type(d)~='table' or type(d.state)~='table' then return {false,v,0} end; if (tonumber(d.state.version) or 0)>tonumber(ARGV[1]) then return {false,v,0} end end; return {false,false,0}",
        3, "boundary:trade-pending:" + normId, "boundary:room:" + normId, "boundary:disbanded:" + normId, localVersion
      ) as [string | null, string | null, number];
      return {
        pending: result[0] ? JSON.parse(result[0]) as T : null,
        snapshot: result[1] ? JSON.parse(result[1]) as T : null,
        ...(result[2] === 1 ? { disbanded: true } : {}),
      };
    },
    async readRoomForMutation<T>(id: string, localVersion: number) {
      if (!ready || client.status !== "ready") throw new Error("Shared coordination unavailable.");
      const result = await client.eval(
        "local p=redis.call('GET',KEYS[1]); if p then return {p,false} end; local v=redis.call('GET',KEYS[2]); if v and (cjson.decode(v).state.version or 0)>tonumber(ARGV[1]) then return {false,v} end; return {false,false}",
        2, `boundary:trade-pending:${id}`, `boundary:room:${id}`, localVersion
      ) as [string | null, string | null];
      return { pending: result[0] ? JSON.parse(result[0]) as T : null, snapshot: result[1] ? JSON.parse(result[1]) as T : null };
    },
    async getRoomSnapshotIfNewer<T>(key:string,localVersion:number){
      if(!ready||client.status!=="ready")throw new Error("Shared Redis unavailable.");
      // Version is read from the same JSON value atomically, avoiding an unsynchronized side key.
      const raw=await client.eval("local v=redis.call('GET',KEYS[1]); if not v then return nil end; local s=cjson.decode(v).state; if (s.version or 0)>tonumber(ARGV[1]) then return v end; return nil",1,key,localVersion);
      return typeof raw==="string"?JSON.parse(raw) as T:null;
    },
    async commitRoomSnapshot(key,lockKey,owner,value,ttl){
      if(!ready||client.status!=="ready")return false;
      const payload=JSON.stringify(value);
      const ex=Math.max(1,Math.ceil(ttl));
      const result=await client.eval(snapshotFence+"if redis.call('EXISTS',KEYS[3])==1 then return 0 end; if redis.call('GET',KEYS[2])~=ARGV[1] then return 0 end; if not valid(redis.call('GET',KEYS[1]),ARGV[2]) then return 0 end; redis.call('SET',KEYS[1],ARGV[2],'EX',ARGV[3]); return 1",3,key,lockKey,"boundary:disbanded:"+key.slice("boundary:room:".length),owner,payload,ex);
      if(Number(result)!==1)return false;memSetRaw(key,payload,ex,extractRoomVersion(key,value));return true;
    },
    async getJson<T>(key: string) {
      if (ready && client.status === "ready") {
        try {
          const raw = await client.get(key);
          if (raw !== null) return JSON.parse(raw) as T;
          // A confirmed Redis miss must not resurrect a deleted shared room.
          memDelete(key);
          return null;
        } catch { /* fall back to local memory cache */ }
      }
      return memGet<T>(key);
    },
    async setJson(key: string, value: unknown, ttlSeconds = 3600) {
      const roomKey=key.startsWith("boundary:room:");
      if(!roomKey)memSet(key,value,ttlSeconds);
      if (ready && client.status === "ready") {
        try {
          const payload = JSON.stringify(value);
          if(key.startsWith("boundary:room:")){
            const ex=Math.max(1,Math.ceil(ttlSeconds));
            const accepted=await client.eval(snapshotFence+"if redis.call('EXISTS',KEYS[2])==1 then return 0 end; if not valid(redis.call('GET',KEYS[1]),ARGV[1]) then return 0 end; redis.call('SET',KEYS[1],ARGV[1],'EX',ARGV[2]); return 1",2,key,"boundary:disbanded:"+key.slice("boundary:room:".length),payload,ex);
            if(Number(accepted)===1)memSetRaw(key,payload,ex,extractRoomVersion(key,value));
          }else if (ttlSeconds > 0) await client.set(key, payload, "EX", Math.ceil(ttlSeconds));
          else await client.set(key, payload);
        } catch { /* keep auction loop non-blocking */ }
      }
    },
    async del(key: string) {
      memDelete(key);
      if (ready && client.status === "ready") {
        try {
          await client.del(key);
        } catch { /* ignore transient redis errors */ }
      }
    },
    async consumeSharedQuota(key,max,windowMs) {
      if (!ready || client.status !== "ready") return false;
      const redisKey="boundary:quota:"+createHash("sha256").update(key).digest("hex");
      const px=Math.max(1,Math.ceil(windowMs));
      try {
        return Number(await client.eval("local n=tonumber(redis.call('GET',KEYS[1]) or '0'); if n>=tonumber(ARGV[1]) then return 0 end; if n==0 then redis.call('SET',KEYS[1],1,'PX',ARGV[2]) else redis.call('INCR',KEYS[1]) end; return 1",1,redisKey,max,px))===1;
      } catch { return false; }
    },
    async consumeRateLimit(key,max,windowMs) {
      if (!localLimit(key,max,windowMs)) return false;
      if (ready && client.status === "ready") {
        try {
          const redisKey="boundary:limit:"+createHash("sha256").update(key).digest("hex");
          const px=Math.max(1,Math.ceil(windowMs));
          const count=await client.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]) end; return n",1,redisKey,px);
          return Number(count)<=max;
        } catch { /* bounded local fallback */ }
      }
      return true;
    },
    async acquireLock(key, ownerToken, ttlMs) {
      if (ready && client.status === "ready") {
        try {
          const px = Math.max(100, Math.ceil(ttlMs));
          const res = await client.set(key, ownerToken, "PX", px, "NX");
          return res === "OK";
        } catch { /* fall back to local lock */ }
      }
      // Redis-configured instances must never fall back to independent local writer locks.
      return false;
    },
    async releaseLock(key, ownerToken) {
      localRelease(key, ownerToken);
      if (ready && client.status === "ready") {
        try {
          await client.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end", 1, key, ownerToken);
        } catch { /* lock expires via TTL */ }
      }
    },
    async acquireOrRenewLease(key, ownerToken, ttlMs) {
      if (ready && client.status === "ready") {
        try {
          const px = Math.max(100, Math.ceil(ttlMs));
          const ok = await client.eval(
            "local v=redis.call('GET',KEYS[1]); if (not v) or v==ARGV[1] then redis.call('SET',KEYS[1],ARGV[1],'PX',ARGV[2]); return 1 end; return 0",
            1,
            key,
            ownerToken,
            px,
          );
          return Number(ok) === 1;
        } catch { /* fall back to local lease */ }
      }
      return false;
    },
    async publish(channel, payload) {
      if (ready && client.status === "ready") {
        try {
          await client.publish(channel, payload);
          return;
        } catch { /* fallback to local bus */ }
      }
      queueMicrotask(() => localBus.emit(channel, payload));
    },
    async subscribe(channel, handler) {
      let unsubscribed = false;
      let activeSub: Redis | null = null;
      let onMsg: ((ch: string, msg: string) => void) | null = null;
      let connecting = false;
      const attachRedisSub = async (): Promise<boolean> => {
        if (unsubscribed || activeSub || connecting || !ready || client.status !== "ready") return false;
        connecting = true;
        try {
          const sub = client.duplicate({ lazyConnect: true, maxRetriesPerRequest: 1 });
          sub.on("error", () => {});
          await sub.connect();
          if (unsubscribed) {
            try { await sub.quit(); } catch { sub.disconnect(); }
            return false;
          }
          const msgHandler = (ch: string, msg: string) => { if (ch === channel) handler(msg); };
          sub.on("message", msgHandler);
          await sub.subscribe(channel);
          activeSub = sub;
          onMsg = msgHandler;
          localBus.off(channel, handler);
          return true;
        } catch {
          return false;
        } finally {
          connecting = false;
        }
      };
      const onReady = () => { void attachRedisSub(); };
      if (!(await attachRedisSub())) {
        localBus.on(channel, handler);
        client.on("ready", onReady);
      }
      return async () => {
        unsubscribed = true;
        client.off("ready", onReady);
        localBus.off(channel, handler);
        if (activeSub) {
          const sub = activeSub;
          activeSub = null;
          if (onMsg) sub.off("message", onMsg);
          try { await sub.unsubscribe(channel); } catch {}
          try { await sub.quit(); } catch { sub.disconnect(); }
        }
      };
    },
    async markRevoked(tokenId, ttlSeconds) {
      localMarkRevoked(tokenId, ttlSeconds);
      if (!tokenId) return;
      if (!ready || client.status !== "ready") throw new Error("Shared revocation storage unavailable.");
      // Never shorten a newer marker when a delayed restore races a fresh revoke.
      await client.eval("local ttl=redis.call('TTL',KEYS[1]); if ttl~=-1 and ttl<tonumber(ARGV[1]) then redis.call('SET',KEYS[1],'1','EX',ARGV[1]) end; return 1",
        1, "boundary:revoked:" + tokenId, Math.max(60, Math.ceil(ttlSeconds)));
    },
    async isRevoked(tokenId) {
      if (!tokenId) return false;
      if (localIsRevoked(tokenId)) return true;
      if (!ready || client.status !== "ready") throw new Error("Shared revocation storage unavailable.");
      const hit = await client.get("boundary:revoked:" + tokenId);
      if (hit) localMarkRevoked(tokenId, 3600);
      return Boolean(hit);
    },
    async readRevocationStatus(tokenId) {
      if (tokenId && localIsRevoked(tokenId)) return "revoked";
      if (!ready || client.status !== "ready") throw new Error("Shared revocation storage unavailable.");
      const result = Number(await client.eval(
        "if ARGV[1]~='' and redis.call('EXISTS',KEYS[1])==1 then return 1 end; if redis.call('EXISTS',KEYS[2])==1 then return 2 end; return 0",
        2, "boundary:revoked:" + tokenId, "boundary:revocation-index:v1", tokenId));
      if (result === 1) { localMarkRevoked(tokenId, 3600); return "revoked"; }
      return result === 2 ? "ready" : "uninitialized";
    },
    async restoreRevocationIndex(owner, rows) {
      if (!ready || client.status !== "ready") return false;
      const lock = "boundary:revocation-index:restore-lock";
      // A restart or expired restore lease invalidates every subsequent batch.
      // Publish the readiness marker only after all durable rows have been loaded.
      for (let offset = 0; offset < rows.length; offset += 128) {
        const batch = rows.slice(offset, offset + 128);
        const accepted = Number(await client.eval(
          "if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; for i=2,#KEYS do local ttl=redis.call('TTL',KEYS[i]); local wanted=tonumber(ARGV[i]); if ttl~=-1 and ttl<wanted then redis.call('SET',KEYS[i],'1','EX',wanted) end end; return 1",
          batch.length + 1, lock, ...batch.map(row => "boundary:revoked:" + row.tokenId), owner, ...batch.map(row => Math.max(60, Math.ceil(row.ttlSeconds)))));
        if (accepted !== 1) return false;
      }
      return Number(await client.eval("if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; redis.call('SET',KEYS[2],'1'); return 1",
        2, lock, "boundary:revocation-index:v1", owner)) === 1;
    },
    async registerOpenRoom(roomId) {
      const id = roomId.trim().toUpperCase();
      localOpenRooms.add(id);
      if (ready && client.status === "ready") {
        try { await client.sadd("boundary:open_rooms", id); } catch {}
      }
    },
    async unregisterOpenRoom(roomId) {
      const id = roomId.trim().toUpperCase();
      localOpenRooms.delete(id);
      if (ready && client.status === "ready") {
        try { await client.srem("boundary:open_rooms", id); } catch {}
      }
    },
    async listOpenRoomIds() {
      if (ready && client.status === "ready") {
        try { return await client.smembers("boundary:open_rooms"); } catch {}
      }
      return [...localOpenRooms];
    },
    async commitRoomDisband(id,lockKey,owner,ttlSeconds) {
      if (!ready || client.status !== "ready") return false;
      const result = await client.eval("if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end; redis.call('SET',KEYS[2],'1','EX',ARGV[2]); redis.call('DEL',KEYS[3],KEYS[4]); redis.call('SREM',KEYS[5],ARGV[3]); return 1",5,lockKey,`boundary:disbanded:${id}`,`boundary:room:${id}`,`boundary:trade-pending:${id}`,"boundary:open_rooms",owner,Math.max(60,Math.ceil(ttlSeconds)),id);
      if (Number(result)!==1) return false;
      localOpenRooms.delete(id); memDelete(`boundary:room:${id}`);
      localMarkDisbanded(id, ttlSeconds);
      return true;
    },
    async markRoomDisbanded(roomId, ttlSeconds = 86400) {
      const id = roomId.trim().toUpperCase();
      if (!ready || client.status !== "ready") throw new Error("Shared room tombstone storage unavailable.");
      const results = await client.multi()
        .set(`boundary:disbanded:${id}`, "1", "EX", Math.max(60, Math.ceil(ttlSeconds)))
        .del(`boundary:room:${id}`)
        .srem("boundary:open_rooms", id)
        .exec();
      if (!results || results.some(([error]) => error)) throw new Error("Shared room tombstone confirmation failed.");
      localOpenRooms.delete(id);
      memDelete(`boundary:room:${id}`);
      localMarkDisbanded(id, ttlSeconds);
    },
    async isRoomDisbanded(roomId) {
      const id = roomId.trim().toUpperCase();
      const exp = localDisbanded.get(id);
      if (exp && exp > Date.now()) return true;
      if (exp) localDisbanded.delete(id);
      if (!ready || client.status !== "ready") throw new Error("Shared room tombstone storage unavailable.");
      const hit = await client.get(`boundary:disbanded:${id}`);
      if (hit) {
        localMarkDisbanded(id, 60);
        return true;
      }
      return false;
    },
    async renewPresenceLease(roomId, participantId, connectionId, workerId, ttlMs) {
      const id = roomId.trim().toUpperCase();
      const leaseMs = Math.max(5000, Math.ceil(ttlMs));
      if (!ready || client.status !== "ready") throw new Error("Shared presence storage unavailable.");
      const now = Date.now();
      return Number(await client.eval(
        "redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ARGV[1]); redis.call('ZADD',KEYS[1],ARGV[2],ARGV[3]); if redis.call('PTTL',KEYS[1])<tonumber(ARGV[4]) then redis.call('PEXPIRE',KEYS[1],ARGV[4]) end; return redis.call('ZCARD',KEYS[1])",
        1, `boundary:presence:${id}:${participantId}`, now, now + leaseMs, `${workerId}:${connectionId}`, leaseMs));
    },
    async releasePresenceLease(roomId, participantId, connectionId, workerId) {
      const id = roomId.trim().toUpperCase();
      if (!ready || client.status !== "ready") throw new Error("Shared presence storage unavailable.");
      const now = Date.now();
      return Number(await client.eval(
        "redis.call('ZREM',KEYS[1],ARGV[1]); redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ARGV[2]); local c=redis.call('ZCARD',KEYS[1]); if c==0 then redis.call('DEL',KEYS[1]) end; return c",
        1, `boundary:presence:${id}:${participantId}`, `${workerId}:${connectionId}`, now));
    },
    async countActivePresence(roomId, participantId) {
      const id = roomId.trim().toUpperCase();
      if (!ready || client.status !== "ready") throw new Error("Shared presence storage unavailable.");
      const now = Date.now();
      return Number(await client.eval(
        "redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ARGV[1]); return redis.call('ZCARD',KEYS[1])",
        1, `boundary:presence:${id}:${participantId}`, now));
    },
    wasPresenceTracked(roomId, participantId) {
      return ready && client.status === "ready" ? true : localPresenceTracked.has(`${roomId.trim().toUpperCase()}:${participantId}`);
    },
    async ping() {
      if (!ready || client.status !== "ready") return false;
      try {
        const res = await client.ping();
        return res === "PONG";
      } catch {
        return false;
      }
    },
    async close() {
      clearInterval(sweepTimer);
        memoryFallback.clear();
        disposableBytes = 0;
        disposableCount = 0;
      windows.clear();
      localLocks.clear();
      localRevoked.clear();
      localDisbanded.clear();
      localOpenRooms.clear();
      localPresence.clear();
      localPresenceTracked.clear();
      pendingTrades.clear();
      localBus.removeAllListeners();
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    },
  };
}
