const CACHE_NAME = "boundary-player-images-v1";
const MAX_CACHED_IMAGES = 600;
const SOFT_QUOTA_BYTES = 45 * 1024 * 1024;
const PRECACHE_URLS = ["/player-images/_stock/no-image-available.webp"];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined)),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((key) => key.startsWith("boundary-player-images-") && key !== CACHE_NAME)
              .map((key) => caches.delete(key)),
          ),
        ),
      self.clients.claim(),
    ]),
  );
});

function isPlayerImageRequest(request, url) {
  if (request.method !== "GET") return false;
  return url.pathname.startsWith("/player-images/");
}

async function trimCacheIfNeeded(cache) {
  try {
    const keys = await cache.keys();
    let overLimit = Math.max(0, keys.length - MAX_CACHED_IMAGES);
    if (navigator.storage && navigator.storage.estimate) {
      const estimate = await navigator.storage.estimate();
      if (typeof estimate.usage === "number" && estimate.usage > SOFT_QUOTA_BYTES) {
        overLimit = Math.max(overLimit, Math.min(keys.length, 40));
      }
    }
    for (let i = 0; i < overLimit; i += 1) {
      await cache.delete(keys[i]);
    }
  } catch {
    // Ignore storage estimate failures on restricted browsers.
  }
}

async function cacheFirstImage(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }

  const networkResponse = await fetch(request);
  if (networkResponse && (networkResponse.ok || networkResponse.type === "opaque")) {
    await cache.put(request, networkResponse.clone()).catch(() => undefined);
    void trimCacheIfNeeded(cache);
  }
  return networkResponse;
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (!isPlayerImageRequest(event.request, url)) {
    return;
  }
  event.respondWith(
    cacheFirstImage(event.request).catch(
      () => caches.match("/player-images/_stock/no-image-available.webp"),
    ),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "PREWARM_IMAGES" || !Array.isArray(data.urls)) {
    return;
  }
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      for (const rawUrl of data.urls.slice(0, 80)) {
        if (typeof rawUrl !== "string" || !rawUrl.includes("/player-images/")) continue;
        try {
          const hit = await cache.match(rawUrl);
          if (!hit) {
            const res = await fetch(rawUrl, { mode: "no-cors" });
            if (res && (res.ok || res.type === "opaque")) {
              await cache.put(rawUrl, res);
            }
          }
        } catch {
          // Skip transient network error during background warmup.
        }
      }
      await trimCacheIfNeeded(cache);
    })(),
  );
});
