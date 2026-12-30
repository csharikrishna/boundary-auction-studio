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


/** Hosted authority must never accidentally start in demo mode or reuse provider credentials. */
export function assertProductionConfiguration(env: ServerEnv, source: NodeJS.ProcessEnv = process.env): void {
  if (env.nodeEnv !== "production") return;
  const httpsOrigin=(raw:string)=>{try{const u=new URL(raw);return u.protocol==="https:"&&!u.username&&!u.password&&u.pathname==="/"&&!u.search&&!u.hash;}catch{return false;}};
  const strong=(raw:string)=>raw.length>=32&&!/^(change.me|example|placeholder|your[-_])/i.test(raw);
  const session=source.PARTICIPANT_SESSION_SECRET||"";
  if(!strong(session)||!strong(env.importAdminKey)||session===env.importAdminKey||session===env.supabaseServiceKey||env.importAdminKey===env.supabaseServiceKey) throw new Error("Production requires separate dedicated session and admin secrets.");
  if(!env.frontendOrigins.length||!env.frontendOrigins.every(httpsOrigin))throw new Error("Production requires explicit HTTPS frontend origins.");
  if(!env.supabaseServiceKey||!httpsOrigin(env.supabaseUrl))throw new Error("Production requires configured HTTPS Supabase storage.");
  try{const u=new URL(env.redisUrl);if(!["redis:","rediss:"].includes(u.protocol)||!u.hostname||u.search||u.hash)throw new Error();}catch{throw new Error("Production requires configured Redis coordination.");}
  if(source.ALLOW_LOCAL_ADMIN_BYPASS==="true")throw new Error("Local admin bypass is not permitted in production.");
  if(source.WS_COMPRESSION_CONCURRENCY && source.WS_COMPRESSION_CONCURRENCY.trim()!=="4")throw new Error("Experimental compression settings are not qualified for production.");
}
