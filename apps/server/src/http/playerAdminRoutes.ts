import type { Express } from "express";
import { z } from "zod";
import type { AuctionEngine } from "../auction/engine.js";
import type { DataRepository } from "../data/repository.js";
import type { ServerEnv } from "../infra/env.js";
import type { SupabaseStore } from "../infra/supabaseStore.js";
import type { CacheClient } from "../infra/redisCache.js";
import { ensurePlayerRecord, loadImageManifest, saveImageManifest } from "../media/imageManifest.js";
import { asyncRoute, getErrorMessage, isAuthorizedAdmin } from "./utils.js";

const playerUpsertSchema = z.object({
  name: z.string().trim().min(2).max(60),
  role: z.enum(["Batsman", "Bowler", "All-Rounder", "Wicket-Keeper"]).or(z.string().trim().min(2).max(30)),
  country: z.string().trim().min(2).max(20).default("IND"),
  basePrice: z.number().int().min(10).max(5000).default(50),
  set: z.string().trim().min(2).max(60).default("Custom / Added Pool"),
  isCapped: z.boolean().default(true),
  isOverseas: z.boolean().optional(),
  battingStyle: z.string().trim().max(40).nullable().optional(),
  bowlingStyle: z.string().trim().max(60).nullable().optional(),
  bowlingCategory: z.string().trim().max(60).nullable().optional(),
  specialization: z.string().trim().max(80).optional(),
  lastLoScore: z.number().int().min(1).max(100).optional(),
});

/** Registers admin routes to add new players or edit existing player data from Player Gallery. */
export function registerPlayerAdminRoutes(
  app: Express,
  deps: {
    env: ServerEnv;
    repository: DataRepository;
    engine: AuctionEngine;
    cache: CacheClient;
    supabase: SupabaseStore;
    manifestPath: string;
    manifestWriteChainRef: { current: Promise<void> };
  },
): void {
  const { env, repository, engine, cache, manifestPath, manifestWriteChainRef, supabase } = deps;

  const normalizeInput = (data: z.infer<typeof playerUpsertSchema>) => {
    const cleanCountry = data.country.trim().toUpperCase();
    const isOverseas = data.isOverseas ?? (cleanCountry !== "IND" && cleanCountry !== "INDIA");
    return {
      ...data,
      country: cleanCountry,
      isOverseas,
    };
  };

  const syncManifestRecord = async (playerId: string, playerName: string) => {
    const task = manifestWriteChainRef.current.then(async () => {
      const manifest = await loadImageManifest(manifestPath);
      const record = ensurePlayerRecord(manifest, playerId, playerName);
      record.playerName = playerName;
      await saveImageManifest(manifestPath, manifest);
      return { record, totals: manifest.totals };
    });
    manifestWriteChainRef.current = task.then(() => undefined, () => undefined);
    return task;
  };

  app.post("/api/admin/players", asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    const parsed = playerUpsertSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid player payload." });
    }

    try {
      const { player, isNew } = await repository.upsertPlayer(normalizeInput(parsed.data), { persist: !supabase.enabled, beforeCommit: player => supabase.savePlayer(player) });
      const { record, totals } = await syncManifestRecord(player.id, player.name);
      engine.syncUpsertedPlayer(player, isNew);
      await cache.del("boundary:api:dashboard");
      await cache.setJson("boundary:images:gallery:ver", Date.now(), 86400);
      res.status(201).json({ player, record, totals });
    } catch (error) {
      res.status(400).json({ error: getErrorMessage(error) });
    }
  }));

  app.patch("/api/admin/players/:playerId", asyncRoute(async (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    const playerId = String(req.params.playerId || "");
    if (!/^[a-z0-9-]{1,100}$/i.test(playerId)) return res.status(400).json({ error: "Invalid player ID." });
    const parsed = playerUpsertSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid player payload." });
    }

    try {
      const { player, isNew } = await repository.upsertPlayer(normalizeInput(parsed.data), { playerId, persist: !supabase.enabled, beforeCommit: player => supabase.savePlayer(player) });
      const { record, totals } = await syncManifestRecord(player.id, player.name);
      engine.syncUpsertedPlayer(player, isNew);
      await cache.del("boundary:api:dashboard");
      await cache.setJson("boundary:images:gallery:ver", Date.now(), 86400);
      res.json({ player, record, totals });
    } catch (error) {
      res.status(404).json({ error: getErrorMessage(error) });
    }
  }));
}
