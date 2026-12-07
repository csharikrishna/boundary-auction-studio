export interface ServerEnv {
  port: number;
  nodeEnv: string;
  frontendOrigins: string[];
  corsAllowVercelPreviews: boolean;
  importAdminKey: string;
  redisUrl: string;
  supabaseUrl: string;
  supabaseServiceKey: string;
  cdnBaseUrl: string;
  enableExperimentalPlayerIntelligence: boolean;
}

export function loadServerEnv(): ServerEnv {
  const nodeEnv = process.env.NODE_ENV || "development";
  const rawOrigins = process.env.FRONTEND_ORIGIN || "http://localhost:3000";
  const frontendOrigins = rawOrigins
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);

  return {
    port: Number(process.env.PORT || 4000),
    nodeEnv,
    frontendOrigins,
    corsAllowVercelPreviews: process.env.CORS_ALLOW_VERCEL_PREVIEWS === "true",
    importAdminKey: process.env.IMPORT_ADMIN_KEY || "",
    redisUrl: (process.env.REDIS_URL || "").trim(),
    supabaseUrl: (process.env.SUPABASE_URL || "").trim().replace(/\/$/, ""),
    supabaseServiceKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim(),
    cdnBaseUrl: (process.env.CDN_BASE_URL || "").trim().replace(/\/$/, ""),
    enableExperimentalPlayerIntelligence: process.env.ENABLE_EXPERIMENTAL_PLAYER_INTELLIGENCE === "true",
  };
}

/** Evaluates CORS origin checks cleanly for Vercel prod/preview deployments + local LAN dev. */
export function buildCorsOriginChecker(env: ServerEnv) {
  if (env.nodeEnv !== "production") return true;
  return (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
    if (!origin) {
      callback(null, true);
      return;
    }
    const clean = origin.replace(/\/$/, "");
    if (env.frontendOrigins.includes(clean)) {
      callback(null, true);
      return;
    }
    if (env.corsAllowVercelPreviews && /^https:\/\/(boundary-?auction|ipl-auction)[a-z0-9-]*\.vercel\.app$/i.test(clean)) {
      callback(null, true);
      return;
    }
    callback(new Error("Origin not permitted by CORS policy."));
  };
}
