import test from "node:test";
import assert from "node:assert/strict";
import worker from "../cloudflare-cdn-worker.mjs";

test("edge cache canonicalizes queries, never stores HEAD and rejects credentials", async t => {
  const stored = new Map(), pending = [], origins = [];
  const old = globalThis.caches;
  globalThis.caches = { default: {
    async match(key) { return stored.get(key.url)?.clone(); },
    async put(key, response) {
      assert.equal(key.method, "GET");
      stored.set(key.url, response.clone());
    },
  }};
  t.after(() => { if (old === undefined) delete globalThis.caches; else globalThis.caches = old; });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    origins.push(String(url));
    return new Response(init.method === "HEAD" ? null : '{"ok":true}', {
      headers: {"Content-Type":"application/json","Cache-Control":"public, max-age=60"},
    });
  });
  const env = { API_ORIGIN:"https://origin.invalid" };
  const ctx = { waitUntil(p) { pending.push(p); } };
  const req = (path, init) => new Request("https://edge.invalid" + path, init);
  assert.equal((await worker.fetch(req("/edge-api/teams?random=1",{method:"HEAD"}),env,ctx)).status,200);
  await Promise.all(pending);
  assert.equal(stored.size,0);
  assert.equal((await worker.fetch(req("/edge-api/teams?random=2"),env,ctx)).headers.get("X-Edge-Cache"),"MISS");
  await Promise.all(pending);
  const hit = await worker.fetch(req("/edge-api/teams?random=3"),env,ctx);
  assert.equal(hit.headers.get("X-Edge-Cache"),"HIT");
  assert.deepEqual(await hit.json(),{ok:true});
  assert.equal(origins.length,2);
  assert.ok(origins.every(url=>url==="https://origin.invalid/api/teams"));
  assert.equal((await worker.fetch(req("/edge-api/teams",{headers:{Authorization:"secret"}}),env,ctx)).status,403);
  assert.equal((await worker.fetch(req("/edge-api/rooms/ROOM1"),env,ctx)).status,404);
  assert.equal((await worker.fetch(req("/edge-api/teams",{method:"POST"}),env,ctx)).status,405);
  assert.equal(origins.length,2);
});

test("stale public reads refresh once and preserve bounded stale on origin failure",async t=>{
  const stored=new Map(),pending=[];let calls=0,now=1000000;
  t.mock.method(Date,"now",()=>now);
  const previous=globalThis.caches;
  globalThis.caches={default:{async match(k){return stored.get(k.url)?.clone()},async put(k,r){stored.set(k.url,r.clone())}}};
  t.after(()=>{if(previous===undefined)delete globalThis.caches;else globalThis.caches=previous});
  t.mock.method(globalThis,"fetch",async()=>{calls++;if(calls===2)throw Error("offline");return new Response(JSON.stringify({calls}),{headers:{"Content-Type":"application/json","Cache-Control":"public, max-age=5, stale-while-revalidate=20"}})});
  const env={API_ORIGIN:"https://origin.invalid"},ctx={waitUntil(p){pending.push(p)}},req=new Request("https://edge.invalid/edge-api/teams");
  assert.equal((await worker.fetch(req,env,ctx)).headers.get("X-Edge-Cache"),"MISS");
  now+=6000;
  const both=await Promise.all([worker.fetch(req,env,ctx),worker.fetch(req,env,ctx)]);
  assert.ok(both.every(r=>r.headers.get("X-Edge-Cache")==="STALE"));
  await Promise.all(pending);
  assert.equal(calls,2);
  now+=25000;
  assert.equal((await worker.fetch(req,env,ctx)).headers.get("X-Edge-Cache"),"MISS");
  assert.equal(calls,3);
});
test("unsafe public responses fail closed and are not cached",async t=>{
  const stored=new Map();let calls=0;
  const previous=globalThis.caches;globalThis.caches={default:{async match(k){return stored.get(k.url)?.clone()},async put(k,r){stored.set(k.url,r.clone())}}};
  t.after(()=>{if(previous===undefined)delete globalThis.caches;else globalThis.caches=previous});
  t.mock.method(globalThis,"fetch",async()=>{calls++;await new Promise(r=>setTimeout(r,5));return new Response("{}",{headers:{"Content-Type":"application/json","Cache-Control":"private","Set-Cookie":"secret=1"}})});
  const env={API_ORIGIN:"https://origin.invalid"},ctx={waitUntil(){}},req=new Request("https://edge.invalid/edge-api/dashboard");
  const results=await Promise.all([worker.fetch(req,env,ctx),worker.fetch(req,env,ctx)]);
  assert.equal(calls,2);assert.equal(stored.size,0);assert.ok(results.every(r=>r.status===502&&!r.headers.has("Set-Cookie")&&r.headers.get("Cache-Control")==="no-store"));
  assert.equal((await worker.fetch(new Request(req.url,{headers:{"x-room-access":"secret"}}),env,ctx)).status,403);
});
test("image fallback forwards ranges and rejects non-image bodies",async t=>{
  let init; t.mock.method(globalThis,"fetch",async(_url,opts)=>{init=opts;return new Response("not image",{headers:{"Content-Type":"text/html"}})});
  const env={API_ORIGIN:"https://origin.invalid",ASSETS:{fetch:async()=>new Response(null,{status:404})}};
  const r=await worker.fetch(new Request("https://edge.invalid/player-images/player/custom-abcdef1234.webp",{headers:{Range:"bytes=0-10"}}),env,{waitUntil(){}});
  assert.equal(r.status,502);assert.equal(init.headers.Range,"bytes=0-10");assert.equal(init.redirect,"error");
  assert.equal((await worker.fetch(new Request("https://edge.invalid/player-images/README.md"),env,{waitUntil(){}})).status,404);
});

test("upstream Age reduces freshness and exhausted entries are not stored",async t=>{
  const stored=new Map();
  const old=globalThis.caches;
  globalThis.caches={default:{async match(k){return stored.get(k.url)?.clone()},async put(k,r){stored.set(k.url,r.clone())},async delete(k){return stored.delete(k.url)}}};
  t.after(()=>{if(old===undefined)delete globalThis.caches;else globalThis.caches=old});
  let age=55;
  t.mock.method(globalThis,"fetch",async()=>new Response("{}",{headers:{"Content-Type":"application/json","Cache-Control":"public, max-age=60, stale-while-revalidate=20",Age:String(age)}}));
  const env={API_ORIGIN:"https://origin.invalid"},ctx={waitUntil(){}};
  const r=await worker.fetch(new Request("https://edge.invalid/edge-api/teams"),env,ctx);
  assert.ok(Number(r.headers.get("Cache-Control").split("=")[1])<=5);
  assert.equal(stored.size,1);
  age=100;
  const expired=await worker.fetch(new Request("https://edge.invalid/edge-api/dashboard"),env,ctx);
  assert.equal(expired.headers.get("Cache-Control"),"public, max-age=0");
  assert.equal(stored.size,1);
});
test("image fallback rejects no-cache instead of overriding origin policy",async t=>{
  t.mock.method(globalThis,"fetch",async()=>new Response("image",{headers:{"Content-Type":"image/webp","Cache-Control":"public, no-cache"}}));
  const env={API_ORIGIN:"https://origin.invalid",ASSETS:{fetch:async()=>new Response(null,{status:404})}};
  const r=await worker.fetch(new Request("https://edge.invalid/player-images/player/custom-abcdef1234.webp"),env,{waitUntil(){}});
  assert.equal(r.status,502);
  assert.equal(r.headers.get("Cache-Control"),"no-store");
});

test("must-revalidate disables stale serving and mutable image hits do not renew full TTL", async t => {
  const stored = new Map(), pending = [];
  let now = 2_000_000;
  t.mock.method(Date, "now", () => now);
  const old = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(k) { return stored.get(k.url)?.clone(); },
      async put(k, r) { stored.set(k.url, r.clone()); },
      async delete(k) { return stored.delete(k.url); },
    },
  };
  t.after(() => { if (old === undefined) delete globalThis.caches; else globalThis.caches = old; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    calls++;
    if (String(url).includes("/api/teams")) {
      return new Response(JSON.stringify({ calls }), {
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=10, must-revalidate, stale-while-revalidate=60" },
      });
    }
    return new Response("img", { headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=3600" } });
  });
  const env = { API_ORIGIN: "https://origin.invalid", ASSETS: { fetch: async () => new Response(null, { status: 404 }) } };
  const ctx = { waitUntil(p) { pending.push(p); } };
  await worker.fetch(new Request("https://edge.invalid/edge-api/teams"), env, ctx);
  now += 15_000;
  const afterExpiry = await worker.fetch(new Request("https://edge.invalid/edge-api/teams"), env, ctx);
  assert.equal(afterExpiry.headers.get("X-Edge-Cache"), "MISS");
  assert.equal(calls, 2);

  const imgReq = new Request("https://edge.invalid/player-images/_stock/no-image-available.webp");
  const imgMiss = await worker.fetch(imgReq, env, ctx);
  assert.equal(imgMiss.headers.get("X-Edge-Cache"), "MISS");
  assert.equal(imgMiss.headers.get("Cache-Control"), "public, max-age=3600");
  await Promise.all(pending);
  now += 1_000_000;
  const imgHit = await worker.fetch(imgReq, env, ctx);
  assert.equal(imgHit.headers.get("X-Edge-Cache"), "HIT");
  assert.equal(imgHit.headers.get("Cache-Control"), "public, max-age=2600");
});

test("shared freshness never extends browser max-age and invalid JSON is not cached", async t => {
  const stored = new Map();
  const old = globalThis.caches;
  globalThis.caches = {default:{async match(k){return stored.get(k.url)?.clone()},async put(k,r){stored.set(k.url,r.clone())},async delete(k){return stored.delete(k.url)}}};
  t.after(()=>{if(old===undefined)delete globalThis.caches;else globalThis.caches=old});
  let body = "{";
  t.mock.method(globalThis,"fetch",async()=>new Response(body,{headers:{"Content-Type":"application/json","Cache-Control":"public, max-age=5, s-maxage=60",Age:"2"}}));
  const req=new Request("https://edge.invalid/edge-api/teams"),env={API_ORIGIN:"https://origin.invalid"},ctx={waitUntil(){}};
  assert.equal((await worker.fetch(req,env,ctx)).status,502);
  assert.equal(stored.size,0);
  body="{}";
  const r=await worker.fetch(req,env,ctx);
  assert.ok(Number(r.headers.get("Cache-Control").split("=")[1])<=3);
  assert.ok(Number(r.headers.get("CDN-Cache-Control").split("=")[1])>3);
  assert.equal(stored.size,1);
});
test("hashed image fallback respects short upstream freshness and age",async t=>{
  t.mock.method(globalThis,"fetch",async()=>new Response("img",{headers:{"Content-Type":"image/webp","Cache-Control":"public, max-age=20",Age:"15"}}));
  const r=await worker.fetch(new Request("https://edge.invalid/player-images/player/custom-abcdef1234.webp"),{API_ORIGIN:"https://origin.invalid"},{waitUntil(){}});
  assert.ok(Number(r.headers.get("Cache-Control").split("=")[1])<=5);
});

test("image fallback rejects unsafe Vary, oversized Content-Length, and invalidates cache on 403/404/410", async t => {
  const stored = new Map(), pending = [];
  let now = 3_000_000;
  t.mock.method(Date, "now", () => now);
  const old = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(k) { return stored.get(k.url)?.clone(); },
      async put(k, r) { stored.set(k.url, r.clone()); },
      async delete(k) { return stored.delete(k.url); },
    },
  };
  t.after(() => { if (old === undefined) delete globalThis.caches; else globalThis.caches = old; });
  const env = { API_ORIGIN: "https://origin.invalid", ASSETS: { fetch: async () => new Response(null, { status: 404 }) } };
  const ctx = { waitUntil(p) { pending.push(p); } };
  const req = new Request("https://edge.invalid/player-images/player/custom-abcdef1234.webp");

  let mode = "vary";
  t.mock.method(globalThis, "fetch", async () => {
    if (mode === "vary") return new Response("img", { headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=60", Vary: "Cookie" } });
    if (mode === "large") return new Response("img", { headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=60", "Content-Length": String(3 * 1024 * 1024) } });
    if (mode === "ok") return new Response("img", { headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=10" } });
    return new Response("gone", { status: 410 });
  });

  assert.equal((await worker.fetch(req, env, ctx)).status, 502);
  assert.equal(stored.size, 0);

  mode = "large";
  assert.equal((await worker.fetch(req, env, ctx)).status, 502);
  assert.equal(stored.size, 0);

  mode = "ok";
  assert.equal((await worker.fetch(req, env, ctx)).status, 200);
  await Promise.all(pending);
  assert.equal(stored.size, 1);

  now += 20_000;
  mode = "gone";
  assert.equal((await worker.fetch(req, env, ctx)).status, 410);
  assert.equal(stored.size, 0);
});

test("image fallback enforces MAX_IMAGE_BYTES on chunked streams without Content-Length", async t => {
  const stored = new Map(), pending = [];
  const old = globalThis.caches;
  globalThis.caches = {
    default: {
      async match(k) { return stored.get(k.url)?.clone(); },
      async put(k, r) { stored.set(k.url, r.clone()); },
      async delete(k) { return stored.delete(k.url); },
    },
  };
  t.after(() => { if (old === undefined) delete globalThis.caches; else globalThis.caches = old; });
  t.mock.method(globalThis, "fetch", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
        controller.enqueue(new Uint8Array(1024 * 1024 + 1));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "image/webp", "Cache-Control": "public, max-age=60" },
    });
  });
  const env = { API_ORIGIN: "https://origin.invalid", ASSETS: { fetch: async () => new Response(null, { status: 404 }) } };
  const ctx = { waitUntil(p) { pending.push(p); } };
  const r = await worker.fetch(new Request("https://edge.invalid/player-images/player/custom-abcdef1234.webp"), env, ctx);
  assert.equal(r.status, 502);
  await Promise.all(pending);
  assert.equal(stored.size, 0);
});


test("HEAD rejects nonpublic origin policy and invalidates stale entries", async t=>{
  const previous=globalThis.caches;let deletes=0;
  globalThis.caches={default:{async match(){return undefined},async delete(){deletes++;return true}}};
  t.after(()=>{if(previous===undefined)delete globalThis.caches;else globalThis.caches=previous});
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{headers:{"Content-Type":"application/json","Cache-Control":"private","Set-Cookie":"session=private"}}));
  const r=await worker.fetch(new Request("https://edge.invalid/edge-api/teams",{method:"HEAD"}),{API_ORIGIN:"https://origin.invalid"},{waitUntil(){}});
  assert.equal(r.status,502);assert.equal(r.headers.get("Cache-Control"),"no-store");assert.equal(deletes,1);
});
test("single image ranges remain bounded, never cached, and reject multipart or malformed responses",async t=>{
  let calls=0, mode="ok";
  t.mock.method(globalThis,"fetch",async()=>{
    calls++;
    const body=mode==="large"?new Uint8Array(2*1024*1024+1):new Uint8Array(4);
    return new Response(body,{status:206,headers:{"Content-Type":"image/webp","Cache-Control":"public, max-age=60","Content-Range":mode==="bad"?"invalid":"bytes 0-3/20"}});
  });
  const url="https://edge.invalid/player-images/player/custom-abcdef1234.webp",env={API_ORIGIN:"https://origin.invalid"},ctx={waitUntil(){}};
  const get=range=>worker.fetch(new Request(url,{headers:{Range:range}}),env,ctx);
  assert.equal((await get("bytes=0-3,5-7")).status,416);assert.equal(calls,0);
  const valid=await get("bytes=0-3");assert.equal(valid.status,206);assert.equal(valid.headers.get("Cache-Control"),"no-store");assert.equal((await valid.arrayBuffer()).byteLength,4);
  mode="bad";assert.equal((await get("bytes=0-3")).status,502);
  mode="large";assert.equal((await get("bytes=0-")).status,502);
});
