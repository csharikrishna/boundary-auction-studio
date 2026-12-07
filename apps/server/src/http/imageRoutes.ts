import type { Express } from "express";
import multer from "multer";
import { z } from "zod";
import type { AuctionEngine } from "../auction/engine.js";
import type { DataRepository } from "../data/repository.js";
import type { ServerEnv } from "../infra/env.js";
import type { CacheClient } from "../infra/redisCache.js";
import type { SupabaseStore } from "../infra/supabaseStore.js";
import {
  applyCustomImageUpload,
  collectCustomImageAssets,
  applyCustomImageUrl,
  applyImageReviewAction,
  getCompactImageMap,
  loadImageManifest,
  removeUnusedLocalAsset,
  saveImageManifest,
  type CompactPlayerImage,
} from "../media/imageManifest.js";
import { registerPlayerAdminRoutes } from "./playerAdminRoutes.js";
import { asyncRoute, getErrorMessage, isAuthorizedAdmin, requireAdmin, uploadCapacity } from "./utils.js";

const imageReviewActionSchema = z.object({
  action: z.enum(["set-primary", "approve", "reject"]),
  rank: z.number().int().min(1).max(5),
});

const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0, parts: 2 } });

export function registerImageRoutes(
  app: Express,
  deps: {
    env: ServerEnv;
    repository: DataRepository;
    engine: AuctionEngine;
    cache: CacheClient;
    supabase: SupabaseStore;
    manifestPath: string;
    webPublicRoot: string;
    setCompactMap: (nextMap: Map<string, CompactPlayerImage>) => void;
  },
): void {
  const { env, repository, engine, cache, supabase, manifestPath, webPublicRoot, setCompactMap } = deps;
  const manifestWriteChainRef = { current: Promise.resolve() };

  app.get("/api/player-images/status", asyncRoute(async (_req, res) => {
    try {
      const manifest = await loadImageManifest(manifestPath);
      res.setHeader("Cache-Control", "public, max-age=120, stale-while-revalidate=600");
      res.json({ totals: manifest.totals || {}, generatedAt: manifest.generatedAt || null });
    } catch {
      res.json({
        totals: {
          players: repository.get().players.length,
          completed: 0,
          withImages: 0,
          downloaded: 0,
          pending: repository.get().players.length,
          failed: 0,
        },
        generatedAt: null,
      });
    }
  }));

  app.get("/api/player-images/compact", asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    res.setHeader("Cache-Control", "no-store");
    const cached = await cache.getJson<Record<string, CompactPlayerImage>>("boundary:images:compact");
    if (cached) {
      res.json(cached);
      return;
    }
    const map = await getCompactImageMap(manifestPath);
    setCompactMap(map);
    const serialized = Object.fromEntries(map.entries());
    await cache.setJson("boundary:images:compact", serialized, 600);
    res.json(serialized);
  }));

  app.get("/api/players/:id/images", asyncRoute(async (req, res) => {
    const player = repository.get().players.find((item) => item.id === req.params.id);
    if (!player) return res.status(404).json({ error: "Player not found." });
    try {
      const manifest = await loadImageManifest(manifestPath);
      const record = manifest.players?.[player.id];
      res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
      res.json(record || { playerId: player.id, playerName: player.name, status: "pending", images: [] });
    } catch {
      res.json({ playerId: player.id, playerName: player.name, status: "pending", images: [] });
    }
  }));

  app.get("/api/admin/player-images", asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    const query = String(req.query.q || "").trim().toLowerCase();
    const filter = String(req.query.filter || "with-images").trim().toLowerCase();
    const roleFilter = String(req.query.role || "all").trim().toLowerCase();
    const limit = Math.min(60, Math.max(1, Number(req.query.limit || 18)));
    const offset = Math.max(0, Number(req.query.offset || 0));

    const galleryVer = (await cache.getJson<number>("boundary:images:gallery:ver")) ?? 1;
    const cacheKey = `boundary:images:gallery:v${galleryVer}:${query}:${filter}:${roleFilter}:${limit}:${offset}`;
    const cached = await cache.getJson<Record<string, unknown>>(cacheKey);
    res.setHeader("Cache-Control", "no-store");
    if (cached) {
      res.json(cached);
      return;
    }

    const manifest = await loadImageManifest(manifestPath);
    const players = repository.get().players;

    const enriched = players.map((player) => {
      const record = manifest.players?.[player.id] || {
        playerId: player.id,
        playerName: player.name,
        status: "pending",
        images: [],
        updatedAt: null,
      };
      const images = record.images || [];
      return {
        ...record,
        role: player.role,
        country: player.country,
        set: player.set,
        basePrice: player.basePrice,
        isCapped: player.isCapped,
        isOverseas: player.isOverseas,
        battingStyle: player.battingStyle ?? null,
        bowlingStyle: player.bowlingStyle ?? null,
        bowlingCategory: player.bowlingCategory ?? null,
        specialization: player.specialization || player.role,
        lastLoScore: player.lastLoScore,
        hasUnverified: images.some((image) => !image.verifiedLicense),
        hasVerified: images.some((image) => image.verifiedLicense),
      };
    });

    const summaryCounts = {
      withImages: enriched.filter((item) => item.images.length > 0).length,
      needsReview: enriched.filter((item) => item.hasUnverified).length,
      approved: enriched.filter((item) => item.images.length > 0 && !item.hasUnverified).length,
      empty: enriched.filter((item) => item.images.length === 0).length,
      all: enriched.length,
    };

    const filtered = enriched.filter((item) => {
      if (query) {
        const matchesQuery =
          item.playerName.toLowerCase().includes(query) ||
          item.playerId.toLowerCase().includes(query) ||
          item.country.toLowerCase().includes(query) ||
          item.role.toLowerCase().includes(query) ||
          item.set.toLowerCase().includes(query) ||
          (item.specialization || "").toLowerCase().includes(query);
        if (!matchesQuery) return false;
      }
      if (roleFilter !== "all" && item.role.toLowerCase() !== roleFilter) return false;
      if (filter === "needs-review") return item.hasUnverified;
      if (filter === "with-images") return item.images.length > 0;
      if (filter === "approved") return item.images.length > 0 && !item.hasUnverified;
      if (filter === "empty") return item.images.length === 0;
      return true;
    });

    const payload = {
      total: filtered.length,
      totals: manifest.totals,
      counts: summaryCounts,
      items: filtered.slice(offset, offset + limit),
    };
    void cache.setJson(cacheKey, payload, 120);
    res.json(payload);
  }));

  app.patch("/api/admin/player-images/:playerId", asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    const playerId = String(req.params.playerId || "");
    if (!/^[a-z0-9-]{1,100}$/i.test(playerId)) return res.status(400).json({ error: "Invalid player ID." });
    const parsed = imageReviewActionSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid image review action." });

    let resultRecord: unknown = null;
    let updatedTotals: unknown = null;
    const task = manifestWriteChainRef.current.then(async () => {
      const manifest = structuredClone(await loadImageManifest(manifestPath));
      const { record, removedLocalUrl } = applyImageReviewAction(manifest, playerId, parsed.data.action, parsed.data.rank);
      if (supabase.enabled) await supabase.saveImageOverride(record.playerId, record.playerName, record, await collectCustomImageAssets(webPublicRoot, record));
      await saveImageManifest(manifestPath, manifest);
      await removeUnusedLocalAsset(webPublicRoot, manifest, playerId, removedLocalUrl);
      const nextMap = await getCompactImageMap(manifestPath);
      setCompactMap(nextMap);
      await cache.del("boundary:images:compact");
      await cache.setJson("boundary:images:gallery:ver", Date.now(), 86400);
      engine.refreshPlayerImage(playerId);
      resultRecord = record;
      updatedTotals = manifest.totals;
    });
    manifestWriteChainRef.current = task.catch(() => {});

    try {
      await task;
      res.json({ record: resultRecord, totals: updatedTotals });
    } catch (error) {
      res.status(404).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/admin/player-images/:playerId/upload", requireAdmin(env), uploadCapacity, imageUpload.single("file"), asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    const playerId = String(req.params.playerId || "");
    const player = repository.get().players.find((item) => item.id === playerId);
    if (!player) return res.status(404).json({ error: "Player not found." });
    if (!req.file) return res.status(400).json({ error: "Upload an image using form field 'file'." });

    let resultRecord: unknown = null;
    let updatedTotals: unknown = null;
    const task = manifestWriteChainRef.current.then(async () => {
      const manifest = structuredClone(await loadImageManifest(manifestPath));
      const { record, droppedLocalUrls } = await applyCustomImageUpload(
        manifest,
        webPublicRoot,
        player.id,
        player.name,
        req.file!.buffer,
        req.file!.originalname,
      );
      if (supabase.enabled) await supabase.saveImageOverride(record.playerId, record.playerName, record, await collectCustomImageAssets(webPublicRoot, record));
      await saveImageManifest(manifestPath, manifest);
      for (const oldUrl of droppedLocalUrls) {
        await removeUnusedLocalAsset(webPublicRoot, manifest, player.id, oldUrl);
      }
      const nextMap = await getCompactImageMap(manifestPath);
      setCompactMap(nextMap);
      await cache.del("boundary:images:compact");
      await cache.setJson("boundary:images:gallery:ver", Date.now(), 86400);
      engine.refreshPlayerImage(player.id);
      resultRecord = record;
      updatedTotals = manifest.totals;
    });
    manifestWriteChainRef.current = task.catch(() => {});

    try {
      await task;
      res.status(201).json({ record: resultRecord, totals: updatedTotals });
    } catch (error) {
      res.status(400).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/admin/player-images/:playerId/url", asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    const playerId = String(req.params.playerId || "");
    const player = repository.get().players.find((item) => item.id === playerId);
    if (!player) return res.status(404).json({ error: "Player not found." });
    const schema = z.object({ url: z.string().url().max(600), title: z.string().max(80).optional() });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide a valid https:// image URL." });

    let resultRecord: unknown = null;
    let updatedTotals: unknown = null;
    const task = manifestWriteChainRef.current.then(async () => {
      const manifest = structuredClone(await loadImageManifest(manifestPath));
      const { record, droppedLocalUrls } = applyCustomImageUrl(
        manifest,
        player.id,
        player.name,
        parsed.data.url,
        parsed.data.title,
      );
      if (supabase.enabled) await supabase.saveImageOverride(record.playerId, record.playerName, record, await collectCustomImageAssets(webPublicRoot, record));
      await saveImageManifest(manifestPath, manifest);
      for (const oldUrl of droppedLocalUrls) {
        await removeUnusedLocalAsset(webPublicRoot, manifest, player.id, oldUrl);
      }
      const nextMap = await getCompactImageMap(manifestPath);
      setCompactMap(nextMap);
      await cache.del("boundary:images:compact");
      await cache.setJson("boundary:images:gallery:ver", Date.now(), 86400);
      engine.refreshPlayerImage(player.id);
      resultRecord = record;
      updatedTotals = manifest.totals;
    });
    manifestWriteChainRef.current = task.catch(() => {});

    try {
      await task;
      res.status(201).json({ record: resultRecord, totals: updatedTotals });
    } catch (error) {
      res.status(400).json({ error: getErrorMessage(error) });
    }
  }));

  registerPlayerAdminRoutes(app, {
    env,
    repository,
    engine,
    cache,
    manifestPath,
    manifestWriteChainRef,
    supabase,
  });
}
