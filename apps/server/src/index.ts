import dotenv from "dotenv";
import { createServer } from "node:http";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { Server } from "socket.io";
import { AuctionEngine, type EngineAuditEvent, type PersistedRoomSnapshot } from "./auction/engine.js";
import { OPEN_ROOM_TOMBSTONE_TTL_SECONDS } from "./auction/engineTypes.js";
import { DataRepository } from "./data/repository.js";
import { registerImageRoutes } from "./http/imageRoutes.js";
import { registerRoomRoutes } from "./http/roomRoutes.js";
import { getErrorMessage, safeBodyParserError } from "./http/utils.js";
import { buildCorsOriginChecker, loadServerEnv } from "./infra/env.js";
import { createCacheClient } from "./infra/redisCache.js";
import { RoomAuditQueue } from "./infra/auditQueue.js";
import { ResourceMonitor } from "./infra/resourceMonitor.js";
import { RoomCoordinator } from "./infra/roomCoordinator.js";
import { createSupabaseStore } from "./infra/supabaseStore.js";
import { getCompactImageMap, resolveCachedPlayerImage, loadImageManifest, saveImageManifestIfChanged, type CompactPlayerImage } from "./media/imageManifest.js";

import { registerSocketGateway } from "./ws/socketGateway.js";
import { socketCompressionOptions } from "./ws/socketCompression.js";
import { registerVoiceGateway } from "./voice/gateway.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const env = loadServerEnv();
if (env.nodeEnv === "production" && !env.importAdminKey) throw new Error("IMPORT_ADMIN_KEY is required in production.");
const repository = new DataRepository();
const playerImageManifestPath = fileURLToPath(new URL("../../../data/player-images/index.json", import.meta.url));
const webPublicRoot = fileURLToPath(new URL("../../../apps/web/public", import.meta.url));

const [snapshot, initialImages, cache] = await Promise.all([
  repository.load(),
  getCompactImageMap(playerImageManifestPath),
  createCacheClient(env.redisUrl),
]);
let latestImageMap: Map<string, CompactPlayerImage> = initialImages;
const resolvePrimary = (playerId: string, playerName?: string) =>
  latestImageMap.get(playerId) || resolveCachedPlayerImage(playerId, playerName) || null;

const supabase = createSupabaseStore(env.supabaseUrl, env.supabaseServiceKey);
if (supabase.enabled) {
  const [players, storedManifest, imageOverrides] = await Promise.all([
    supabase.loadPlayers(), loadImageManifest(playerImageManifestPath), supabase.loadImageOverrides(),
  ]);
  for (const player of players) {
    const idx = snapshot.players.findIndex(p => p.id === player.id);
    if (idx < 0) snapshot.players.push(player); else snapshot.players[idx] = player;
  }
  const manifest = structuredClone(storedManifest);
  for (const { record_json: record, assets_json: assets } of imageOverrides) {
    if (!/^[a-z0-9-]{1,100}$/i.test(record.playerId)) continue;
    for (const [url, encoded] of Object.entries(assets || {})) {
      if (!url.startsWith("/player-images/" + record.playerId + "/") || !/^custom-[a-f0-9]{10}\.webp$/.test(path.basename(url)) || encoded.length > 1_000_000) continue;
      const target = path.resolve(webPublicRoot, url.slice(1));
      if (path.dirname(target) !== path.join(webPublicRoot, "player-images", record.playerId)) continue;
      const bytes = Buffer.from(encoded, "base64");
      if (path.basename(target) !== "custom-" + createHash("sha256").update(bytes).digest("hex").slice(0,10) + ".webp") continue;
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    manifest.players[record.playerId] = record;
  }
  if (await saveImageManifestIfChanged(playerImageManifestPath, storedManifest, manifest)) {
    latestImageMap = await getCompactImageMap(playerImageManifestPath);
  }
}
const engine = new AuctionEngine(snapshot, resolvePrimary);

// Serialize durable writes per room, retaining failed snapshots for retry.
const dirty = new Map<string, PersistedRoomSnapshot>();
const inFlight = new Map<string, Promise<void>>();
const lastPersistError = new Map<string, number>();
const disbandedRooms = new Set<string>();
async function flushRoom(roomId: string): Promise<void> {
  if (disbandedRooms.has(roomId)) {
    dirty.delete(roomId);
    return;
  }
  const current = inFlight.get(roomId);
  if (current) return current;
  const snap = dirty.get(roomId);
  if (!snap || !supabase.enabled) return;
  const work = (async () => {
    try {
      if (disbandedRooms.has(roomId) || (await cache.isRoomDisbanded?.(roomId))) {
        dirty.delete(roomId);
        return;
      }
      await supabase.saveRoomSnapshot(roomId, snap, snap.state.status);
      if (dirty.get(roomId) === snap) dirty.delete(roomId);
      lastPersistError.delete(roomId);
      // Keep shared state until its TTL expires; deleting here can race a coordinated writer.
    } catch {
      lastPersistError.set(roomId, Date.now());
      console.error("Room persistence failed:", roomId);
    }
  })().finally(() => inFlight.delete(roomId));
  inFlight.set(roomId, work);
  return work;
}
engine.on("persist", (roomId: string, snap: PersistedRoomSnapshot | null, sharedCommitted = false) => {
  if (!snap || disbandedRooms.has(roomId)) return;
  const isTest = Boolean(snap.state.settings.isTestRoom) || roomId === "TEST";
  if (!sharedCommitted) void cache.setJson("boundary:room:" + roomId, snap, isTest ? 3600 : snap.state.status==="complete"?1200:6 * 3600);
  if (snap.state.settings.isOpenMatchmaking) {
    if (snap.state.status === "complete") void cache.unregisterOpenRoom?.(roomId);
    else void cache.registerOpenRoom?.(roomId);
  }
  if (supabase.enabled && !isTest) {
    dirty.set(roomId, snap);
    if (inFlight.size < 4 && !lastPersistError.has(roomId) && (snap.state.status === "ready" || snap.state.status === "complete")) void flushRoom(roomId);
  }
});
engine.on("disbanded", (roomId: string) => {
  const id = roomId.trim().toUpperCase();
  disbandedRooms.add(id);
  dirty.delete(id);
  lastPersistError.delete(id);
  void cache.markRoomDisbanded?.(id, OPEN_ROOM_TOMBSTONE_TTL_SECONDS).catch(() => console.error("Shared room tombstone refresh failed:", id));
});
engine.on("evict", (roomId: string) => {
  // Residency is independent of durability. Never discard pending writes or a shared
  // snapshot just because this worker no longer needs its local engine instance.
  if (!dirty.has(roomId) && !inFlight.has(roomId)) lastPersistError.delete(roomId);
});
// Durable append-only audit event queue with non-blocking retry.
const pendingEvents = new RoomAuditQueue<EngineAuditEvent>(event => Buffer.byteLength(JSON.stringify(event)));
const configuredAuditBudget = Number(process.env.AUDIT_QUEUE_MAX_BYTES ?? 16 * 1024 * 1024);
const auditQueueBudget = Number.isSafeInteger(configuredAuditBudget) && configuredAuditBudget > 0 ? configuredAuditBudget : 16 * 1024 * 1024;
let eventFlushInFlight: Promise<void> | null = null;

async function flushEvents(): Promise<void> {
  if (eventFlushInFlight || !supabase.enabled || !pendingEvents.length) return eventFlushInFlight ?? undefined;
  eventFlushInFlight = (async () => {
    while (pendingEvents.length) {
      const work = pendingEvents.next(Date.now(), 32, 512 * 1024);
      if (!work) break;
      const { id, entries: batch } = work;
      const next = batch[0];
      try {
        let acknowledged = 1;
        if (batch.length > 1 && supabase.appendRoomEvents) {
          try {
            await supabase.appendRoomEvents(batch);
            acknowledged = batch.length;
          } catch {
            // A rejected batch must not discard any row. The idempotent head
            // retry allows earlier valid entries to progress independently.
            await supabase.appendRoomEvent(next);
          }
        } else await supabase.appendRoomEvent(next);
        pendingEvents.acknowledge(id, acknowledged);
      } catch {
        pendingEvents.fail(id, Date.now());
        console.error("Audit event log write failed for room:", next.roomId);
      }
    }
  })().finally(() => { eventFlushInFlight = null; });
  return eventFlushInFlight;
}

let cleanupRunning=false;
const cleanupInterval=setInterval(async()=>{
  if(process.env.ENABLE_ARCHIVE_CLEANUP!=="true"||!supabase.cleanupArchives||cleanupRunning)return;
  cleanupRunning=true;
  try { for(const id of await supabase.cleanupArchives()){ await cache.del("boundary:room:"+id); engine.evictRoom(id); } } catch { console.error("Archive cleanup failed"); } finally {cleanupRunning=false;}
},60000).unref();
const persistenceInterval = setInterval(() => {
  for (const roomId of dirty.keys()) {
    if (inFlight.size >= 4) break;
    if (Date.now() - (lastPersistError.get(roomId) || 0) >= 5000) void flushRoom(roomId);
  }
  if (pendingEvents.length) void flushEvents();
}, 750).unref();

const restoreInFlight = new Map<string, Promise<void>>();

async function restoreRoom(roomId: string): Promise<void> {
  const id = roomId.trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,16}$/.test(id)) return;
  const inflight = restoreInFlight.get(id);
  if (inflight) return inflight;
  if (engine.hasRoom(id)) return;
  if (dirty.size >= 500 && !dirty.has(id)) throw new Error("Room recovery paused while storage recovers.");

  let pendingRecoveryPersist: PersistedRoomSnapshot | null = null;
  const task = coordinator.recoverMissingRoom(id, async () => {
    if (disbandedRooms.has(id) || (await cache.isRoomDisbanded?.(id))) return null;
    // Independent reads: preserve newest-version selection and existing recovery
    // semantics, but do not make the DB wait for a cache round-trip.
    const [redisRead, dbRead] = await Promise.allSettled([
      cache.getSharedJson ? cache.getSharedJson<PersistedRoomSnapshot>("boundary:room:" + id) : cache.getJson<PersistedRoomSnapshot>("boundary:room:" + id),
      supabase.loadRoomSnapshot<PersistedRoomSnapshot>(id),
    ]);
    if (redisRead.status === "rejected") throw redisRead.reason;
    const fromRedis = redisRead.value;
    const fromSupabase = dbRead.status === "fulfilled" ? dbRead.value : null;
    if (dbRead.status === "rejected") {
      if (!fromRedis) throw dbRead.reason;
      console.error("Using cached room while database is unavailable:", id);
    }
    if(supabase.enabled && fromRedis?.state.status==="complete" && !fromSupabase && !fromRedis.state.settings.isTestRoom){ if(dbRead.status==="rejected")throw dbRead.reason; await cache.del("boundary:room:"+id); return null; }
    if(supabase.enabled&&!fromSupabase && await supabase.isRoomExpired?.(id)) {await cache.markRoomDisbanded?.(id, OPEN_ROOM_TOMBSTONE_TTL_SECONDS);return null;}
    let latest = fromSupabase && (!fromRedis || (fromSupabase.state.version ?? 0) >= (fromRedis.state.version ?? 0)) ? fromSupabase : fromRedis;
    if (supabase.enabled && !latest) latest = await supabase.loadLatestCheckpoint?.<PersistedRoomSnapshot>(id) ?? null;
    if (!latest) return null;
    const trailing: Awaited<ReturnType<typeof supabase.loadRoomEvents<PersistedRoomSnapshot>>> = [];
    if (supabase.enabled && latest.state.status !== "complete") {
      let cursor = latest.state.version ?? 0;
      for (let page = 0; page < 10; page++) {
        const events = await supabase.loadRoomEvents<PersistedRoomSnapshot>(id, cursor, 200);
        trailing.push(...events);
        if (events.length < 200) break;
        const next = Math.max(...events.map(event => event.version));
        if (next <= cursor || page === 9) throw new Error("Recovery event window exceeded; checkpoint required.");
        cursor = next;
      }
    }
    if (disbandedRooms.has(id) || await cache.isRoomDisbanded?.(id)) return null;
    // An exact shared checkpoint must retain its original representation (and
    // version). Only an isolated cold recovery may change lifecycle state.
    if (latest === fromRedis && trailing.length === 0) return latest;
    const candidate = engine.prepareRecoverySnapshot(latest, trailing, !fromRedis);
    const durable = supabase.enabled && !candidate.state.settings.isTestRoom && id !== "TEST";
    if (durable && (candidate.state.version ?? 0) > (fromSupabase?.state.version ?? 0)) {
      pendingRecoveryPersist = candidate;
    }
    return candidate;
  }).then(async () => {
    if (pendingRecoveryPersist && !disbandedRooms.has(id) && engine.getRoomVersion(id) === (pendingRecoveryPersist.state.version ?? 0)) {
      dirty.set(id, pendingRecoveryPersist);
      await flushRoom(id);
    }
  }).catch(async error => {
    if (await cache.isRoomDisbanded?.(id)) return;
    throw error;
  }).finally(() => {
    restoreInFlight.delete(id);
  });
  restoreInFlight.set(id, task);
  return task;
}

const coordinator = new RoomCoordinator({
  engine,
  cache,
  supabase,
  canMutate:(id)=> {
    const usage = pendingEvents.roomUsage(id);
    return pendingEvents.length<1800 && pendingEvents.bytes<auditQueueBudget && (dirty.size<500 || dirty.has(id))
      && usage.length<128 && usage.bytes<Math.max(512*1024,Math.min(2*1024*1024,auditQueueBudget/4));
  },
  canEvict:(id)=>!dirty.has(id)&&!inFlight.has(id)&&!restoreInFlight.has(id)&&!(io?.sockets.adapter.rooms.get(id)?.size),
  onAuditEvent: (event) => {
    if (!supabase.enabled || event.roomId === "TEST" || engine.isTestRoom(event.roomId)) return;
    // Do not silently discard accepted events. Coordinator admission limits new work below.
    pendingEvents.push(event);
    if (!eventFlushInFlight && (event.eventType === "PLAYER_SOLD" || event.eventType === "AUCTION_COMPLETED")) {
      void flushEvents();
    }
  },
});

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY_HOPS ? Number(process.env.TRUST_PROXY_HOPS) : false);
let io: Server;
const resourceMonitor = new ResourceMonitor(
  () => ({ activeRooms: engine.listRoomIds().length, activeSockets: io?.engine?.clientsCount || 0 }),
  Boolean(env.cdnBaseUrl),
  () => supabase.outboundBodyBytes?.() ?? 0,
);
app.use(resourceMonitor.middleware());
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (env.nodeEnv === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  next();
});

const corsOrigin = buildCorsOriginChecker(env);
app.use(cors({ origin: corsOrigin, allowedHeaders: ["Content-Type", "x-admin-key", "x-participant-id", "x-room-access", "x-idempotency-key", "If-None-Match"], exposedHeaders: ["ETag", "X-Room-Server-Now"], maxAge: 600 }));
app.use(express.json({ limit: "1mb" }));
app.use(
  "/player-images",
  express.static(path.join(webPublicRoot, "player-images"), {
    maxAge: "365d",
    immutable: true,
    etag: true,
    setHeaders: (res, filePath) => {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      if (filePath.includes(`${path.sep}_stock${path.sep}`) || !/-[a-f0-9]{10,64}\.(?:webp|png|jpe?g|avif)$/i.test(filePath)) {
        res.setHeader("Cache-Control", "public, max-age=3600");
        res.setHeader("CDN-Cache-Control", "public, max-age=3600");
      } else {
        res.setHeader("CDN-Cache-Control", "public, max-age=31536000, immutable");
      }
    },
  }),
);

registerImageRoutes(app, {
  env,
  repository,
  engine,
  cache,
  supabase,
  manifestPath: playerImageManifestPath,
  webPublicRoot,
  setCompactMap: (nextMap) => {
    latestImageMap = nextMap;
  },
});

registerRoomRoutes(app, {
  env,
  repository,
  engine,
  cache,
  supabase,
  resolvePrimary,
  restoreRoom,
  coordinator,
  flushRoom,
  persistenceStatus: () => ({
    pending: dirty.size,
    failed: lastPersistError.size,
    pendingEvents: pendingEvents.length,
    failedEvents: pendingEvents.failedRooms,
  }),
  resourceStatus: () => resourceMonitor.sample(false),
});

const httpServer = createServer(app);
io = new Server(httpServer, {
  cors: { origin: corsOrigin, methods: ["GET", "POST"] },
  transports: ["websocket", "polling"],
  maxHttpBufferSize: 32 * 1024,
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (typeof corsOrigin === "function") corsOrigin(origin, (error, allowed) => callback(error?.message ?? null, Boolean(allowed)));
    else callback(null, true);
  },
  perMessageDeflate: socketCompressionOptions(process.env.WS_COMPRESSION_CONCURRENCY),
  httpCompression: { threshold: 2048 },
  pingInterval: 25000,
  pingTimeout: 20000,
});

await coordinator.init(io);
const voiceGateway = registerVoiceGateway(io, { engine, coordinator, cache, restoreRoom, recordBytes: bytes => resourceMonitor.recordWsBytes(0, bytes), recordProviderBytes: bytes => resourceMonitor.recordVoiceProviderBytes(bytes) });
registerSocketGateway(io, engine, restoreRoom, coordinator, (bytes) => resourceMonitor.recordWsBytes(0, bytes));
resourceMonitor.start(60_000);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const msg = getErrorMessage(error);
  if (msg.includes("CORS policy")) return res.status(403).json({ error: msg });
  const bodyError = safeBodyParserError(error);
  if (bodyError) return res.status(bodyError.status).json({ error: bodyError.message });
  if (error instanceof multer.MulterError) return res.status(400).json({ error: error.message });
  // Never log raw request bodies, headers, credential-bearing errors or upstream payloads.
  console.error("Unexpected request error:", error instanceof Error ? error.name : "UnknownError");
  res.status(500).json({ error: "Unexpected server error." });
});

const tickInterval = setInterval(() => void coordinator.runTickCycle(), 250).unref();

let shuttingDown=false;
const shutdown = async () => {
  if(shuttingDown)return;
  shuttingDown=true;
  coordinator.beginDrain();
  clearInterval(tickInterval);
  clearInterval(persistenceInterval);
  clearInterval(cleanupInterval);
  resourceMonitor.stop();
  await Promise.race([
    (async () => {
      await coordinator.waitForMutations();
      await Promise.allSettled(inFlight.values());
      await Promise.allSettled([...dirty.keys()].map(flushRoom));
      await flushEvents();
    })(),
    new Promise(resolve => setTimeout(resolve, 8000))
  ]);
  if (dirty.size || pendingEvents.length) console.error("Shutdown with unsaved state:", {rooms:dirty.size,events:pendingEvents.length});
  await Promise.race([voiceGateway.close(), new Promise(resolve => setTimeout(resolve, 8000))]);
  io.disconnectSockets(true);
  await coordinator.close();
  await cache.close();
  httpServer.close(() => process.exit(0));
};
process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());

httpServer.listen(env.port, () => {
  console.log(`Boundary Auction API listening on http://localhost:${env.port}`);
  console.log(`Loaded ${snapshot.players.length} players | Cache: ${cache.mode} | Supabase: ${supabase.enabled ? "enabled" : "local-memory"}`);
});
