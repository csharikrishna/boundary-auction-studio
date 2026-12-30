/** Asset-first routing is configured in wrangler.jsonc. Only public read paths reach this cache. */
const RULES = [
  [/^\/edge-api\/player-images\/status$/, 120, 600],
  [/^\/edge-api\/players\/[a-z0-9-]{1,100}\/images$/i, 300, 3600],
  [/^\/edge-api\/teams$/, 60, 300],
  [/^\/edge-api\/dashboard$/, 30, 120],
];
const IMAGE = /^\/player-images\/[a-z0-9_-]+\/[a-z0-9_-]+\.(?:webp|png|jpe?g|avif)$/i;
const HASHED = /-[a-f0-9]{10,64}\.(?:webp|png|jpe?g|avif)$/i;
const AUTH = ["authorization", "cookie", "x-admin-key", "x-participant-id", "x-room-access"];
const MAX_JSON_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_IN_FLIGHT = 16;
const refreshing = new Set();
const cors = { "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff" };

const fail = (message, status) =>
  new Response(message, { status, headers: { ...cors, "Cache-Control": "no-store" } });

function safeOrigin(env) {
  try {
    const u = new URL(env.API_ORIGIN);
    if (u.protocol === "https:" && !u.username && !u.password && u.pathname === "/" && !u.search && !u.hash) {
      return u.origin;
    }
  } catch {}
  return null;
}

function keyFor(url, origin) {
  const key = new URL(url);
  key.search = "";
  key.searchParams.set("__boundary_cache", "v5");
  key.searchParams.set("origin", origin || "assets");
  return new Request(key, { method: "GET" });
}

function exposed(response, status, head = false, stale = false) {
  if (head) void response.body?.cancel().catch(() => {});
  const headers = new Headers(response.headers);
  const fresh = Number(headers.get("X-Boundary-Fresh-Until"));
  const browserFresh = Number(headers.get("X-Boundary-Browser-Fresh-Until"));
  headers.delete("X-Boundary-Browser-Fresh-Until");
  headers.delete("Age");
  headers.delete("X-Boundary-Fresh-Until");
  headers.delete("X-Boundary-Stale-Until");
  if (Number.isFinite(fresh) && fresh > 0) {
    const seconds = stale ? 0 : Math.max(0, Math.floor((fresh - Date.now()) / 1000));
    const browserSeconds = stale ? 0 : Math.max(0, Math.floor((browserFresh - Date.now()) / 1000));
    headers.set("Cache-Control", `public, max-age=${Math.min(seconds, browserSeconds)}`);
    headers.set("CDN-Cache-Control", `public, max-age=${seconds}`);
  }
  headers.set("X-Edge-Cache", status);
  if (stale) { headers.set("Cache-Control", "no-store"); headers.set("CDN-Cache-Control", "no-store"); }
  return new Response(head ? null : response.body, { status: response.status, headers });
}

function hasSafeVary(response) {
  const vary = response.headers.get("Vary") || "";
  return !vary || vary.split(",").every(v => ["accept-encoding", "origin"].includes(v.trim().toLowerCase()));
}

function cacheable(response) {
  const cc = response.headers.get("Cache-Control") || "";
  return (
    response.status === 200 &&
    !response.redirected &&
    /(?:^|,)\s*public(?:\s*,|\s*$)/i.test(cc) &&
    !/(?:private|no-store|no-cache)/i.test(cc) &&
    !response.headers.has("Set-Cookie") &&
    hasSafeVary(response) &&
    /^application\/json(?:;|$)/i.test(response.headers.get("Content-Type") || "")
  );
}

async function readBounded(response, maxBytes = MAX_JSON_BYTES) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

async function fetchPublic(url, origin, rule, cache, key, head = false) {
  try {
    const r = await fetch(origin + url.pathname.replace(/^\/edge-api/, "/api"), {
      method: head ? "HEAD" : "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) {
      if ([401, 403, 404, 410].includes(r.status)) {
        try { await cache?.delete(key); } catch {}
      }
      void r.body?.cancel().catch(() => {});
      return fail("Public data unavailable", r.status);
    }
    const headers = new Headers({
      ...cors,
      "Content-Type": r.headers.get("Content-Type") || "application/json",
      "X-Robots-Tag": "noindex, nofollow",
    });
    if (!cacheable(r)) {
      void r.body?.cancel().catch(() => {});
      try { await cache?.delete(key); } catch {}
      return fail("Origin response is not explicitly public", 502);
    }
    if (head) {
      void r.body?.cancel().catch(() => {});
      return new Response(null, {
        status: r.status,
        headers: { ...Object.fromEntries(headers), "Cache-Control": "no-store" },
      });
    }
    const declaredLength = Number(r.headers.get("Content-Length") || 0);
    if (declaredLength > MAX_JSON_BYTES) {
      await r.body?.cancel();
      return fail("Public response too large", 502);
    }
    const bytes = await readBounded(r);
    if (!bytes) return fail("Public response too large", 502);
    try { JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch {
      try { await cache?.delete(key); } catch {}
      return fail("Invalid public JSON", 502);
    }
    // Retain the body through a bounded stale window; expose only remaining fresh TTL.
    const cc = r.headers.get("Cache-Control") || "";
    const sMaxAge = cc.match(/(?:^|,)\s*s-maxage=(\d+)/i)?.[1];
    const browserMaxAge = Number(cc.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1] ?? 0);
    const maxAge = Number(sMaxAge ?? browserMaxAge);
    const cappedFresh = Math.min(rule[1], maxAge);
    const mustRevalidate = /(?:^|,)\s*(?:must-revalidate|proxy-revalidate)(?:\s*,|\s*$)/i.test(cc);
    const originStale = mustRevalidate
      ? 0
      : Number(cc.match(/(?:^|,)\s*stale-while-revalidate=(\d+)/i)?.[1] ?? 0);
    const ageHeader = r.headers.get("Age")?.trim() ?? null;
    const age = ageHeader === null ? 0 : /^\d+$/.test(ageHeader) ? Number(ageHeader) : Infinity;
    const ttl = Math.max(0, cappedFresh - age);
    const stale = Math.max(0, cappedFresh + Math.min(rule[2], originStale) - age - ttl);
    headers.set("Cache-Control", `public, max-age=${ttl + stale}`);
    headers.set("X-Boundary-Fresh-Until", String(Date.now() + ttl * 1000));
    headers.set("X-Boundary-Stale-Until", String(Date.now() + (ttl + stale) * 1000));
    headers.set("X-Boundary-Browser-Fresh-Until", String(Date.now() + Math.max(0, Math.min(ttl, browserMaxAge - age)) * 1000));
    const stored = new Response(bytes, { headers });
    if (cache) {
      try {
        if (ttl > 0) await cache.put(key, stored.clone());
        else await cache.delete(key);
      } catch {}
    }
    return stored;
  } catch (err) {
    console.error("edge fetchPublic failed:", err instanceof Error ? err.message : String(err));
    return fail("Public origin temporarily unavailable", 503);
  }
}

// Only coordinate admission; never share a fetch/Response across request contexts.
function refreshStale(url, origin, rule, cache, key, ctx) {
  if (refreshing.has(key.url) || refreshing.size >= MAX_IN_FLIGHT) return;
  refreshing.add(key.url);
  ctx.waitUntil(
    fetchPublic(url, origin, rule, cache, key)
      .then(r => r.body?.cancel())
      .catch(() => {})
      .finally(() => refreshing.delete(key.url)),
  );
}

async function publicRead(request, url, env, ctx, rule, cache) {
  const origin = safeOrigin(env);
  if (!origin) return fail("Public origin unavailable", 503);
  if (request.headers.has("Range")) return fail("Range not supported for JSON", 416);
  const key = keyFor(url, origin);
  const head = request.method === "HEAD";
  let stored;
  try { stored = await cache?.match(key); } catch {}
  const now = Date.now();
  if (stored && Number(stored.headers.get("X-Boundary-Fresh-Until")) > now) {
    return exposed(stored, "HIT", head);
  }
  if (stored && Number(stored.headers.get("X-Boundary-Stale-Until")) > now) {
    if (!head) refreshStale(url, origin, rule, cache, key, ctx);
    return exposed(stored, "STALE", head, true);
  }
  const result = head
    ? await fetchPublic(url, origin, rule, cache, key, true)
    : await fetchPublic(url, origin, rule, cache, key);
  return exposed(result, result.headers.has("X-Boundary-Fresh-Until") ? "MISS" : "BYPASS", head);
}

async function imageRead(request, url, env, ctx, cache) {
  const origin = safeOrigin(env);
  const canonical = new URL(url);
  canonical.search = "";
  const key = keyFor(url, origin);
  const head = request.method === "HEAD";
  const range = request.headers.get("Range");
  // Only single byte ranges are supported; do not amplify multipart requests.
  if (range !== null && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range)) return fail("Invalid image range", 416);
  if (!range) {
    try {
      const hit = await cache?.match(key);
      if (hit) {
        const freshUntil = Number(hit.headers.get("X-Boundary-Fresh-Until"));
        if (Number.isFinite(freshUntil) && freshUntil > Date.now()) {
          return exposed(hit, "HIT", head);
        }
        void hit.body?.cancel().catch(() => {});
      }
    } catch {}
  }
  const options = { method: request.method, headers: range ? { Range: range } : {} };
  try {
    let r = env.ASSETS
      ? await env.ASSETS.fetch(new Request(canonical, options))
      : new Response(null, { status: 404 });
    if (r.status === 404 && origin) {
      void r.body?.cancel().catch(() => {});
      r = await fetch(origin + url.pathname, {
        ...options,
        redirect: "error",
        signal: AbortSignal.timeout(4000),
      });
    }
    if (!r.ok) {
      if ([401, 403, 404, 410].includes(r.status)) {
        try { await cache?.delete(key); } catch {}
      }
      void r.body?.cancel().catch(() => {});
      return fail("Image unavailable", r.status);
    }
    const cc = r.headers.get("Cache-Control") || "";
    const type = r.headers.get("Content-Type") || "";
    if (/(?:private|no-store|no-cache)/i.test(cc)) {
      try { await cache?.delete(key); } catch {}
      void r.body?.cancel().catch(() => {});
      return fail("Image not public", 502);
    }
    if (r.redirected || !/^image\/(?:webp|png|jpeg|avif)(?:;|$)/i.test(type) || r.headers.has("Set-Cookie") || !hasSafeVary(r)) {
      try { await cache?.delete(key); } catch {}
      void r.body?.cancel().catch(() => {});
      return fail("Invalid image response", 502);
    }
    const declaredLength = Number(r.headers.get("Content-Length") || 0);
    if (declaredLength > MAX_IMAGE_BYTES) {
      void r.body?.cancel().catch(() => {});
      return fail("Image response too large", 502);
    }
    if (head) void r.body?.cancel().catch(() => {});
    const h = new Headers(r.headers);
    const cap = HASHED.test(url.pathname) ? 31536000 : 3600;
    const browserMaxAge = Number(cc.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1] ?? 0);
    const sharedMaxAge = Number(cc.match(/(?:^|,)\s*s-maxage=(\d+)/i)?.[1] ?? browserMaxAge);
    const rawAge = r.headers.get("Age")?.trim();
    const age = rawAge == null ? 0 : /^\d+$/.test(rawAge) ? Number(rawAge) : Infinity;
    const explicitlyPublic = /(?:^|,)\s*public(?:\s*,|\s*$)/i.test(cc);
    const sharedTtl = explicitlyPublic ? Math.max(0, Math.min(cap, sharedMaxAge) - age) : 0;
    const browserTtl = Math.max(0, Math.min(sharedTtl, browserMaxAge - age));
    h.delete("Age");
    h.set("Cache-Control", `public, max-age=${sharedTtl}`);
    h.set("CDN-Cache-Control", `public, max-age=${sharedTtl}`);
    h.set("Access-Control-Allow-Origin", "*");
    h.set("Cross-Origin-Resource-Policy", "cross-origin");
    h.set("X-Content-Type-Options", "nosniff");
    h.set("X-Boundary-Fresh-Until", String(Date.now() + sharedTtl * 1000));
    h.set("X-Boundary-Browser-Fresh-Until", String(Date.now() + browserTtl * 1000));
    let body = head ? null : r.body;
    if (r.status !== 200 && !(range && r.status === 206)) {
      void r.body?.cancel().catch(() => {});
      return fail("Invalid image status", 502);
    }
    if (!head) {
      const bytes = await readBounded(r, MAX_IMAGE_BYTES);
      if (!bytes) {
        try { await cache?.delete(key); } catch {}
        return fail("Image response too large", 502);
      }
      body = bytes;
      h.set("Content-Length", String(bytes.byteLength));
      h.delete("Content-Encoding");
      if (r.status === 206) {
        const part = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(r.headers.get("Content-Range") || "");
        if (!part || !Number.isSafeInteger(Number(part[1])) || !Number.isSafeInteger(Number(part[2])) || Number(part[2]) - Number(part[1]) + 1 !== bytes.byteLength) return fail("Invalid partial image", 502);
      }
    }
    // Never allow an intermediate shared cache to store a partial response.
    if (range) {
      h.set("Cache-Control", "no-store");
      h.set("CDN-Cache-Control", "no-store");
      h.delete("X-Boundary-Fresh-Until");
      h.delete("X-Boundary-Browser-Fresh-Until");
    }
    const out = new Response(body, { status: r.status, headers: h });
    if (cache && !head && !range && r.status === 200 && sharedTtl > 0) {
      ctx.waitUntil(cache.put(key, out.clone()).catch(() => {}));
    }
    return exposed(out, "MISS", head);
  } catch {
    return fail("Image origin temporarily unavailable", 503);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const rule = RULES.find(r => r[0].test(url.pathname));
    const image = IMAGE.test(url.pathname);
    if (!rule && !image) return fail("Not edge-cacheable", 404);
    if (AUTH.some(h => request.headers.has(h))) {
      return fail("Authenticated requests must use the origin API", 403);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Range",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      return new Response("Method not allowed", {
        status: 405,
        headers: { ...cors, Allow: "GET, HEAD, OPTIONS", "Cache-Control": "no-store" },
      });
    }
    const cache = typeof caches !== "undefined" ? caches.default : null;
    return rule ? publicRead(request, url, env, ctx, rule, cache) : imageRead(request, url, env, ctx, cache);
  },
  async scheduled(_controller, env, ctx) {
    const origin = safeOrigin(env);
    if (!origin || env.ENABLE_ORIGIN_PROBE !== "true") return;
    ctx.waitUntil(
      fetch(`${origin}/health/live`, {
        method: "HEAD",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        cf: { cacheTtl: 0, cacheEverything: false },
      }).catch(() => null),
    );
  },
};
