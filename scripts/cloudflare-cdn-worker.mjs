/**
 * Cloudflare Worker serving & edge-caching `/player-images/*` and `/player-data/*` (players.xlsx)
 * with immutable/long-lived CDN caching, CORS headers, and Render origin fallback for dynamic uploads.
 * Deploy with: `npx wrangler deploy`
 */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isImage = url.pathname.startsWith("/player-images/");
    const isData = url.pathname.startsWith("/player-data/");
    if (!isImage && !isData) {
      return new Response("Boundary Media & Data CDN — use /player-images/* or /player-data/*", { status: 404 });
    }

    const canCache = request.method === "GET" || request.method === "HEAD";
    const cache = typeof caches !== "undefined" ? caches.default : null;
    if (canCache && cache) {
      const cached = await cache.match(request);
      if (cached) return cached;
    }

    let originResponse = await env.ASSETS.fetch(request);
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

    const response = new Response(originResponse.body, {
      status: originResponse.status,
      statusText: originResponse.statusText,
      headers,
    });

    if (canCache && cache) {
      ctx.waitUntil(cache.put(request, response.clone()));
    }
    return response;
  },
};
