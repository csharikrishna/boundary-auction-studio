// Only same-origin public raster portraits. CDN assets already have HTTP caching.
const CACHE_NAME = "boundary-player-images-v2";
const MAX_IMAGES = 400;
const SOFT_QUOTA_BYTES = 40 * 1024 * 1024;
const MAX_IMAGE_BYTES = 256 * 1024;
const MAX_AGE = 7 * 86400 * 1000;
const STOCK = "/player-images/_stock/no-image-available.webp";
const IMAGE = /^\/player-images\/[a-z0-9_-]+\/[a-z0-9_-]+\.(?:webp|png|jpe?g|avif)$/i;
const HASHED = /-[a-f0-9]{10,64}\.(?:webp|png|jpe?g|avif)$/i;
function eligible(request,url) {
  return request.method==="GET" && url.origin===self.location.origin && !url.search &&
    IMAGE.test(url.pathname) && !request.headers.has("Range") &&
    !request.headers.has("Authorization");
}
self.addEventListener("install",event=>{
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then(cache=>cache.add(STOCK).catch(()=>{})));
});
self.addEventListener("activate",event=>{
  event.waitUntil(Promise.all([caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith("boundary-player-images-")&&k!==CACHE_NAME).map(k=>caches.delete(k)))),self.clients.claim()]));
});
async function trim(cache) {
  const keys=await cache.keys();
  let excess=Math.max(0,keys.length-MAX_IMAGES);
  try{const info=await navigator.storage?.estimate();if((info?.usage||0)>SOFT_QUOTA_BYTES)excess=Math.max(excess,Math.min(keys.length,40));}catch{}
  await Promise.all(keys.slice(0,excess).map(k=>cache.delete(k)));
}
async function imageResponse(request,url) {
  const cache=await caches.open(CACHE_NAME);
  const hit=await cache.match(request);
  const stamp=Number(hit?.headers.get("X-Boundary-Saved-At")||0);
  if(hit && stamp && Date.now()-stamp<MAX_AGE && HASHED.test(url.pathname))return hit;
  try {
    const response=await fetch(request);
    const cc=response.headers.get("Cache-Control")||"";
    const length=Number(response.headers.get("Content-Length")||0);
    if(response.status===200 && length>0 && length<=MAX_IMAGE_BYTES && response.type!=="opaque" && HASHED.test(url.pathname) &&
        /^image\/(?:webp|png|jpeg|avif)(?:;|$)/i.test(response.headers.get("Content-Type")||"") &&
        !/(?:private|no-store|no-cache)/i.test(cc) && !response.headers.has("Set-Cookie")) {
      const copy=response.clone(),headers=new Headers(copy.headers);
      headers.set("X-Boundary-Saved-At",String(Date.now()));
      await cache.put(request,new Response(copy.body,{status:200,headers})).catch(()=>{});
      await trim(cache).catch(()=>{});
    }
    // Never substitute an old image after an authoritative deletion.
    if(response.status===404 || response.status===410)await cache.delete(request);
    return response;
  } catch {
    if(hit && stamp && Date.now()-stamp<MAX_AGE)return hit;
    return (await cache.match(STOCK)) || Response.error();
  }
}
self.addEventListener("fetch",event=>{
  const url=new URL(event.request.url);
  if(!eligible(event.request,url))return;
  event.respondWith(imageResponse(event.request,url).catch(()=>fetch(event.request)));
});
// No message-triggered arbitrary URL fetching. Next-lot warmup is owned by the page.
