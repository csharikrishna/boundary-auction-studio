/**
 * Cloudflare Worker edge-caching:
 *  - `/player-images/*` (immutable 1y / stock 7d + Render fallback for newly uploaded images)
 *  - `/player-data/*` (`players.xlsx` workbook cached at edge)
 *  - `/edge-api/*` (read-through edge cache for public catalog/gallery/dashboard/compact-images APIs)
 * Deploy with: `npx wrangler deploy`
 */

const EDGE_API_RULES = [
  { prefix: "/edge-api/player-images/compact", ttl: 300, swr: 3600 },
  { prefix: "/edge-api/player-images/status", ttl: 120, swr: 600 },
  { prefix: "/edge-api/admin/player-images", ttl: 60, swr: 300 },
  { prefix: "/edge-api/players/", ttl: 300, swr: 3600 },
  { prefix: "/edge-api/players", ttl: 120, swr: 600 },
  { prefix: "/edge-api/teams", ttl: 60, swr: 300 },
  { prefix: "/edge-api/dashboard", ttl: 30, swr: 120 },
  { prefix: "/edge-api/purchases", ttl: 15, swr: 60 },
];

function matchEdgeApiRule(pathname) {
  return EDGE_API_RULES.find((rule) => pathname === rule.prefix || pathname.startsWith(rule.prefix));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isImage = url.pathname.startsWith("/player-images/");
    const isData = url.pathname.startsWith("/player-data/");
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

    if (!isImage && !isData && !isEdgeApi) {
      return new Response("Boundary Edge CDN — use /player-images/*, /player-data/*, or /edge-api/*", { status: 404 });
    }

    const canCache = request.method === "GET" || request.method === "HEAD";
    const cache = typeof caches !== "undefined" ? caches.default : null;
    const cacheKey = new Request(url.toString(), { method: request.method === "HEAD" ? "HEAD" : "GET" });

    if (canCache && cache) {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set("X-Edge-Cache", "HIT");
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers: hitHeaders });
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
      const rule = matchEdgeApiRule(url.pathname);
      if (!rule || !env.API_ORIGIN) {
        return new Response(JSON.stringify({ error: "Endpoint not edge-cacheable." }), {
          status: 404,
          headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
        });
      }
      const upstreamPath = url.pathname.replace(/^\/edge-api/, "/api");
      const upstreamUrl = `${String(env.API_ORIGIN).replace(/\/$/, "")}${upstreamPath}${url.search}`;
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
      const cacheControl = `public, max-age=${rule.ttl}, stale-while-revalidate=${rule.swr}`;
      headers.set("Cache-Control", cacheControl);
      headers.set("CDN-Cache-Control", `public, max-age=${rule.ttl}`);
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("X-Edge-Cache", "MISS");
      const response = new Response(originResponse.body, { status: originResponse.status, headers });
      if (cache) ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    }

    originResponse = await env.ASSETS.fetch(request);
    if (originResponse.status === 404 && isImage && env.API_ORIGIN) {
      const fallbackUrl = `${String(env.API_ORIGIN).replace(/\/$/, "")}${url.pathname}${url.search}`;
      originResponse = await fetch(fallbackUrl, { method: request.method });
    }
    if (!originResponse.ok) {
      return originResponse;
    }

    const headers = new Headers(originResponse.headers);
    if (isData) {
      headers.set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
      headers.set("CDN-Cache-Control", "public, max-age=86400");
      if (url.pathname.endsWith(".xlsx")) {
        headers.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        headers.set("Content-Disposition", 'attachment; filename="boundary-players.xlsx"');
      }
    } else {
      const isStock = url.pathname.startsWith("/player-images/_stock/");
      const cacheControl = isStock
        ? "public, max-age=604800, stale-while-revalidate=2592000"
        : "public, max-age=31536000, immutable";
      headers.set("Cache-Control", cacheControl);
      headers.set("CDN-Cache-Control", cacheControl);
    }
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    headers.set("X-Edge-Cache", "MISS");

    const response = new Response(originResponse.body, {
      status: originResponse.status,
      statusText: originResponse.statusText,
      headers,
    });

    if (canCache && cache) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  },
};
