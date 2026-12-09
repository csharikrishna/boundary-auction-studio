// Only same-origin public raster portraits. CDN assets use ordinary HTTP caching.
const CACHE_NAME = "boundary-player-images-v3";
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
    !request.headers.has("Range") && !request.headers.has("Authorization");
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

function cacheable(response, url) {
  const cc = response.headers.get("Cache-Control") || "";
  const length = Number(response.headers.get("Content-Length") || 0);
  return response.status === 200 && length > 0 && length <= MAX_IMAGE_BYTES &&
    response.type !== "opaque" && !response.redirected && HASHED.test(url.pathname) &&
    /^image\/(?:webp|png|jpeg|avif)(?:;|$)/i.test(response.headers.get("Content-Type") || "") &&
    !/(?:private|no-store|no-cache)/i.test(cc) && !response.headers.has("Set-Cookie") &&
    /(?:^|,)\s*public(?:\s*,|\s*$)/i.test(cc);
}

async function storeBounded(cache, request, copy) {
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
  headers.set("X-Boundary-Saved-At", String(Date.now()));
  const existing = await cache.match(request).catch(() => null);
  const existingStamp = Number(existing?.headers.get("X-Boundary-Saved-At") || 0);
  if (existing && existingStamp && Date.now() - existingStamp < MAX_AGE) return;
  await cache.put(request, new Response(bytes, { status: 200, headers }));
  await trim(cache);
}

async function imageResponse(request, url, schedule) {
  let cache, hit;
  try {
    cache = await caches.open(CACHE_NAME);
    hit = await cache.match(request);
  } catch {}
  const stamp = Number(hit?.headers.get("X-Boundary-Saved-At") || 0);
  if (hit && stamp && Date.now() - stamp < MAX_AGE && HASHED.test(url.pathname)) return hit;
  let response;
  try {
    response = await fetch(request);
  } catch {
    try { return (await cache?.match(STOCK)) || Response.error(); }
    catch { return Response.error(); }
  }
  if (cache && (response.status === 404 || response.status === 410)) {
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

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (!eligible(event.request, url)) return;
  // Register the lifetime synchronously; deliver the image independently of storage.
  const maintenance = [];
  const response = imageResponse(event.request, url, task => maintenance.push(task));
  event.respondWith(response);
  event.waitUntil(response.then(() => Promise.all(maintenance), () => {}));
});
// No message-triggered arbitrary URL fetching. Next-lot warmup is owned by the page.
