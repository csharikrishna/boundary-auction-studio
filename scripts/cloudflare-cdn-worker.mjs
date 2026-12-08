/**
 * Cloudflare Worker edge-caching:
 *  - `/player-images/*` (immutable 1y / stock 7d + Render fallback for newly uploaded images)
 *  - `/edge-api/*` (read-through edge cache for public catalog/gallery/dashboard/compact-images APIs)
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
    const canonicalUrl = new URL(url.toString());
    canonicalUrl.searchParams.sort();
    const cacheKey = new Request(canonicalUrl.toString(), { method: request.method === "HEAD" ? "HEAD" : "GET" });

    if (canCache && cache) {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set("X-Edge-Cache", "HIT");
        hitHeaders.set("X-Content-Type-Options", "nosniff");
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

    if (canCache && cache) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  },

  async scheduled(_controller, env, ctx) {
    if (!env.API_ORIGIN) return;
    const healthUrl = `${String(env.API_ORIGIN).replace(/\/$/, "")}/health`;
    ctx.waitUntil(
      fetch(healthUrl, {
        method: "GET",
        headers: { "User-Agent": "boundary-media-cdn-keepalive/1.0" },
        cf: { cacheTtl: 0, cacheEverything: false },
      }).catch(() => null),
    );
  },
};
