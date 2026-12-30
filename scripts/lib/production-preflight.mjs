// Pure configuration checks and bounded, read-only network probes.
// Never return URLs, credentials, response bodies or raw exception messages.
export const REQUIRED_RPCS = [
  "save_auction_snapshot_checked", "commit_room_revocation",
  "disband_auction_room", "is_auction_room_expired", "reserve_auction_room_code",
  "commit_trade_snapshot",
];
const row = (name, status, detail) => ({ name, status, detail });
function httpsOrigin(value) {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash ? u.origin : null;
  } catch { return null; }
}
function redisUrl(value) {
  try {
    const u = new URL(value);
    return ["redis:", "rediss:"].includes(u.protocol) && Boolean(u.hostname) && !u.search && !u.hash;
  } catch { return false; }
}
function strongSecret(value) {
  return typeof value === "string" && value.length >= 32 && !/^(change.me|example|placeholder|your[-_])/i.test(value);
}
export function checkConfiguration(env) {
  const api = httpsOrigin(env.NEXT_PUBLIC_API_URL);
  const socket = httpsOrigin(env.NEXT_PUBLIC_SOCKET_URL);
  const supabase = httpsOrigin(env.SUPABASE_URL);
  const origins = String(env.FRONTEND_ORIGIN ?? "").split(",").map(x => x.trim()).filter(Boolean);
  const frontend = origins.length > 0 && origins.every(httpsOrigin);
  const cdn = !env.NEXT_PUBLIC_CDN_URL || httpsOrigin(env.NEXT_PUBLIC_CDN_URL);
  const serverCdn = !env.CDN_BASE_URL || httpsOrigin(env.CDN_BASE_URL);
  return [
    row("NODE_ENV", env.NODE_ENV === "production" ? "pass" : "fail", "Production mode required"),
    row("Frontend origins", frontend ? "pass" : "fail", "Explicit HTTPS origins; no wildcard"),
    row("Browser API", api ? "pass" : "fail", "Explicit HTTPS origin"),
    row("Browser socket", socket ? "pass" : "fail", "Explicit HTTPS origin"),
    row("Supabase configuration", supabase && env.SUPABASE_SERVICE_ROLE_KEY ? "pass" : "fail", "HTTPS origin and service credential required"),
    row("Redis configuration", redisUrl(env.REDIS_URL) ? "pass" : "fail", "Explicit Redis endpoint required"),
    row("Session secret", strongSecret(env.PARTICIPANT_SESSION_SECRET) && env.PARTICIPANT_SESSION_SECRET !== env.SUPABASE_SERVICE_ROLE_KEY ? "pass" : "fail", "Dedicated secret of at least 32 characters"),
    row("Admin secret", strongSecret(env.IMPORT_ADMIN_KEY) && env.IMPORT_ADMIN_KEY !== env.PARTICIPANT_SESSION_SECRET && env.IMPORT_ADMIN_KEY !== env.SUPABASE_SERVICE_ROLE_KEY ? "pass" : "fail", "Separate admin secret of at least 32 characters"),
    row("Local admin bypass", env.ALLOW_LOCAL_ADMIN_BYPASS === "true" ? "fail" : "pass", "Must not be enabled in production"),
    row("Optional CDN origins", cdn && serverCdn ? "pass" : "fail", "HTTPS origins when configured"),
    row("CDN alignment", Boolean(env.NEXT_PUBLIC_CDN_URL) === Boolean(env.CDN_BASE_URL) && (!env.CDN_BASE_URL || httpsOrigin(env.CDN_BASE_URL) === httpsOrigin(env.NEXT_PUBLIC_CDN_URL)) ? "pass" : "warn", "Verify server and browser CDN settings intentionally match"),
    row("Preview CORS", env.CORS_ALLOW_VERCEL_PREVIEWS === "true" ? "warn" : "pass", "Review preview-origin access"),
    row("Compression qualification", !env.WS_COMPRESSION_CONCURRENCY || env.WS_COMPRESSION_CONCURRENCY.trim()==="4" ? "pass" : "fail", "Only concurrency 4 is qualified for production; experimental settings failed populated REST acceptance"),
  ];
}
async function fetchJson(fetcher, url, headers = {}, maxBytes = 2 * 1024 * 1024) {
  const response = await fetcher(url, { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok) { await response.body?.cancel(); throw new Error("HTTP probe failed"); }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty response");
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error("Probe body too large");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return { data: JSON.parse(Buffer.concat(chunks).toString("utf8")), headers: response.headers };
}
export async function checkLive(env, { fetcher = fetch, checkRedis, expectedArtifactSha256 } = {}) {
  if (checkConfiguration(env).some(x => x.status === "fail")) {
    return [row("Live checks", "fail", "Configuration failed; no network requests sent")];
  }
  const results = [];
  const api = httpsOrigin(env.NEXT_PUBLIC_API_URL);
  const socket = httpsOrigin(env.NEXT_PUBLIC_SOCKET_URL);
  const origin = httpsOrigin(env.FRONTEND_ORIGIN.split(",")[0].trim());
  try {
    const { data, headers } = await fetchJson(fetcher, api + "/health", { Origin: origin });
    results.push(row("Backend health", data.ok === true && data.service === "boundary-auction-api" ? "pass" : "fail", "Expected application health response"));
    results.push(row("Hosted storage", data.storage?.cacheMode === "redis" && data.storage?.cacheConnected === true && data.storage?.supabaseEnabled === true ? "pass" : "fail", "Redis connected and Supabase enabled in hosted backend"));
    results.push(row("Hosted CORS", headers.get("access-control-allow-origin") === origin ? "pass" : "fail", "Configured frontend accepted by backend"));
  } catch { results.push(row("Backend health", "fail", "Health probe unsuccessful")); }
  try {
    const response = await fetcher(origin, {method:"GET", redirect:"error",signal:AbortSignal.timeout(8000)});
    const ok = response.ok && (response.headers.get("content-type") || "").includes("text/html");
    const csp=response.headers.get("content-security-policy")||"";
    const secure=response.ok && /script-src[^;]*\x27nonce-[^\x27]+\x27/.test(csp) && /frame-ancestors\s+\x27none\x27/.test(csp) && response.headers.get("x-content-type-options")==="nosniff";
    results.push(row("Frontend security headers",secure?"pass":"fail","Nonce CSP, frame restriction and nosniff required"));
    await response.body?.cancel();
    results.push(row("Frontend availability", ok ? "pass" : "fail", "HTML response at configured origin"));
  } catch { results.push(row("Frontend availability", "fail", "Frontend probe unsuccessful")); }
  // These GETs have no operator credentials and cannot mutate an auction.
  for(const [name,url,headers,validate] of [
    ["Rejected cross-origin access",api+"/health",{Origin:"https://boundary-untrusted.invalid"},r=>r.status===403&&!r.headers.has("access-control-allow-origin")],
    ["Anonymous admin denial",api+"/api/admin/metrics",{},r=>r.status===401||r.status===403],
    ["Release version cache policy",origin+"/boundary-release.json",{},r=>r.ok&&/no-store/i.test(r.headers.get("cache-control")||"")],
  ]){
    try {const r=await fetcher(url,{method:"GET",headers,redirect:"error",signal:AbortSignal.timeout(8000)});const ok=validate(r);await r.body?.cancel();results.push(row(name,ok?"pass":"fail","Read-only boundary verification"));}
    catch {results.push(row(name,"fail","Probe unsuccessful"));}
  }
  // An HTTP liveness request does not allocate an Engine.IO session.
  try {
    const response = await fetcher(socket + "/health/live", {method:"GET",redirect:"error",signal:AbortSignal.timeout(8000)});
    await response.body?.cancel();
    results.push(row("Socket origin reachability", response.status === 204 ? "pass" : "fail", "Liveness only; not a Socket.IO handshake"));
  } catch { results.push(row("Socket origin reachability", "fail", "Socket origin probe unsuccessful")); }
  try {
    const {data} = await fetchJson(fetcher, api + "/api/admin/metrics", {"x-admin-key":env.IMPORT_ADMIN_KEY});
    const evidence = data.playerEvidence;
    const active = evidence?.status === "active" && evidence.catalogSha256Match === true &&
      Number.isSafeInteger(evidence.verifiedRecords) && evidence.verifiedRecords > 0 &&
      Number.isSafeInteger(evidence.totalRecords) && evidence.totalRecords >= evidence.verifiedRecords &&
      evidence.invalidRecordsSkipped === 0 &&
      /^evidence-v2-[a-f0-9]{64}$/.test(evidence.sourceVersion ?? "") &&
      /^[a-f0-9]{64}$/.test(evidence.artifactSha256 ?? "");
    results.push(row("Hosted evidence",active?"pass":"fail",active?"Verified evidence active; "+evidence.verifiedRecords+"/"+evidence.totalRecords+" records":"Evidence missing, stale, malformed or not reported by deployed backend"));
    results.push(row("Hosted evidence artifact match", !expectedArtifactSha256 ? "manual" : active && evidence.artifactSha256 === expectedArtifactSha256 ? "pass" : "fail", !expectedArtifactSha256 ? "Compare with the intended release artifact" : "Hosted artifact must match local release artifact"));
    const queue = data.persistenceQueue;
    results.push(row("Persistence backlog",queue && queue.failed===0 && (queue.failedEvents??0)===0 ? "pass" : "warn","Review persistence failures and pending writes in admin metrics"));
  } catch { results.push(row("Hosted evidence", "fail", "Admin metrics unavailable; verify deployment and admin authorization")); }
  try {
    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    const { data } = await fetchJson(fetcher, httpsOrigin(env.SUPABASE_URL) + "/rest/v1/", {apikey:key,Authorization:"Bearer "+key,Accept:"application/openapi+json"});
    const required = [...REQUIRED_RPCS];
    if (env.ENABLE_COMPACT_BID_CHECKPOINTS === "true") required.push("save_auction_bid_checkpoint");
    if (env.ENABLE_ARCHIVE_CLEANUP === "true") required.push("cleanup_auction_archives");
    const missing = required.filter(name => !data.paths?.["/rpc/" + name]?.post);
    results.push(row("Supabase RPC discovery", missing.length ? "fail" : "pass", missing.length ? "Missing documented RPCs: " + missing.join(", ") : "Required RPCs advertised; not proof of migration contents or grants"));
  } catch { results.push(row("Supabase RPC discovery", "fail", "Cannot read service-role OpenAPI; inspect database manually")); }
  if (checkRedis) {
    try { results.push(...await checkRedis(env.REDIS_URL)); }
    catch { results.push(row("Redis direct probe", "fail", "Redis connectivity or policy probe unsuccessful")); }
  } else results.push(row("Redis direct probe", "manual", "Direct Redis connectivity and policy not checked"));
  if (env.NEXT_PUBLIC_CDN_URL) {
    try {
      const {data} = await fetchJson(fetcher, httpsOrigin(env.NEXT_PUBLIC_CDN_URL) + "/edge-api/teams");
      results.push(row("Public CDN route", data && typeof data === "object" ? "pass" : "fail", "Public JSON route reachable; cache HIT not guaranteed"));
    } catch { results.push(row("Public CDN route", "fail", "Public edge probe unsuccessful")); }
    const cdn=httpsOrigin(env.NEXT_PUBLIC_CDN_URL);
    for(const [name,path,headers,expected] of [
      ["Edge private-route denial","/edge-api/rooms/BOUNDARY-PREFLIGHT",{},404],
      ["Edge credential denial","/edge-api/teams",{"x-participant-id":"invalid-preflight-token"},403],
    ]){
      try {const r=await fetcher(cdn+path,{method:"GET",headers,redirect:"error",signal:AbortSignal.timeout(8000)});const ok=r.status===expected&&/no-store/i.test(r.headers.get("cache-control")||"");await r.body?.cancel();results.push(row(name,ok?"pass":"fail","Private or credential-bearing edge request must fail closed"));}
      catch {results.push(row(name,"fail","Edge denial probe unsuccessful"));}
    }
  }
  results.push(row("Deployed commit identities", "manual", "Check the frontend and backend release commit in provider deployment records"));
  results.push(row("Migration and backup verification", "manual", "Check applied SQL, restore evidence and rollout authorization separately"));
  results.push(row("Live mutation smoke test", "manual", "Not executed: requires separate disposable-room authorization"));
  return results;
}
