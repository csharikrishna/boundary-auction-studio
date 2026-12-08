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
