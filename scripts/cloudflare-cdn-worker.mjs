/**
 * Cloudflare Worker serving `/player-images/*` from Static Assets with immutable CDN caching & CORS headers.
 * Deploy with: `npx wrangler deploy`
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/player-images/")) {
      return new Response("Boundary Media CDN — use /player-images/*", { status: 404 });
    }

    const assetResponse = await env.ASSETS.fetch(request);
    if (!assetResponse.ok) {
      return assetResponse;
    }

    const headers = new Headers(assetResponse.headers);
    const isStock = url.pathname.startsWith("/player-images/_stock/");
    headers.set(
      "Cache-Control",
      isStock ? "public, max-age=604800, stale-while-revalidate=2592000" : "public, max-age=31536000, immutable",
    );
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers,
    });
  },
};
