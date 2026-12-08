/**
 * Cloudflare Worker edge-caching:
 *  - `/player-images/*` (immutable 1y / stock 7d + Render fallback for newly uploaded images)
 *  - `/edge-api/*` (read-through edge cache for allowlisted public gallery/dashboard/teams APIs)
 * Deploy with: `npx wrangler deploy`
 */

// Only verified public routes are eligible. Never use broad API prefix matching.
const EDGE_API_RULES = [
  { path: "/edge-api/player-images/status", ttl: 120, swr: 600 },
  { pattern: /^\/edge-api\/players\/[^/]+\/images$/, ttl: 300, swr: 3600 },
  { path: "/edge-api/teams", ttl: 60, swr: 300 },
  { path: "/edge-api/dashboard", ttl: 30, swr: 120 },
];

function matchEdgeApiRule(pathname) {
  return EDGE_API_RULES.find((rule) => rule.path === pathname || rule.pattern?.test(pathname));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isImage = url.pathname.startsWith("/player-images/");
    const isEdgeApi = url.pathname.startsWith("/edge-api/");

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    if (!isImage && !isEdgeApi) {
      return new Response("Boundary Edge CDN — use /player-images/* or /edge-api/*", { status: 404 });
    }

    const canCache = request.method === "GET" || request.method === "HEAD";
    const rule = isEdgeApi ? matchEdgeApiRule(url.pathname) : undefined;
    if (!canCache) return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
    if (isEdgeApi && !rule) return new Response("Endpoint not edge-cacheable", { status: 404 });
    // The allowlist covers only public content. Reject credentialed edge requests
    // before looking up a shared cache entry.
    if (isEdgeApi && ["Authorization", "Cookie", "x-admin-key", "x-participant-id", "x-room-access"].some(name => request.headers.has(name))) {
      return new Response("Authenticated requests must use the origin API", { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    const cache = typeof caches !== "undefined" ? caches.default : null;
    // All allowlisted public routes and content-addressed image paths ignore query
    // parameters. Use the same canonical URL at the origin, preventing cache busting.
    const canonicalUrl = new URL(url.toString());
    canonicalUrl.search = "";
    const cacheKeyUrl = new URL(canonicalUrl);
    cacheKeyUrl.searchParams.set("__boundary_cache", "v2");
    const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });
    const isHead = request.method === "HEAD";
    const isRange = request.headers.has("Range");

    if (!isRange && cache) {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set("X-Edge-Cache", "HIT");
        hitHeaders.set("X-Content-Type-Options", "nosniff");
        return new Response(isHead ? null : cached.body, { status: cached.status, statusText: cached.statusText, headers: hitHeaders });
      }
    }

    let originResponse;
    if (isEdgeApi) {
      if (!canCache) {
        return new Response(JSON.stringify({ error: "Edge API only caches GET/HEAD requests." }), {
          status: 405,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
        });
      }
      if (!rule || !env.API_ORIGIN) {
        return new Response(JSON.stringify({ error: "Endpoint not edge-cacheable." }), {
          status: 404,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
        });
      }
      const upstreamPath = url.pathname.replace(/^\/edge-api/, "/api");
      const upstreamUrl = `${String(env.API_ORIGIN).replace(/\/$/, "")}${upstreamPath}`;
      originResponse = await fetch(upstreamUrl, {
        method: request.method,
        headers: { Accept: "application/json" },
      });
      if (!originResponse.ok) {
        return new Response(originResponse.body, {
          status: originResponse.status,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
        });
      }
      const headers = new Headers(originResponse.headers);
      const originCache = headers.get("Cache-Control") || "";
      if (!/(?:^|,)\s*public(?:\s*,|\s*$)/i.test(originCache) || /(?:private|no-store|no-cache)/i.test(originCache) || headers.has("Set-Cookie")) {
        headers.set("Cache-Control", "no-store");
        headers.set("Access-Control-Allow-Origin", "*");
        headers.set("X-Edge-Cache", "BYPASS");
        return new Response(originResponse.body, { status: originResponse.status, headers });
      }
      const cacheControl = `public, max-age=${rule.ttl}, stale-while-revalidate=${rule.swr}`;
      headers.set("Cache-Control", cacheControl);
      headers.set("CDN-Cache-Control", `public, max-age=${rule.ttl}`);
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("X-Robots-Tag", "noindex, nofollow");
      headers.set("X-Edge-Cache", "MISS");
      const response = new Response(originResponse.body, { status: originResponse.status, headers });
      if (cache && !isHead && !isRange && response.status === 200) ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => undefined));
      return response;
    }

    originResponse = await env.ASSETS.fetch(new Request(canonicalUrl.toString(), { method: request.method }));
    if (originResponse.status === 404 && isImage && env.API_ORIGIN) {
      const fallbackUrl = `${String(env.API_ORIGIN).replace(/\/$/, "")}${url.pathname}`;
      originResponse = await fetch(fallbackUrl, { method: request.method, redirect: "error" });
    }
    if (!originResponse.ok) {
      return originResponse;
    }

    const headers = new Headers(originResponse.headers);
    if (!/^image\//i.test(headers.get("Content-Type") || "") || headers.has("Set-Cookie")) {
      headers.set("Cache-Control", "no-store");
      return new Response(isHead ? null : originResponse.body, { status: originResponse.status, headers });
    }
    const isStock = url.pathname.startsWith("/player-images/_stock/");
    const cacheControl = isStock
      ? "public, max-age=604800, stale-while-revalidate=2592000"
      : "public, max-age=31536000, immutable";
    headers.set("Cache-Control", cacheControl);
    headers.set("CDN-Cache-Control", cacheControl);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("X-Edge-Cache", "MISS");

    const response = new Response(originResponse.body, {
      status: originResponse.status,
      statusText: originResponse.statusText,
      headers,
    });

    if (cache && !isHead && !isRange && response.status === 200) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => undefined));
    }
    return response;
  },

  async scheduled(_controller, env, ctx) {
    if (!env.API_ORIGIN || env.ENABLE_ORIGIN_PROBE !== "true") return;
    const healthUrl = `${String(env.API_ORIGIN).replace(/\/$/, "")}/health/live`;
    ctx.waitUntil(
      fetch(healthUrl, {
        method: "HEAD",
        headers: { "User-Agent": "boundary-media-cdn-probe/1.0" },
        cf: { cacheTtl: 0, cacheEverything: false },
      }).catch(() => null),
    );
  },
};
