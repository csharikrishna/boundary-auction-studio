import type { Express } from "express";
import multer from "multer";
import ExcelJS from "exceljs";
import { z } from "zod";
import type { AuctionEngine } from "../auction/engine.js";
import { isAllowedWebhookDestination } from "../auction/rules.js";
import type { DataRepository } from "../data/repository.js";
import type { ServerEnv } from "../infra/env.js";
import { issueParticipantCredential, verifyParticipantCredential } from "../infra/participantSession.js";
import type { CacheClient } from "../infra/redisCache.js";
import type { SupabaseStore } from "../infra/supabaseStore.js";
import type { CompactPlayerImage } from "../media/imageManifest.js";
import { registerTradeRoutes } from "./tradeRoutes.js";
import { asyncRoute, generateRoomCode, getErrorMessage, isAuthorizedAdmin, readCell, requireAdmin, uploadCapacity } from "./utils.js";

const workbookUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1, fields: 0, parts: 2 } });

const roomCreateSchema = z.object({
  roomId: z.string().min(4).max(16).regex(/^[a-zA-Z0-9-]+$/).optional(),
  bidTimerSeconds: z.number().int().min(5).max(60).default(10),
  startingPurseLakh: z.number().int().min(1000).max(50000).default(12000),
  bidIncrementLakh: z.number().int().min(5).max(500).default(20),
  maxSquadSize: z.number().int().min(11).max(30).default(25),
  maxOverseasPlayers: z.number().int().min(1).max(10).default(8),
  auctionMode: z.enum(["mega", "mini", "quick"]).default("mega"),
  bidIncrementMode: z.enum(["fixed", "ipl"]).default("ipl"),
  autoAdvanceSeconds: z.number().int().min(0).max(15).default(3),
  aiBotsEnabled: z.boolean().default(false),
  webhookUrl: z
    .string()
    .url()
    .max(300)
    .refine((val) => isAllowedWebhookDestination(val), "Use a supported Discord or Slack HTTPS webhook URL.")
    .optional()
    .or(z.literal("")),
  extraTeams: z
    .array(
      z.object({
        code: z.string().min(2).max(5),
        name: z.string().min(2).max(32),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      }),
    )
    .max(5)
    .optional(),
});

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
  },
): void {
  const { env, repository, engine, cache, supabase, resolvePrimary, restoreRoom } = deps;

  app.get("/health", asyncRoute(async (_req, res) => {
    const cacheAlive = cache.mode === "redis" ? await cache.ping() : true;
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      service: "boundary-auction-api",
      status: "ready",
      storage: {
        cacheMode: cache.mode,
        cacheConnected: cacheAlive,
        supabaseEnabled: supabase.enabled,
        supabase: supabase.health(),
      },
      timestamp: new Date().toISOString(),
    });
  }));

  app.get("/api/dashboard", asyncRoute(async (_req, res) => {
    const cacheKey = "boundary:api:dashboard";
    const cached = await cache.getJson<Record<string, unknown>>(cacheKey);
    if (cached) {
      res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=60");
      return res.json(cached);
    }
    const data = repository.get();
    const totalSpendLakh = data.purchases.reduce((sum, purchase) => sum + purchase.priceLakh, 0);
    const totalBids = data.purchases.reduce((sum, purchase) => sum + purchase.bidCount, 0);
    const top = [...data.purchases].sort((a, b) => b.priceLakh - a.priceLakh)[0];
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

  const roomCreateWindows = new Map<string, number[]>();
  const roomWriteWindows = new Map<string, number[]>();
  const poolReadWindows = new Map<string, number[]>();

  const allowIpWindow = (store: Map<string, number[]>, ip: string, max: number, windowMs: number) => {
    const now = Date.now();
    if (store.size > 500) {
      for (const [k, stamps] of store.entries()) {
        if (!stamps.length || now - stamps[stamps.length - 1] >= windowMs) store.delete(k);
      }
    }
    if (!store.has(ip) && store.size >= 1000) return false;
    const recent = (store.get(ip) || []).filter((ts) => now - ts < windowMs);
    if (recent.length >= max) return false;
    recent.push(now);
    store.set(ip, recent);
    return true;
  };

  app.get("/api/rooms/:roomId", asyncRoute(async (req, res) => {
    const roomId = String(req.params.roomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    res.setHeader("Cache-Control", "no-store");
    try { res.json(engine.getState(roomId, readParticipantId(req))); }
    catch (error) { res.status(404).json({ error: getErrorMessage(error) }); }
  }));

  app.get("/api/rooms/:roomId/pool", asyncRoute(async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    if (!allowIpWindow(poolReadWindows, clientIp, 35, 60_000)) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(429).json({ error: "Pool search rate limit reached. Wait a moment before paging further." });
    }
    const roomId = String(req.params.roomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    res.setHeader("Cache-Control", "no-store");
    try {
      res.json(
        engine.getPool(roomId, {
          status: String(req.query.status || "pending"),
          category: String(req.query.category || "all"),
          q: String(req.query.q || "").slice(0, 100),
          limit: Math.min(24, Math.max(1, Number(req.query.limit || 24))),
          offset: Math.max(0, Number(req.query.offset || 0)),
        }),
      );
    } catch (error) {
      res.status(404).json({ error: getErrorMessage(error) });
    }
  }));

  app.use("/api/rooms/:roomId", async (req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      next();
      return;
    }
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    if (!allowIpWindow(roomWriteWindows, clientIp, 60, 10_000)) {
      res.status(429).json({ error: "Too many room actions from this IP. Slow down briefly." });
      return;
    }
    try {
      const roomId = String(req.params.roomId || "");
      if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
      if (!engine.hasRoom(roomId)) { res.status(404).json({ error: "Room not found." }); return; }
      if (req.path !== "/join" && !readParticipantId(req)) { res.status(401).json({ error: "Join the room before performing this action." }); return; }
      next();
    } catch (error) { next(error); }
  });

  registerTradeRoutes(app, { engine, restoreRoom });

  app.post("/api/rooms", asyncRoute(async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || "unknown");
    if (!allowIpWindow(roomCreateWindows, clientIp, 8, 10 * 60 * 1000)) {
      return res.status(429).json({ error: "Too many rooms created recently. Please wait a few minutes." });
    }
    const parsed = roomCreateSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid room settings.", details: parsed.error.flatten() });
    let roomId = parsed.data.roomId || generateRoomCode();
    for (let attempt = 0; attempt < 5 && !parsed.data.roomId; attempt += 1) {
      if (!engine.hasRoom(roomId)) break;
      roomId = generateRoomCode();
    }
    try {
      if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
      const state = engine.createRoom(roomId, {
        bidTimerSeconds: parsed.data.bidTimerSeconds,
        startingPurseLakh: parsed.data.startingPurseLakh,
        bidIncrementLakh: parsed.data.bidIncrementLakh,
        maxSquadSize: parsed.data.maxSquadSize,
        maxOverseasPlayers: parsed.data.maxOverseasPlayers,
        auctionMode: parsed.data.auctionMode,
        bidIncrementMode: parsed.data.bidIncrementMode,
        autoAdvanceSeconds: parsed.data.autoAdvanceSeconds,
        aiBotsEnabled: parsed.data.aiBotsEnabled,
        webhookUrl: parsed.data.webhookUrl || undefined,
        extraTeams: parsed.data.extraTeams,
      });
      res.status(201).json(state);
    } catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));



  app.post("/api/rooms/:roomId/teams", (req, res) => {
    const schema = z.object({
      code: z.string().min(2).max(5),
      name: z.string().min(2).max(32),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide a 2–5 char team code and 2–32 char team name." });
    try { res.status(201).json(engine.addExpansionTeam(req.params.roomId, { ...parsed.data, participantId: readParticipantId(req) })); }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  });

  app.post("/api/rooms/:roomId/join", asyncRoute(async (req, res) => {
    const schema = z.object({
      participantId: z.string().max(80).optional(),
      managerName: z.string().min(2).max(24),
      teamCode: z.string().min(2).max(5).toUpperCase(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide managerName (2–24 chars) and a valid team." });
    const roomId = String(req.params.roomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    try {
      const participantId = readParticipantId(req) || issueParticipantCredential(roomId);
      const state = engine.joinRoom(roomId, { ...parsed.data, participantId });
      res.setHeader("Cache-Control", "no-store");
      res.json({ ...state, participantCredential: participantId });
    }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));

  app.post("/api/rooms/:roomId/chat", (req, res) => {
    const schema = z.object({
      participantId: z.string().min(2).max(80),
      message: z.string().min(1).max(280),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Message must be 1–280 characters." });
    try { res.json(engine.postChat(req.params.roomId, readParticipantId(req), parsed.data.message)); }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  });

  app.post("/api/rooms/:roomId/start", (req, res) => {
    try { res.json(engine.start(req.params.roomId, readParticipantId(req))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  });
  app.post("/api/rooms/:roomId/pause", (req, res) => {
    try { res.json(engine.pause(req.params.roomId, readParticipantId(req))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  });
  app.post("/api/rooms/:roomId/resume", (req, res) => {
    try { res.json(engine.resume(req.params.roomId, readParticipantId(req))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  });
  app.post("/api/rooms/:roomId/end", (req, res) => {
    try { res.json(engine.endAuction(req.params.roomId, readParticipantId(req))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  });
  app.post("/api/rooms/:roomId/bid", (req, res) => {
    const schema = z.object({ teamCode: z.string().min(2).max(5).toUpperCase(), playerId: z.string().min(1).max(120), amountLakh: z.number().int().positive() });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "teamCode is required." });
    try { res.json(engine.bid(req.params.roomId, parsed.data.teamCode, readParticipantId(req), {playerId:parsed.data.playerId,amountLakh:parsed.data.amountLakh})); }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  });
  app.post("/api/rooms/:roomId/next", (req, res) => {
    try { res.json(engine.next(req.params.roomId, readParticipantId(req))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  });
  app.post("/api/rooms/:roomId/skip", (req, res) => {
    try { res.json(engine.skip(req.params.roomId, readParticipantId(req))); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  });

  app.patch("/api/rooms/:roomId/settings", asyncRoute(async (req, res) => {
    const schema = z.object({
      bidTimerSeconds: z.number().int().min(5).max(60),
      participantId: z.string().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Bid timer must be between 5 and 60 seconds." });
    const roomId = String(req.params.roomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    try { res.json(engine.updateSettings(roomId, { ...parsed.data, participantId: readParticipantId(req) })); }
    catch (error) { res.status(403).json({ error: getErrorMessage(error) }); }
  }));

  app.post("/api/admin/import-xlsx", requireAdmin(env), uploadCapacity, workbookUpload.single("file"), asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    if (!req.file) return res.status(400).json({ error: "Upload an .xlsx file using form field 'file'." });
    if (!req.file.originalname.toLowerCase().endsWith(".xlsx")) return res.status(415).json({ error: "Only .xlsx files are supported." });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(req.file.buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
    const purchasesSheet = workbook.getWorksheet("All Purchases");
    const summarySheet = workbook.getWorksheet("Team Summary");
    if (!purchasesSheet || !summarySheet) return res.status(422).json({ error: "Workbook must contain 'All Purchases' and 'Team Summary' sheets." });

    const headers = purchasesSheet.getRow(4).values as ExcelJS.CellValue[];
    const headerMap = new Map<string, number>();
    headers.forEach((value, index) => { if (index > 0 && value) headerMap.set(readCell(value), index); });
    const playerNameColumn = headerMap.get("Player Name");
    const teamColumn = headerMap.get("Team Code");
    const playerIdColumn = headerMap.get("Player ID");
    if (!playerNameColumn || !teamColumn || !playerIdColumn) return res.status(422).json({ error: "The All Purchases header row is missing required columns." });

    const purchaseRows: Array<{ playerName: string; teamCode: string; playerId: string }> = [];
    for (let rowNumber = 5; rowNumber <= purchasesSheet.rowCount; rowNumber += 1) {
      const row = purchasesSheet.getRow(rowNumber);
      const playerName = readCell(row.getCell(playerNameColumn).value);
      if (!playerName) continue;
      purchaseRows.push({ playerName, teamCode: readCell(row.getCell(teamColumn).value), playerId: readCell(row.getCell(playerIdColumn).value) });
    }
    const summaryHeaders = summarySheet.getRow(3).values as ExcelJS.CellValue[];
    const summaryMap = new Map<string, number>();
    summaryHeaders.forEach((value, index) => { if (index > 0 && value) summaryMap.set(readCell(value), index); });
    const countColumn = summaryMap.get("Players Bought");
    let summaryPlayerTotal = 0;
    if (countColumn) {
      for (let rowNumber = 4; rowNumber <= 13; rowNumber += 1) summaryPlayerTotal += Number(summarySheet.getRow(rowNumber).getCell(countColumn).value || 0);
    }
    const warnings: string[] = [];
    if (summaryPlayerTotal && summaryPlayerTotal !== purchaseRows.length) {
      warnings.push(`All Purchases contains ${purchaseRows.length} detail rows, while Team Summary reports ${summaryPlayerTotal} players. The workbook was parsed but not activated.`);
    }
    res.json({
      file: req.file.originalname,
      parsed: { purchases: purchaseRows.length, teamSummaryPlayers: summaryPlayerTotal },
      validForActivation: warnings.length === 0,
      warnings,
      message: warnings.length ? "Import preview completed with a reconciliation warning." : "Workbook structure and purchase totals validated.",
    });
  }));
}
