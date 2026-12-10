import type { Express } from "express";
import type { ServerEnv } from "../infra/env.js";
import type { CacheClient } from "../infra/redisCache.js";
import type { SupabaseStore } from "../infra/supabaseStore.js";
import type { ResourceSnapshot } from "../infra/resourceMonitor.js";
import { asyncRoute, isAuthorizedAdmin } from "./utils.js";
import { getDefaultEvidenceDiagnostics } from "../auction/ai/playerEvidence.js";

type HealthDependencies = {
  env: ServerEnv;
  cache: CacheClient;
  supabase: SupabaseStore;
  persistenceStatus?: () => { pending: number; failed: number; pendingEvents?: number; failedEvents?: number };
  resourceStatus?: () => ResourceSnapshot;
};

/** Register liveness, readiness and admin-only resource telemetry. */
export function registerHealthRoutes(app: Express, deps: HealthDependencies): void {
  const { env, cache, supabase } = deps;
  app.get("/health/live", (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.status(204).end(); });

  app.get("/health", asyncRoute(async (_req, res) => {
    const cacheAlive = cache.mode === "redis" ? await cache.ping() : true;
    const resources = deps.resourceStatus?.();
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
        persistenceQueue: deps.persistenceStatus?.(),
      },
      ...(resources
        ? {
            resources: {
              cpuPct: resources.current.cpuPct,
              rssMb: resources.current.rssMb,
              heapUsedMb: resources.current.heapUsedMb,
              eventLoopP95Ms: resources.current.eventLoopP95Ms,
              inBytesPerSec: resources.current.inBytesPerSec,
              outBytesPerSec: resources.current.outBytesPerSec,
              activeRooms: resources.current.activeRooms,
              activeSockets: resources.current.activeSockets,
              renderTierStatus: resources.renderFreeTier.status,
              projectedMonthlyOutboundGb: resources.renderFreeTier.projectedMonthlyOutboundGb,
            },
          }
        : {}),
      timestamp: new Date().toISOString(),
    });
  }));

  app.get("/api/admin/metrics", (req, res) => {
    if (!isAuthorizedAdmin(req, res, env)) return;
    res.setHeader("Cache-Control", "no-store");
    if (!deps.resourceStatus) return res.status(503).json({ error: "Resource telemetry not initialized." });
    res.json({ ...deps.resourceStatus(), playerEvidence: getDefaultEvidenceDiagnostics(), persistenceQueue: deps.persistenceStatus?.() });
  });
}
