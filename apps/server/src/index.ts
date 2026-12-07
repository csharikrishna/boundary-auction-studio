import dotenv from "dotenv";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { Server } from "socket.io";
import { AuctionEngine, type PersistedRoomSnapshot } from "./auction/engine.js";
import { DataRepository } from "./data/repository.js";
import { registerImageRoutes } from "./http/imageRoutes.js";
import { registerRoomRoutes } from "./http/roomRoutes.js";
import { getErrorMessage } from "./http/utils.js";
import { buildCorsOriginChecker, loadServerEnv } from "./infra/env.js";
import { createCacheClient } from "./infra/redisCache.js";
import { createSupabaseStore } from "./infra/supabaseStore.js";
import { getCompactImageMap, resolveCachedPlayerImage, type CompactPlayerImage } from "./media/imageManifest.js";
import type { Purchase } from "./types.js";
import { registerSocketGateway } from "./ws/socketGateway.js";

dotenv.config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const env = loadServerEnv();
if (env.nodeEnv === "production" && !env.importAdminKey) throw new Error("IMPORT_ADMIN_KEY is required in production.");
const repository = new DataRepository();
const snapshot = await repository.load();
const playerImageManifestPath = fileURLToPath(new URL("../../../data/player-images/index.json", import.meta.url));
const webPublicRoot = fileURLToPath(new URL("../../../apps/web/public", import.meta.url));

let latestImageMap: Map<string, CompactPlayerImage> = await getCompactImageMap(playerImageManifestPath);
const resolvePrimary = (playerId: string, playerName?: string) =>
  latestImageMap.get(playerId) || resolveCachedPlayerImage(playerId, playerName) || null;

const cache = await createCacheClient(env.redisUrl);
const supabase = createSupabaseStore(env.supabaseUrl, env.supabaseServiceKey);
const engine = new AuctionEngine(snapshot, resolvePrimary);

// Persist live room snapshots into Redis (hot cache) + Supabase (durable storage) without blocking WebSocket ticks
const persistTimers = new Map<string, NodeJS.Timeout>();
const lastSnapshots = new Map<string, PersistedRoomSnapshot>();
engine.on("persist", (roomId: string, roomSnapshot: PersistedRoomSnapshot | null) => {
  if (!roomSnapshot) return;
  const hasActivity =
    (roomSnapshot.state.participants?.length || 0) > 0 ||
    roomSnapshot.totalBids > 0 ||
    roomSnapshot.purchases.length > 0 ||
    roomSnapshot.state.status !== "waiting";
  if (!hasActivity) return;

  lastSnapshots.set(roomId, roomSnapshot);
  void cache.setJson(`boundary:room:${roomId}`, roomSnapshot, 6 * 3600);
  if (supabase.enabled) {
    const existing = persistTimers.get(roomId);
    if (existing) clearTimeout(existing);
    const delayMs = roomSnapshot.state.status === "ready" || roomSnapshot.state.status === "complete" ? 10 : 750;
    persistTimers.set(
      roomId,
      setTimeout(() => {
        persistTimers.delete(roomId);
        void supabase.saveRoomSnapshot(roomId, roomSnapshot, roomSnapshot.state.status);
      }, delayMs),
    );
  }
});

engine.on("evict", (roomId: string) => {
  const existing = persistTimers.get(roomId);
  if (existing) {
    clearTimeout(existing);
    persistTimers.delete(roomId);
  }
  lastSnapshots.delete(roomId);
});

engine.on("purchase", (roomId: string, purchase: Purchase) => {
  if (!supabase.enabled) return;
  void (async () => {
    const latest = lastSnapshots.get(roomId);
    if (latest) {
      const pending = persistTimers.get(roomId);
      if (pending) {
        clearTimeout(pending);
        persistTimers.delete(roomId);
      }
      await supabase.saveRoomSnapshot(roomId, latest, latest.state.status);
    }
    await supabase.recordPurchase(roomId, purchase);
  })();
});

const restoreInFlight = new Map<string, Promise<void>>();

async function restoreRoom(roomId: string): Promise<void> {
  const id = roomId.trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,16}$/.test(id) || engine.hasRoom(id)) return;
  const inflight = restoreInFlight.get(id);
  if (inflight) return inflight;

  const task = (async () => {
    const fromRedis = await cache.getJson<PersistedRoomSnapshot>(`boundary:room:${id}`);
    if (fromRedis) {
      engine.hydrateRoomSnapshot(fromRedis);
      return;
    }
    if (supabase.enabled) {
      const fromSupabase = await supabase.loadRoomSnapshot<PersistedRoomSnapshot>(id);
      if (fromSupabase) {
        engine.hydrateRoomSnapshot(fromSupabase);
        await cache.setJson(`boundary:room:${id}`, fromSupabase, 6 * 3600);
      }
    }
  })().finally(() => {
    restoreInFlight.delete(id);
  });
  restoreInFlight.set(id, task);
  return task;
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY_HOPS ? Number(process.env.TRUST_PROXY_HOPS) : false);
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (env.nodeEnv === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  next();
});

const corsOrigin = buildCorsOriginChecker(env);
app.use(cors({ origin: corsOrigin, allowedHeaders: ["Content-Type", "x-admin-key", "x-participant-id"] }));
app.use(express.json({ limit: "1mb" }));
app.use(
  "/player-images",
  express.static(path.join(webPublicRoot, "player-images"), {
    maxAge: "365d",
    immutable: true,
    etag: true,
    setHeaders: (res, filePath) => {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      if (filePath.includes(`${path.sep}_stock${path.sep}`)) {
        res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=2592000");
        res.setHeader("CDN-Cache-Control", "public, max-age=604800");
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
});

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: corsOrigin, methods: ["GET", "POST"] },
  transports: ["websocket", "polling"],
  maxHttpBufferSize: 32 * 1024,
  perMessageDeflate: { threshold: 2048 },
  pingInterval: 15000,
  pingTimeout: 8000,
});

registerSocketGateway(io, engine, restoreRoom);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const msg = getErrorMessage(error);
  if (msg.includes("CORS policy")) return res.status(403).json({ error: msg });
  console.error(error);
  if (error instanceof multer.MulterError) return res.status(400).json({ error: error.message });
  res.status(500).json({ error: msg });
});

const tickInterval = setInterval(() => engine.tick(), 250).unref();

const shutdown = async () => {
  clearInterval(tickInterval);
  const dirtyRooms = [...persistTimers.keys()];
  for (const timer of persistTimers.values()) clearTimeout(timer);
  persistTimers.clear();
  if (dirtyRooms.length > 0 && supabase.enabled) {
    await Promise.race([
      Promise.allSettled(
        dirtyRooms.map((roomId) => {
          const snap = lastSnapshots.get(roomId);
          return snap ? supabase.saveRoomSnapshot(roomId, snap, snap.state.status) : Promise.resolve();
        }),
      ),
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
  }
  await cache.close();
  httpServer.close(() => process.exit(0));
};
process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());

httpServer.listen(env.port, () => {
  console.log(`Boundary Auction API listening on http://localhost:${env.port}`);
  console.log(`Loaded ${snapshot.players.length} players | Cache: ${cache.mode} | Supabase: ${supabase.enabled ? "enabled" : "local-memory"}`);
});
