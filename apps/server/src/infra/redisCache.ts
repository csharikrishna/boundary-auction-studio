import { createHash } from "node:crypto";
import { Redis } from "ioredis";

export interface CacheClient {
  mode: "redis" | "memory";
  isConnected(): boolean;
  getJson<T>(key: string): Promise<T | null>;
  setJson(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  consumeRateLimit(key: string, max: number, windowMs: number): Promise<boolean>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/** Creates a Redis-backed JSON cache when REDIS_URL is configured, degrading safely to an in-memory TTL store. */
export async function createCacheClient(redisUrl: string): Promise<CacheClient> {
  const memoryFallback = new Map<string, { raw: string; expiresAt: number }>();
  const windows = new Map<string, {count:number; until:number}>();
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
      memoryFallback.delete(key);
      return null;
    }
    try {
      return JSON.parse(entry.raw) as T;
    } catch {
      return null;
    }
  };

  const memSet = (key: string, value: unknown, ttlSeconds = 300) => {
    if (!memoryFallback.has(key) && memoryFallback.size >= 500) {
      const oldestKey = memoryFallback.keys().next().value;
      if (oldestKey) memoryFallback.delete(oldestKey);
    }
    memoryFallback.set(key, {
      raw: JSON.stringify(value),
      expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0,
    });
  };

  if (!redisUrl) {
    return {
      mode: "memory",
      isConnected: () => true,
      async getJson<T>(key: string) {
        return memGet<T>(key);
      },
      async setJson(key: string, value: unknown, ttlSeconds = 300) {
        memSet(key, value, ttlSeconds);
      },
      async del(key: string) {
        memoryFallback.delete(key);
      },
      async consumeRateLimit(key,max,windowMs) { return localLimit(key,max,windowMs); },
      async ping() {
        return true;
      },
      async close() {
        memoryFallback.clear();
        windows.clear();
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

  return {
    mode: "redis",
    isConnected: () => ready && client.status === "ready",
    async getJson<T>(key: string) {
      if (ready && client.status === "ready") {
        try {
          const raw = await client.get(key);
          if (raw) {
            const remote = JSON.parse(raw) as T;
            const local = memGet<T>(key);
            if (key.startsWith("boundary:room:") && local) {
              const version = (value: unknown) => (value as {state?: {version?: number}})?.state?.version ?? 0;
              if (version(local) > version(remote)) return local;
            }
            return remote;
          }
        } catch { /* fall back to local memory cache */ }
      }
      return memGet<T>(key);
    },
    async setJson(key: string, value: unknown, ttlSeconds = 3600) {
      memSet(key, value, ttlSeconds);
      if (ready && client.status === "ready") {
        try {
          const payload = JSON.stringify(value);
          if (ttlSeconds > 0) await client.set(key, payload, "EX", ttlSeconds);
          else await client.set(key, payload);
        } catch { /* keep auction loop non-blocking */ }
      }
    },
    async del(key: string) {
      memoryFallback.delete(key);
      if (ready && client.status === "ready") {
        try {
          await client.del(key);
        } catch { /* ignore transient redis errors */ }
      }
    },
    async consumeRateLimit(key,max,windowMs) {
      if (!localLimit(key,max,windowMs)) return false;
      if (ready && client.status === "ready") {
        try {
          const redisKey="boundary:limit:"+createHash("sha256").update(key).digest("hex");
          const count=await client.eval("local n=redis.call(\'INCR\',KEYS[1]); if n==1 then redis.call(\'PEXPIRE\',KEYS[1],ARGV[1]) end; return n",1,redisKey,windowMs);
          return Number(count)<=max;
        } catch { /* bounded local fallback */ }
      }
      return true;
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
      memoryFallback.clear();
      windows.clear();
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    },
  };
}
