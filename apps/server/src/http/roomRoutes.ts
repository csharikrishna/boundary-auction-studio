import { registerHealthRoutes } from "./healthRoutes.js";
import { roomCreateSchema } from "./roomSchemas.js";
import {registerArchiveRoutes} from "./archiveRoutes.js";
import { createHash, randomUUID } from "node:crypto";
import type { Express } from "express";
import multer from "multer";
import { previewAuctionWorkbook } from "../data/workbookPreview.js";
import { z } from "zod";
import { MAX_ACTIVE_ROOMS, type AuctionEngine } from "../auction/engine.js";
import { DEFAULT_TEAMS } from "../auction/rules.js";
import type { DataRepository } from "../data/repository.js";
import type { ServerEnv } from "../infra/env.js";
import {
  hashRoomPasscodeAsync,
  issueParticipantCredential,
  issueRoomAccessToken,
  shouldRotateCredential,
  verifyParticipantCredential,
  verifyRoomAccessToken,
  verifyRoomPasscodeAsync,
} from "../infra/participantSession.js";
import type { RoomCoordinator } from "../infra/roomCoordinator.js";
import type { CacheClient } from "../infra/redisCache.js";
import type { SupabaseStore } from "../infra/supabaseStore.js";
import type { CompactPlayerImage } from "../media/imageManifest.js";
import { registerTradeRoutes } from "./tradeRoutes.js";
import { asyncRoute, generateRoomCode, getErrorMessage, isAuthorizedAdmin, requireAdmin, uploadCapacity } from "./utils.js";

const workbookUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1, fields: 0, parts: 2 } });

export function registerRoomRoutes(
  app: Express,
  deps: {
    env: ServerEnv;
    repository: DataRepository;
    engine: AuctionEngine;
    cache: CacheClient;
    supabase: SupabaseStore;
    resolvePrimary: (playerId: string, playerName?: string) => CompactPlayerImage | null;
    restoreRoom: (roomId: string) => Promise<void>;
    coordinator?: RoomCoordinator;
    flushRoom?: (roomId: string) => Promise<void>;
    persistenceStatus?: () => { pending: number; failed: number; pendingEvents?: number; failedEvents?: number };
    resourceStatus?: () => import("../infra/resourceMonitor.js").ResourceSnapshot;
  },
): void {
  const { env, repository, engine, cache, supabase, resolvePrimary, restoreRoom, coordinator, flushRoom } = deps;
  const runMutate = async <T>(roomId: string, fn: () => T, opts?: { skipPreRead?: boolean; bid?: boolean; revokeReason?: string; authorize?: () => Promise<void> }): Promise<T> =>
    coordinator ? coordinator.withRoomMutation(roomId, fn, opts) : fn();
  const ensureRoom = async (rawRoomId: string | string[] | undefined) => {
    const roomId = String(rawRoomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    return roomId;
  };
  const localIdempotency = new Map<string, { expiresAt: number; fingerprint:string; payload: Record<string, unknown> }>();

  registerHealthRoutes(app, deps);

  app.get("/api/dashboard", asyncRoute(async (_req, res) => {
    const cacheKey = "boundary:api:dashboard";
    const cached = await cache.getJson<Record<string, unknown>>(cacheKey);
    if (cached) {
      res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=60");
      return res.json(cached);
    }
    const data = repository.get();
    let totalSpendLakh=0,totalBids=0;
    let top:(typeof data.purchases)[number]|undefined;
    for(const purchase of data.purchases){totalSpendLakh+=purchase.priceLakh;totalBids+=purchase.bidCount;if(!top||purchase.priceLakh>top.priceLakh)top=purchase;}
    const payload = {
      players: data.players.length,
      processed: data.counts.processedPlayers,
      sold: data.purchases.length,
      unsold: data.unsoldPlayers.length,
      notReached: data.notReachedPlayers.length,
      teams: data.teams.length,
      totalSpendCrore: Number((totalSpendLakh / 100).toFixed(2)),
      totalBids,
      topPurchase: top ? { playerName: top.playerName, teamCode: top.teamCode, priceCrore: top.priceCrore } : null,
    };
    void cache.setJson(cacheKey, payload, 60);
    res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=60");
    res.json(payload);
  }));

  const discoverOpenRooms = async () => {
    const candidateIds = new Set<string>(engine.listRoomIds());
    const [cachedIds, dbRows] = await Promise.all([
      cache.listOpenRoomIds ? cache.listOpenRoomIds().catch(() => []) : Promise.resolve([]),
      supabase.enabled && supabase.listOpenRooms ? supabase.listOpenRooms().catch(() => []) : Promise.resolve([]),
    ]);
    for (const id of cachedIds) candidateIds.add(id.trim().toUpperCase());
    for (const row of dbRows) {
      const snap = row.snapshot_json as { state?: { settings?: { isOpenMatchmaking?: boolean } } } | null;
      if (snap?.state?.settings?.isOpenMatchmaking) candidateIds.add(row.room_id.trim().toUpperCase());
    }
    const now = Date.now();
    const rooms = [];
    for (const id of candidateIds) {
      if (!id || id === "STARTER" || id === "TEST") continue;
      if (await cache.isRoomDisbanded?.(id)) {
        void cache.unregisterOpenRoom?.(id);
        continue;
      }
      if (!engine.hasRoom(id)) {
        try { await restoreRoom(id); } catch { continue; }
      }
      if (!engine.hasRoom(id)) {
        void cache.unregisterOpenRoom?.(id);
        continue;
      }
      const room = engine.getState(id);
      if (!room.settings.isOpenMatchmaking || room.settings.isPrivate || room.settings.isTestRoom || room.status === "complete") continue;
      const players = room.participants?.length || 0;
      if (room.status === "waiting" && players < 2 && room.waitingExpiresAt != null && now >= room.waitingExpiresAt) continue;
      if (room.disbandAt != null && now >= room.disbandAt) continue;
      const freeTeams = room.teams.filter((team) => !team.ownerParticipantId);
      if (!freeTeams.length) continue;
      const activePeers = room.teams.filter((t) => t.ownerParticipantId || t.spentLakh > 0 || t.squad.length > 0);
      const purseBasis = activePeers.length ? activePeers : room.teams;
      const averagePurseLakh = Math.round(purseBasis.reduce((sum, team) => sum + team.purseLakh, 0) / purseBasis.length);
      const connectedPlayers = (room.participants || []).filter((p) => p.connected).length;
      rooms.push({
        roomId: id,
        status: room.status,
        players,
        connectedPlayers,
        capacity: room.teams.length,
        freeTeams: freeTeams.length,
        averagePurseLakh,
        startingPurseLakh: room.settings.startingPurseLakh,
        auctionMode: room.settings.auctionMode || "mega",
        currentLot: room.currentPlayerIndex + 1,
        isOpenMatchmaking: true as const,
        waitingExpiresAt: room.waitingExpiresAt ?? null,
        autoStartAt: room.autoStartAt ?? null,
        paused: Boolean(room.paused),
        pausedReason: room.pausedReason ?? null,
      });
    }
    return rooms.sort((a, b) => b.players - a.players || b.connectedPlayers - a.connectedPlayers);
  };

  app.get("/api/open-rooms", asyncRoute(async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ rooms: await discoverOpenRooms() });
  }));

  app.post("/api/open-rooms/autojoin", asyncRoute(async (req, res) => {
    const parsed = z.object({
      managerName: z.string().trim().min(2).max(24),
      roomId: z.string().optional(),
      participantId: z.string().max(120).optional(),
    }).safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Enter a manager name with 2–24 characters." });
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    if (!(await cache.consumeRateLimit("autojoin:" + clientIp, 12, 60_000))) {
      return res.status(429).json({ error: "Please wait before joining another room." });
    }

    const requestedRoomId = parsed.data.roomId?.trim().toUpperCase();
    const tryJoinRoom = async (targetId: string) => {
      if (await cache.isRoomDisbanded?.(targetId)) {
        const err = new Error("This open room has been disbanded.");
        (err as Error & { code?: string }).code = "ROOM_DISBANDED";
        throw err;
      }
      if (!engine.hasRoom(targetId)) await restoreRoom(targetId);
      if (!engine.hasRoom(targetId)) {
        const err = new Error("Room is no longer available.");
        (err as Error & { code?: string }).code = "ROOM_UNAVAILABLE";
        throw err;
      }
      const existingRaw = req.headers?.["x-participant-id"] || parsed.data.participantId;
      const existingCred = verifyParticipantCredential(targetId, existingRaw);
      const validExisting = existingCred && !(await coordinator?.isTokenRevoked(existingCred)) ? existingCred : "";
      let credential = issueParticipantCredential(targetId);
      const outcome = await runMutate(
        targetId,
        () => {
          const current = engine.getState(targetId);
          if (!current.settings.isOpenMatchmaking || current.settings.isPrivate || current.settings.isTestRoom || current.status === "complete") {
            const err = new Error("Room is no longer available.");
            (err as Error & { code?: string }).code = "ROOM_UNAVAILABLE";
            throw err;
          }
          const existingSeatId = validExisting ? engine.getSeatId(validExisting) : null;
          const existingSeat = existingSeatId ? current.teams.find((t) => t.ownerParticipantId === existingSeatId) : undefined;
          if (existingSeat && engine.hasParticipant(targetId, validExisting)) {
            if (shouldRotateCredential(validExisting)) {
              const rotated = engine.rotateParticipantCredential(targetId, validExisting, credential);
              const joined = engine.joinRoom(targetId, { participantId: credential, managerName: parsed.data.managerName, teamCode: existingSeat.code, connected: false });
              return { state: joined, revokedRawParticipantId: rotated.revokedRawParticipantId, revokedSeatId: rotated.revokedSeatId };
            }
            credential = validExisting;
            return { state: engine.joinRoom(targetId, { participantId: credential, managerName: parsed.data.managerName, teamCode: existingSeat.code, connected: false }) };
          }
          if (current.status === "waiting" && (current.participants?.length || 0) < 2 && current.waitingExpiresAt != null && Date.now() >= current.waitingExpiresAt) {
            const err = new Error("This open room has been disbanded.");
            (err as Error & { code?: string }).code = "ROOM_DISBANDED";
            throw err;
          }
          const free = current.teams.filter((team) => !team.ownerParticipantId);
          if (!free.length) {
            const err = new Error("This room is full.");
            (err as Error & { code?: string }).code = "ROOM_FULL";
            throw err;
          }
          const activePeers = current.teams.filter((t) => t.ownerParticipantId || t.spentLakh > 0 || t.squad.length > 0);
          const basis = activePeers.length ? activePeers : current.teams;
          const average = basis.reduce((sum, team) => sum + team.purseLakh, 0) / basis.length;
          free.sort((a, b) => Math.abs(a.purseLakh - average) - Math.abs(b.purseLakh - average));
          return { state: engine.joinRoom(targetId, { participantId: credential, managerName: parsed.data.managerName, teamCode: free[0].code, connected: false }) };
        },
        { revokeReason: "Session rotated" },
      );
      return { ...outcome.state, participantCredential: credential };
    };

    if (requestedRoomId) {
      try {
        const joined = await tryJoinRoom(requestedRoomId);
        res.setHeader("Cache-Control", "no-store");
        return res.json(joined);
      } catch (error) {
        const msg = getErrorMessage(error);
        const code = (error as { code?: string })?.code;
        if (code === "ROOM_DISBANDED" || msg.toLowerCase().includes("disbanded")) {
          return res.status(410).json({ error: msg, code: "ROOM_DISBANDED", disbanded: true });
        }
        if (code === "ROOM_FULL" || msg.toLowerCase().includes("full")) {
          return res.status(409).json({ error: msg, code: "ROOM_FULL" });
        }
        if (code === "ROOM_UNAVAILABLE") {
          return res.status(404).json({ error: msg, code: "ROOM_UNAVAILABLE" });
        }
        if (msg.includes("Storage") || msg.includes("coordination") || msg.includes("unavailable")) {
          return res.status(503).json({ error: msg, code: "STORAGE_UNAVAILABLE" });
        }
        return res.status(409).json({ error: msg });
      }
    }

    const candidates = await discoverOpenRooms();
    for (const candidate of candidates) {
      try {
        const joined = await tryJoinRoom(candidate.roomId);
        res.setHeader("Cache-Control", "no-store");
        return res.json(joined);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        // Only definite pre-commit rejections permit another admission attempt.
        if (code === "ROOM_FULL" || code === "ROOM_DISBANDED" || code === "ROOM_UNAVAILABLE") continue;
        return res.status(503).json({ error: "Room admission could not be confirmed. Check your existing seat before retrying.", code: "ADMISSION_UNCERTAIN" });
      }
    }

    // No suitable open room found: create a new open matchmaking room with quick-play defaults.
    if ((deps.persistenceStatus?.().pending ?? 0) >= 500) {
      return res.status(503).json({ error: "Room creation paused while storage recovers.", code: "STORAGE_UNAVAILABLE" });
    }
    try {
      let newRoomId = generateRoomCode();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (!engine.hasRoom(newRoomId) && !(await cache.isRoomDisbanded?.(newRoomId))) break;
        newRoomId = generateRoomCode();
      }
      if (supabase.enabled) {
        if (!supabase.reserveRoomCode) throw new Error("Room reservation unavailable.");
        let reserved = false;
        for (let i = 0; i < 5; i++) {
          if (await supabase.reserveRoomCode(newRoomId)) { reserved = true; break; }
          newRoomId = generateRoomCode();
        }
        if (!reserved) throw new Error("Unable to reserve open room code; retry shortly.");
      }
      const credential = issueParticipantCredential(newRoomId);
      const createdState = await runMutate(
        newRoomId,
        () => {
          engine.createRoom(newRoomId, {
            bidTimerSeconds: 10,
            startingPurseLakh: 12000,
            bidIncrementLakh: 20,
            maxSquadSize: 25,
            maxOverseasPlayers: 8,
            auctionMode: "quick",
            bidIncrementMode: "ipl",
            autoAdvanceSeconds: 3,
            aiBotsEnabled: false,
            isPrivate: false,
            isOpenMatchmaking: true,
            isTestRoom: false,
          });
          return engine.joinRoom(newRoomId, {
            participantId: credential,
            managerName: parsed.data.managerName,
            teamCode: DEFAULT_TEAMS[0].code,
            connected: false,
          });
        },
        { skipPreRead: true },
      );
      await cache.registerOpenRoom?.(newRoomId);
      res.setHeader("Cache-Control", "no-store");
      return res.status(201).json({ ...createdState, participantCredential: credential, created: true });
    } catch (error) {
      const msg = getErrorMessage(error);
      const status = msg.includes("Storage") || msg.includes("coordination") || msg.includes("unavailable") ? 503 : 409;
      return res.status(status).json({ error: msg, ...(status === 503 ? { code: "STORAGE_UNAVAILABLE" } : {}) });
    }
  }));

  app.get("/api/teams", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=120");
    res.json(repository.get().teams);
  });

  app.get("/api/players", asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    res.setHeader("Cache-Control", "no-store");
    const data = repository.get();
    const query = String(req.query.q || "").trim().toLowerCase();
    const role = String(req.query.role || "").trim().toLowerCase();
    const set = String(req.query.set || "").trim().toLowerCase();
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 30)));
    const offset = Math.max(0, Number(req.query.offset || 0));
    const cacheKey = `boundary:api:players:${query}:${role}:${set}:${limit}:${offset}`;
    const cached = await cache.getJson<{ total: number; items: unknown[] }>(cacheKey);
    if (cached) {
      return res.json(cached);
    }
    const players = data.players.filter((player) =>
      (!query || player.name.toLowerCase().includes(query) || player.id.toLowerCase().includes(query)) &&
      (!role || player.role.toLowerCase() === role) &&
      (!set || player.set.toLowerCase() === set),
    );
    const items = players.slice(offset, offset + limit).map((player) => ({
      ...player,
      primaryImage: resolvePrimary(player.id, player.name),
    }));
    const payload = { total: players.length, items };
    void cache.setJson(cacheKey, payload, 120);
    res.json(payload);
  }));

  app.get("/api/purchases", (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    res.setHeader("Cache-Control", "no-store");
    const data = repository.get();
    const team = String(req.query.team || "").toUpperCase();
    const limit = Math.min(250, Math.max(1, Number(req.query.limit || 50)));
    const items = data.purchases
      .filter((purchase) => !team || purchase.teamCode === team)
      .sort((a, b) => b.priceLakh - a.priceLakh)
      .slice(0, limit)
      .map((purchase) => ({
        ...purchase,
        primaryImage: resolvePrimary(purchase.playerId, purchase.playerName),
      }));
    res.json(items);
  });


  const readParticipantId = (req: { headers?: Record<string, unknown>; params: Record<string, unknown> }) =>
    verifyParticipantCredential(String(req.params.roomId || ""), req.headers?.["x-participant-id"]);

  const readValidParticipantId = async (req: { headers?: Record<string, unknown>; params: Record<string, unknown> }) => {
    const pid = readParticipantId(req);
    if (!pid) return "";
    if (coordinator && (await coordinator.isTokenRevoked(pid))) return "";
    return pid;
  };

  const hasRoomAccess = (roomId: string, req: { headers?: Record<string, unknown> }, validPid: string) => {
    if (!engine.hasRoom(roomId) || !engine.isPrivateRoom(roomId)) return true;
    if (engine.hasParticipant(roomId, validPid)) return true;
    return verifyRoomAccessToken(roomId, req.headers?.["x-room-access"]);
  };

  app.get("/api/rooms/:roomId", asyncRoute(async (req, res) => {
    const roomId = String(req.params.roomId || "");
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    if (!(await cache.consumeRateLimit("read:" + clientIp, 180, 60000))) return res.status(429).json({ error: "Room read rate limit reached." });
    res.setHeader("Cache-Control", "no-store");
    const validPid = await readValidParticipantId(req);
    const normalizedId = roomId.trim().toUpperCase();
    if(supabase.enabled && supabase.loadArchive && (!engine.hasRoom(roomId)||engine.getState(roomId).status==="complete")){
      const archived=await supabase.loadArchive<import("../auction/engine.js").PersistedRoomSnapshot>(normalizedId);
      if(archived){const s=archived.snapshot_json.state;const member=validPid&&s.teams.some(t=>t.ownerParticipantId===validPid);
        if(s.settings.isPrivate&&!member&&!verifyRoomAccessToken(roomId,req.headers["x-room-access"]))return res.status(403).json({error:"Private archive requires room access.",requiresPasscode:true});
        // Small transition state; detailed finalized data comes only from the archive projection.
        return res.json({roomId:s.roomId,status:"complete",version:s.version,settings:{...s.settings,webhookUrl:undefined},teams:[],events:[],currentAuction:null,currentPlayerIndex:s.currentPlayerIndex,queueLength:s.queueLength,...(member?{viewerSeatId:engine.getSeatId(validPid)}:{})});
      }
      if(await supabase.isRoomExpired?.(normalizedId))return res.status(404).json({error:"Auction archive expired."});
    }
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    if (!engine.hasRoom(roomId) && (await cache.isRoomDisbanded?.(roomId.toUpperCase()))) {
      return res.status(410).json({ error: "This open room was disbanded.", code: "ROOM_DISBANDED", disbanded: true });
    }
    if (engine.hasRoom(roomId) && !hasRoomAccess(roomId, req, validPid)) {
      return res.status(403).json({ error: "This room is private. Enter the room passcode to continue.", requiresPasscode: true });
    }
    try {
      const projected = engine.getState(roomId, engine.hasParticipant(roomId, validPid) ? validPid : undefined);
      const state = { ...projected, viewerSeatId: projected.viewerSeatId ?? null };
      // Hash the authorized representation, not only its version: restored state
      // and viewer-specific fields can differ even at the same version.
      const { serverNow, ...stableState } = state;
      const etag = `W/"room-${createHash("sha256").update(JSON.stringify(stableState)).digest("hex")}"`;
      res.setHeader("ETag", etag);
      res.setHeader("X-Room-Server-Now", String(serverNow ?? Date.now()));
      if (req.headers["if-none-match"] === etag) return res.status(304).end();
      res.json(state);
    }
    catch (error) { res.status(404).json({ error: getErrorMessage(error) }); }
  }));

  app.get("/api/rooms/:roomId/pool", asyncRoute(async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    const validPid = await readValidParticipantId(req);
    if (!(await cache.consumeRateLimit("pool:" + clientIp, 180, 60_000)) || !(await cache.consumeRateLimit("pool-seat:" + (validPid || clientIp), 60, 60_000))) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(429).json({ error: "Pool search rate limit reached. Wait a moment before paging further." });
    }
    const roomId = String(req.params.roomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    res.setHeader("Cache-Control", "no-store");
    if (engine.hasRoom(roomId) && !hasRoomAccess(roomId, req, validPid)) {
      return res.status(403).json({ error: "This room is private. Enter the room passcode to continue.", requiresPasscode: true });
    }
    try {
      const poolOpts = {
        status: String(req.query.status || "pending"),
        category: String(req.query.category || "all"),
        q: String(req.query.q || "").slice(0, 100),
        sortBy: String(req.query.sortBy || "order"),
        set: String(req.query.set ?? "").slice(0, 120),
        origin: String(req.query.origin ?? "all"),
        capped: String(req.query.capped ?? "all"),
        ids: typeof req.query.ids === "string" ? req.query.ids.split(",").filter(Boolean).slice(0, 100) : undefined,
        limit: Math.min(24, Math.max(1, Number(req.query.limit || 24))),
        offset: Math.max(0, Number(req.query.offset || 0)),
      };
      const poolVer = engine.getPoolVersion(roomId);
      const etag = `W/"pool-${roomId.toUpperCase()}-${poolVer}-${createHash("sha1").update(JSON.stringify(poolOpts)).digest("hex").slice(0, 10)}"`;
      res.setHeader("ETag", etag);
      if (req.headers["if-none-match"] === etag) {
        return res.status(304).end();
      }
      res.json(engine.getPool(roomId, poolOpts));
    } catch (error) {
      res.status(404).json({ error: getErrorMessage(error) });
    }
  }));

  app.get("/api/rooms/:roomId/events", asyncRoute(async (req, res) => {
    const roomId = String(req.params.roomId || "").trim().toUpperCase();
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    if (!(await cache.consumeRateLimit("events:" + clientIp, 60, 60_000))) {
      return res.status(429).json({ error: "Audit event rate limit reached." });
    }
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    if (!engine.hasRoom(roomId)) return res.status(404).json({ error: "Room not found." });
    res.setHeader("Cache-Control", "no-store");
    const validPid = await readValidParticipantId(req);
    const isMember = Boolean(validPid && engine.hasParticipant(roomId, validPid));
    const hasAdmin = Boolean(env.importAdminKey && req.header("x-admin-key")) ? isAuthorizedAdmin(req, res, env) : false;
    if (req.header("x-admin-key") && !hasAdmin) return;
    if (!isMember && !hasAdmin) return res.status(401).json({ error: "Join the room to inspect its audit log." });
    const rawAfter = Number(req.query.afterVersion ?? 0);
    const afterVersion = Number.isFinite(rawAfter) && rawAfter >= 0 ? Math.trunc(rawAfter) : 0;
    if (supabase.enabled) {
      try {
        const rows = await supabase.loadRoomEvents(roomId, afterVersion, 100);
        return res.json({ roomId, source: "supabase", items: rows.map((r) => ({ id: r.id, version: r.version, eventType: r.event_type, actorSeat: r.actor_seat, payload: r.payload_json, createdAt: r.created_at })) });
      } catch { /* fallback to recent in-memory events */ }
    }
    const state = engine.getState(roomId, validPid);
    res.json({ roomId, source: "memory", items: state.events });
  }));

  app.post("/api/rooms/:roomId/unlock", asyncRoute(async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    const roomId = String(req.params.roomId || "").trim().toUpperCase();
    if (!(await cache.consumeRateLimit("unlock:" + clientIp, 10, 5 * 60_000)) || !(await cache.consumeRateLimit("unlock-room:" + roomId, 25, 5 * 60_000))) {
      return res.status(429).json({ error: "Too many passcode attempts. Please wait a few minutes." });
    }
    const schema = z.object({ passcode: z.string().trim().min(1).max(64) });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Enter the room passcode." });
    if(!engine.hasRoom(roomId)&&supabase.enabled&&supabase.loadArchive){
      const archive=await supabase.loadArchive<import("../auction/engine.js").PersistedRoomSnapshot>(roomId);
      if(archive){res.setHeader("Cache-Control","no-store");if(!archive.snapshot_json.state.settings.isPrivate)return res.json({ok:true});if(!await verifyRoomPasscodeAsync(roomId,parsed.data.passcode,archive.snapshot_json.passcodeHash))return res.status(403).json({error:"Incorrect room passcode."});return res.json({ok:true,roomAccessToken:issueRoomAccessToken(roomId)});}
    }
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    if (!engine.hasRoom(roomId)) return res.status(404).json({ error: "Room not found." });
    res.setHeader("Cache-Control", "no-store");
    if (!engine.isPrivateRoom(roomId)) return res.json({ ok: true });
    if (!await verifyRoomPasscodeAsync(roomId, parsed.data.passcode, engine.getRoomPasscodeHash(roomId))) {
      return res.status(403).json({ error: "Incorrect room passcode." });
    }
    res.json({ ok: true, roomAccessToken: issueRoomAccessToken(roomId) });
  }));

  app.use("/api/rooms/:roomId", async (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" || req.path === "/unlock") {
      next();
      return;
    }
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    const validPid = await readValidParticipantId(req);
    if (!(await cache.consumeRateLimit("write:" + clientIp, 120, 10_000)) || !(await cache.consumeRateLimit("write-seat:" + (validPid || clientIp), 60, 10_000))) {
      res.status(429).json({ error: "Too many room actions from this IP. Slow down briefly." });
      return;
    }
    try {
      const roomId = String(req.params.roomId || "");
      if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
      if (!engine.hasRoom(roomId)) {
        if (await cache.isRoomDisbanded?.(roomId.toUpperCase())) {
          res.status(410).json({ error: "This open room was disbanded.", code: "ROOM_DISBANDED", disbanded: true });
          return;
        }
        res.status(404).json({ error: "Room not found." });
        return;
      }
      const enrollment = req.path === "/join" || req.path === "/sessions/prepare";
      if (enrollment && !hasRoomAccess(roomId, req, validPid)) {
        res.status(403).json({ error: "This room is private. Enter the room passcode first.", requiresPasscode: true });
        return;
      }
      if (!enrollment && !engine.hasParticipant(roomId, validPid)) {
        res.status(401).json({ error: readParticipantId(req) ? "Session revoked. Rejoin the room to continue." : "Join the room before performing this action." });
        return;
      }
      next();
    } catch (error) { next(error); }
  });

  registerArchiveRoutes(app,{engine,cache,supabase,coordinator,flushRoom});
  registerTradeRoutes(app, { engine, restoreRoom, coordinator });

  app.post("/api/rooms", asyncRoute(async (req, res) => {
    const started = performance.now();
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    if ((deps.persistenceStatus?.().pending ?? 0) >= 500) return res.status(503).json({ error: "Room creation paused while storage recovers." });
    const parsed = roomCreateSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid room settings.", details: parsed.error.flatten() });
    if (parsed.data.isPrivate && (!parsed.data.roomPasscode || parsed.data.roomPasscode.length < 4)) {
      return res.status(400).json({ error: "Private rooms require a 4–32 character passcode." });
    }
    if (parsed.data.creator && ![...DEFAULT_TEAMS, ...(parsed.data.extraTeams || [])].some((t) => t.code.toUpperCase() === parsed.data.creator!.teamCode)) return res.status(400).json({ error: "Select a valid creator franchise." });

    const rawIdemKey = String(req.header("x-idempotency-key") || "").trim().slice(0, 64);
    const idemCacheKey = /^[a-zA-Z0-9_-]{8,64}$/.test(rawIdemKey) ? `boundary:create:idem:${clientIp}:${rawIdemKey}` : "";
    const fingerprint=createHash("sha256").update(JSON.stringify(parsed.data)).digest("hex");
    const idemLock=idemCacheKey?idemCacheKey+":lock":"";
    const owner=randomUUID();
    if (idemLock && !(await cache.acquireLock(idemLock,owner,60000))) return res.status(409).json({error:"Room creation already in progress; retry with the same key."});
    try {
    if (idemCacheKey) {
      const localHit = localIdempotency.get(idemCacheKey);
      if (localHit && localHit.expiresAt > Date.now()) {
        if(localHit.fingerprint!==fingerprint) return res.status(409).json({error:"Idempotency key already used with different settings."});
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Idempotent-Replay", "true");
        return res.status(201).json(localHit.payload);
      }
      const prior = await cache.getJson<{fingerprint:string;payload:Record<string,unknown>}>(idemCacheKey);
      if (prior) {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Idempotent-Replay", "true");
        if(prior.fingerprint!==fingerprint) return res.status(409).json({error:"Idempotency key already used with different settings."});
        return res.status(201).json(prior.payload);
      }
    }

    let roomId = parsed.data.roomId?.toUpperCase() || generateRoomCode();
    for (let attempt = 0; attempt < 5 && !parsed.data.roomId; attempt += 1) {
      if (!engine.hasRoom(roomId)) break;
      roomId = generateRoomCode();
    }

    try {
      const precheckStarted = performance.now();
      let rateMs = 0;
      let recoveryMs = 0;
      const checkRoomCollision = async () => {
        if (engine.hasRoom(roomId)) return;
        // Skip slow remote DB round-trip for high-entropy auto-generated codes; check local + Redis only.
        if (!parsed.data.roomId) {
          const cached = await cache.getJson("boundary:room:" + roomId);
          if (cached) await restoreRoom(roomId);
          return;
        }
        await restoreRoom(roomId);
      };
      const [rateOk] = await Promise.all([
        cache.consumeRateLimit("create:" + clientIp, 8, 10 * 60 * 1000).then((ok) => {
          rateMs = performance.now() - precheckStarted;
          return ok;
        }),
        checkRoomCollision().then(() => {
          recoveryMs = performance.now() - precheckStarted;
        }),
      ]);
      const precheckMs = performance.now() - precheckStarted;
      if (!rateOk) {
        return res.status(429).json({ error: "Too many rooms created recently. Please wait a few minutes." });
      }
      const mutationStarted = performance.now();
      const isTestRoom = Boolean(parsed.data.isTestRoom) || roomId.trim().toUpperCase() === "TEST";
      const isOpenMatchmaking = Boolean(parsed.data.isOpenMatchmaking ?? parsed.data.openRoom) && !parsed.data.isPrivate && !isTestRoom;
      if (engine.hasRoom(roomId)) return res.status(409).json({ error: "That room ID is already in use." });
      if (engine.getRoomCount() >= MAX_ACTIVE_ROOMS) return res.status(503).json({ error: "Server room capacity reached. Please try again shortly." });
      if (supabase.enabled && !isTestRoom) {
        if (!supabase.reserveRoomCode) throw new Error("Room reservation unavailable.");
        let reserved=false;
        for(let i=0;i<5;i++){if(await supabase.reserveRoomCode(roomId.trim().toUpperCase())){reserved=true;break;} if(parsed.data.roomId)break; roomId=generateRoomCode();}
        if(!reserved) return res.status(409).json({error:"Room code already reserved. Choose another."});
      }
      // Reservation can replace a generated code; bind all credentials to the final ID.
      const passcodeHash = parsed.data.isPrivate && parsed.data.roomPasscode ? await hashRoomPasscodeAsync(roomId, parsed.data.roomPasscode) : undefined;
      const roomAccessToken = parsed.data.isPrivate ? issueRoomAccessToken(roomId) : undefined;
      const out = await runMutate(
        roomId,
        () => {
          const state = engine.createRoom(
            roomId,
            {
              bidTimerSeconds: parsed.data.bidTimerSeconds,
              startingPurseLakh: parsed.data.startingPurseLakh,
              bidIncrementLakh: parsed.data.bidIncrementLakh,
              maxSquadSize: parsed.data.maxSquadSize,
              maxOverseasPlayers: parsed.data.maxOverseasPlayers,
              auctionMode: parsed.data.auctionMode,
              bidIncrementMode: parsed.data.bidIncrementMode,
              autoAdvanceSeconds: parsed.data.autoAdvanceSeconds,
              aiBotsEnabled: parsed.data.aiBotsEnabled,
              ...(parsed.data.aiDifficulty ? { aiDifficulty: parsed.data.aiDifficulty } : {}),
              isPrivate: parsed.data.isPrivate,
              isOpenMatchmaking,
              isTestRoom,
              webhookUrl: parsed.data.webhookUrl || undefined,
              extraTeams: parsed.data.extraTeams,
            },
            { passcodeHash },
          );
          if (parsed.data.creator) {
            const participantId = issueParticipantCredential(state.roomId);
            const joined = engine.joinRoom(state.roomId, { ...parsed.data.creator, participantId, connected: false });
            return { ...joined, participantCredential: participantId, ...(roomAccessToken ? { roomAccessToken } : {}) };
          }
          return { ...state, ...(roomAccessToken ? { roomAccessToken } : {}) };
        },
        { skipPreRead: true },
      );
      if (isOpenMatchmaking) await cache.registerOpenRoom?.(roomId.trim().toUpperCase());
      if (idemCacheKey) {
        if (localIdempotency.size >= 500) localIdempotency.clear();
        localIdempotency.set(idemCacheKey, { expiresAt: Date.now() + 60_000, fingerprint, payload: out as Record<string, unknown> });
        await cache.setJson(idemCacheKey, {fingerprint,payload:out}, 60);
      }
      const mutationMs = performance.now() - mutationStarted;
      res.setHeader(
        "Server-Timing",
        `rate;dur=${rateMs.toFixed(1)}, recovery;dur=${recoveryMs.toFixed(1)}, mutation;dur=${mutationMs.toFixed(1)}, total;dur=${(performance.now() - started).toFixed(1)}, precheck;dur=${precheckMs.toFixed(1)}`,
      );
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(out);
    } catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
    } finally { if(idemLock) await cache.releaseLock(idemLock,owner); }
  }));

  app.put("/api/rooms/:roomId/teams/:teamCode/playing-xi", asyncRoute(async(req,res)=>{
    const parsed=z.object({playerIds:z.array(z.string().min(1).max(120)).max(11)}).safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:"Invalid lineup."});
    const roomId=await ensureRoom(req.params.roomId);
    const pid=await readValidParticipantId(req);
    try{res.json(await runMutate(roomId,()=>engine.setPlayingXI(roomId,String(req.params.teamCode),parsed.data.playerIds,pid)));}catch(error){res.status(409).json({error:getErrorMessage(error)});}
  }));

  app.post("/api/rooms/:roomId/teams", asyncRoute(async (req, res) => {
    const schema = z.object({
      code: z.string().min(2).max(5),
      name: z.string().min(2).max(32),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide a 2–5 char team code and 2–32 char team name." });
    const roomId = await ensureRoom(req.params.roomId);
    const pid = await readValidParticipantId(req);
    try { res.status(201).json(await runMutate(roomId, () => engine.addExpansionTeam(roomId, { ...parsed.data, participantId: pid }))); }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));

  // An unclaimed signed credential confers no room access or mutation rights.
  // Deliver it before enrollment so a lost commit response does not strand a seat.
  app.post("/api/rooms/:roomId/sessions/prepare", asyncRoute(async (req, res) => {
    const roomId = String(req.params.roomId || "");
    const pid = await readValidParticipantId(req);
    if (!hasRoomAccess(roomId, req, pid)) return res.status(403).json({ error: "Room access required.", requiresPasscode: true });
    if (engine.getState(roomId).status === "complete") return res.status(409).json({ error: "Auction has completed." });
    res.setHeader("Cache-Control", "no-store");
    res.json({ participantCredential: issueParticipantCredential(roomId) });
  }));

  const preparedSchema = z.string().max(120).optional();
  const preparedCredential = (roomId: string, raw: string | undefined) => {
    if (!raw) return issueParticipantCredential(roomId);
    const candidate = verifyParticipantCredential(roomId, raw);
    if (!candidate.startsWith("p2.")) throw new Error("Invalid or expired prepared credential.");
    return candidate;
  };
  const authorizePrepared = (roomId: string, candidate: string) => async () => {
    if (!verifyParticipantCredential(roomId, candidate) || (coordinator && await coordinator.isTokenRevoked(candidate))) {
      throw new Error("Prepared credential is expired or revoked.");
    }
  };

  app.post("/api/rooms/:roomId/join", asyncRoute(async (req, res) => {
    const schema = z.object({
      participantId: z.string().max(80).optional(),
      managerName: z.string().min(2).max(24),
      teamCode: z.string().min(2).max(5).toUpperCase(),
      preparedCredential: preparedSchema,
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide managerName (2–24 chars) and a valid team." });
    const roomId = String(req.params.roomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    try {
      const existingPid = await readValidParticipantId(req);
      let participantId = preparedCredential(roomId, parsed.data.preparedCredential);
      const outcome = await runMutate(
        roomId,
        () => {
          if (!hasRoomAccess(roomId, req, existingPid)) throw new Error("Room access required.");
          if (engine.hasParticipant(roomId, participantId) && participantId !== existingPid) throw new Error("Prepared credential already owns a seat; reopen the room to recover it.");
          if (engine.hasParticipant(roomId, existingPid)) {
            if (shouldRotateCredential(existingPid)) {
              const rotated = engine.rotateParticipantCredential(roomId, existingPid, participantId);
              const joined = engine.joinRoom(roomId, { ...parsed.data, participantId, connected: false });
              return { state: joined, revokedRawParticipantId: rotated.revokedRawParticipantId, revokedSeatId: rotated.revokedSeatId };
            }
            participantId = existingPid;
          }
          return { state: engine.joinRoom(roomId, { ...parsed.data, participantId, connected: false }) };
        },
        { revokeReason: "Session rotated", authorize: authorizePrepared(roomId, participantId) },
      );
      res.setHeader("Cache-Control", "no-store");
      res.json({ ...outcome.state, participantCredential: participantId });
    }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));

  app.post("/api/rooms/:roomId/sessions/rotate", asyncRoute(async (req, res) => {
    const roomId = String(req.params.roomId || "");
    const pid = await readValidParticipantId(req);
    const parsed = z.object({ preparedCredential: preparedSchema }).safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid prepared credential." });
    try {
      const nextCredential = preparedCredential(roomId, parsed.data.preparedCredential);
      const { state } = await runMutate(
        roomId,
        () => engine.rotateParticipantCredential(roomId, pid, nextCredential),
        { revokeReason: "Session rotated", authorize: authorizePrepared(roomId, nextCredential) },
      );
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, participantCredential: nextCredential, state });
    } catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));

  app.post("/api/rooms/:roomId/sessions/logout", asyncRoute(async (req, res) => {
    const roomId = String(req.params.roomId || "");
    const pid = await readValidParticipantId(req);
    try {
      const { state } = await runMutate(roomId, () =>
        engine.revokeParticipant(roomId, { actorParticipantId: pid, selfSignOut: true }),
        { revokeReason: "Signed out" },
      );
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, state });
    } catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));

  app.post("/api/rooms/:roomId/participants/:seatId/revoke", asyncRoute(async (req, res) => {
    const roomId = String(req.params.roomId || "");
    const seatId = String(req.params.seatId || "");
    const pid = await readValidParticipantId(req);
    const parsed = z.object({ onlyAway: z.boolean().optional() }).safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid release request." });
    try {
      const { state } = await runMutate(roomId, () =>
        engine.revokeParticipant(roomId, { targetSeatId: seatId, actorParticipantId: pid, selfSignOut: false, onlyAway: parsed.data.onlyAway }),
        { revokeReason: "Revoked by room host", authorize: parsed.data.onlyAway && coordinator ? async () => {
          const target = engine.getParticipantIdForSeat(roomId, seatId);
          if (target && await coordinator.countActivePresence(roomId, target) > 0) throw new Error("Manager has an active connection; release cancelled.");
        } : undefined },
      );
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, state });
    } catch (error) {
      const msg = getErrorMessage(error);
      res.status(msg.includes("host") ? 403 : 409).json({ error: msg });
    }
  }));

  app.post("/api/rooms/:roomId/participants/:seatId/vote-kick", asyncRoute(async (req, res) => {
    const roomId = String(req.params.roomId || "");
    const seatId = String(req.params.seatId || "");
    const pid = await readValidParticipantId(req);
    try {
      const outcome = await runMutate(roomId, () =>
        engine.voteKickParticipant(roomId, { targetSeatId: seatId, actorParticipantId: pid }),
        { revokeReason: "Removed by majority vote" },
      );
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, kicked: outcome.kicked, voteCount: outcome.voteCount, requiredVotes: outcome.requiredVotes, state: outcome.state });
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/rooms/:roomId/chat", asyncRoute(async (req, res) => {
    const schema = z.object({
      participantId: z.string().max(80).optional(),
      message: z.string().min(1).max(280),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Message must be 1–280 characters." });
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(String(req.params.roomId), () => engine.postChat(String(req.params.roomId), pid, parsed.data.message))); }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));

  app.post("/api/rooms/:roomId/start", asyncRoute(async (req, res) => {
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(String(req.params.roomId), () => engine.start(String(req.params.roomId), pid))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  }));
  app.post("/api/rooms/:roomId/pause", asyncRoute(async (req, res) => {
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(String(req.params.roomId), () => engine.pause(String(req.params.roomId), pid))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  }));
  app.post("/api/rooms/:roomId/resume", asyncRoute(async (req, res) => {
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(String(req.params.roomId), () => engine.resume(String(req.params.roomId), pid))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  }));
  app.post("/api/rooms/:roomId/end", asyncRoute(async (req, res) => {
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(String(req.params.roomId), () => engine.endAuction(String(req.params.roomId), pid))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  }));
  app.post("/api/rooms/:roomId/bid", asyncRoute(async (req, res) => {
    const schema = z.object({ teamCode: z.string().min(2).max(5).toUpperCase(), playerId: z.string().min(1).max(120), amountLakh: z.number().int().positive() });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "teamCode is required." });
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(String(req.params.roomId), () => engine.bid(String(req.params.roomId), parsed.data.teamCode, pid, { playerId: parsed.data.playerId, amountLakh: parsed.data.amountLakh }), {bid:true})); }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));
  app.post("/api/rooms/:roomId/next", asyncRoute(async (req, res) => {
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(String(req.params.roomId), () => engine.next(String(req.params.roomId), pid))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  }));
  app.post("/api/rooms/:roomId/skip", asyncRoute(async (req, res) => {
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(String(req.params.roomId), () => engine.skip(String(req.params.roomId), pid))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  }));

  app.patch("/api/rooms/:roomId/settings", asyncRoute(async (req, res) => {
    const schema = z.object({
      bidTimerSeconds: z.number().int().min(5).max(60),
      participantId: z.string().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Bid timer must be between 5 and 60 seconds." });
    const roomId = String(req.params.roomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    const pid = await readValidParticipantId(req);
    try { res.json(await runMutate(roomId, () => engine.updateSettings(roomId, { ...parsed.data, participantId: pid }))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  }));

  app.post("/api/admin/import-xlsx", requireAdmin(env), uploadCapacity, workbookUpload.single("file"), asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    if (!req.file) return res.status(400).json({ error: "Upload an .xlsx file using form field 'file'." });
    if (!req.file.originalname.toLowerCase().endsWith(".xlsx")) return res.status(415).json({ error: "Only .xlsx files are supported." });

    try {
      const { purchases, teamSummaryPlayers, warnings } = previewAuctionWorkbook(req.file.buffer);
      res.json({
        file: req.file.originalname,
        parsed: { purchases, teamSummaryPlayers },
        validForActivation: warnings.length === 0,
        warnings,
        message: warnings.length ? "Import preview completed with a reconciliation warning." : "Workbook structure and purchase totals validated.",
      });
    } catch (error) {
      res.status(422).json({ error: error instanceof RangeError ? "Invalid or oversized XLSX archive." : getErrorMessage(error) });
    }
  }));
}
