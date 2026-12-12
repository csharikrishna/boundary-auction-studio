// Public portraits plus a network-only, credential-free offline navigation fallback.
// Never store room HTML, RSC, private JSON, tokens, or mutations.
const CACHE_NAME = "boundary-player-images-v4";
const MAX_IMAGES = 400;
const SOFT_QUOTA_BYTES = 40 * 1024 * 1024;
const MAX_IMAGE_BYTES = 256 * 1024;
const MAX_AGE = 7 * 86400 * 1000;
const STOCK = "/player-images/_stock/no-image-available.webp";
const IMAGE = /^\/player-images\/[a-z0-9_-]+\/[a-z0-9_-]+\.(?:webp|png|jpe?g|avif)$/i;
const HASHED = /-[a-f0-9]{10,64}\.(?:webp|png|jpe?g|avif)$/i;
const MAX_PENDING_WRITES = 4;
let pendingWrites = 0;
const writingUrls = new Set();

function eligible(request, url) {
  return request.method === "GET" && url.origin === self.location.origin &&
    !url.search && IMAGE.test(url.pathname) &&
    !request.headers.has("Range") && !request.headers.has("Authorization") &&
    !request.headers.has("x-participant-id") && !request.headers.has("x-room-access") &&
    !request.headers.has("x-admin-key");
}

self.addEventListener("install", event => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.add(STOCK)).catch(() => {}));
});

self.addEventListener("activate", event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(keys
      .filter(key => key.startsWith("boundary-player-images-") && key !== CACHE_NAME)
      .map(key => caches.delete(key)))),
    self.clients.claim(),
  ]));
});

async function trim(cache) {
  const keys = (await cache.keys()).filter(key => {
    try { return new URL(key.url).pathname !== STOCK; } catch { return true; }
  });
  let excess = Math.max(0, keys.length - MAX_IMAGES);
  try {
    const info = await navigator.storage?.estimate();
    if ((info?.usage || 0) > SOFT_QUOTA_BYTES) {
      excess = Math.max(excess, Math.min(keys.length, 40));
    }
  } catch {}
  await Promise.all(keys.slice(0, excess).map(key => cache.delete(key)));
}

function freshUntil(response, now = Date.now()) {
  const cc = response.headers.get("Cache-Control") || "";
  const maxAge = Number(cc.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1] ?? 0);
  const rawAge = response.headers.get("Age")?.trim();
  const age = rawAge == null ? 0 : /^\d+$/.test(rawAge) ? Number(rawAge) : Infinity;
  return now + Math.max(0, Math.min(MAX_AGE / 1000, maxAge - age)) * 1000;
}

function cacheable(response, url) {
  const cc = response.headers.get("Cache-Control") || "";
  const vary = response.headers.get("Vary") || "";
  const length = Number(response.headers.get("Content-Length") || 0);
  return response.status === 200 && length > 0 && length <= MAX_IMAGE_BYTES &&
    response.type !== "opaque" && !response.redirected && HASHED.test(url.pathname) &&
    /^image\/(?:webp|png|jpeg|avif)(?:;|$)/i.test(response.headers.get("Content-Type") || "") &&
    !/(?:private|no-store|no-cache)/i.test(cc) && !response.headers.has("Set-Cookie") &&
    (!vary || vary.split(",").every(v => ["accept-encoding", "origin"].includes(v.trim().toLowerCase()))) &&
    /(?:^|,)\s*public(?:\s*,|\s*$)/i.test(cc) && freshUntil(response) > Date.now();
}

async function storeBounded(cache, request, copy) {
  const expiry = freshUntil(copy);
  const reader = copy.body?.getReader();
  if (!reader) return;
  const parts = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_IMAGE_BYTES) {
        // Do not await tee cancellation: the browser owns the other stream.
        void reader.cancel().catch(() => {});
        return;
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) return;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  const headers = new Headers(copy.headers);
  headers.delete("Content-Encoding");
  headers.set("Content-Length", String(size));
  if (expiry <= Date.now()) return;
  headers.set("X-Boundary-Fresh-Until", String(expiry));
  const existing = await cache.match(request).catch(() => null);
  const existingExpiry = Number(existing?.headers.get("X-Boundary-Fresh-Until") || 0);
  if (existing && existingExpiry > Date.now()) return;
  await cache.put(request, new Response(bytes, { status: 200, headers }));
  await trim(cache);
}

async function imageResponse(request, url, schedule) {
  let cache, hit;
  try {
    cache = await caches.open(CACHE_NAME);
    hit = await cache.match(request);
  } catch {}
  const expiry = Number(hit?.headers.get("X-Boundary-Fresh-Until") || 0);
  if (hit && expiry > Date.now() && HASHED.test(url.pathname)) {
    const headers = new Headers(hit.headers);
    headers.delete("X-Boundary-Fresh-Until");
    headers.delete("Age");
    headers.set("Cache-Control", `public, max-age=${Math.floor((expiry - Date.now()) / 1000)}`);
    return new Response(hit.body, { status: hit.status, headers });
  }
  let response;
  try {
    response = await fetch(request);
  } catch {
    try { return (await cache?.match(STOCK)) || Response.error(); }
    catch { return Response.error(); }
  }
  if (cache && (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 410)) {
    schedule(cache.delete(request).catch(() => {}));
  }
  if (cache && pendingWrites < MAX_PENDING_WRITES && !writingUrls.has(url.href) && cacheable(response, url)) {
    pendingWrites++;
    writingUrls.add(url.href);
    schedule(storeBounded(cache, request, response.clone())
      .catch(() => {}).finally(() => { pendingWrites--; writingUrls.delete(url.href); }));
  }
  return response;
}

function offlineNavigation(request, url) {
  return request.method === "GET" && request.mode === "navigate" &&
    url.origin === self.location.origin &&
    (/^\/(?:room\/[a-z0-9-]{4,16}|open-rooms|archive)?\/?$/i).test(url.pathname);
}
function offlinePage() {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Boundary is offline</title><style>body{font-family:system-ui,sans-serif;margin:0;padding:24px;background:#fff;color:#172554;display:grid;min-height:80vh;place-items:center}main{max-width:440px}a{display:inline-block;padding:12px 20px;background:#1d3d8d;color:white;border-radius:8px;text-decoration:none}p{line-height:1.6}</style><main><h1>You're offline</h1><p>Boundary needs an internet connection to load the latest auction state. No bids, trades or room actions are queued while offline.</p><p>Reconnect and retry. Your seat is restored only after the server verifies your session.</p><a href="">Retry connection</a></main></html>`, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
  });
}
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (offlineNavigation(event.request, url)) {
    event.respondWith(fetch(event.request, { cache: "no-store" }).catch(offlinePage));
    return;
  }
  if (!eligible(event.request, url)) return;
  // Register the lifetime synchronously; deliver the image independently of storage.
  const maintenance = [];
  const response = imageResponse(event.request, url, task => maintenance.push(task));
  event.respondWith(response);
  event.waitUntil(response.then(() => Promise.all(maintenance), () => {}));
});
// No message-triggered arbitrary URL fetching. Next-lot warmup is owned by the page.
