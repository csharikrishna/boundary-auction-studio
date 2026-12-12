import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
const source=await readFile(new URL("../../apps/web/public/sw.js",import.meta.url),"utf8");
const image="/player-images/player/custom-abcdef1234.webp";
function fixture(network) {
  const callbacks={},stored=new Map();let calls=0;
  const key=r=>typeof r==="string"?new URL(r,"https://app.invalid").href:r.url;
  const cache={async match(r){return stored.get(key(r))?.clone()},async put(r,v){stored.set(key(r),v.clone())},async delete(r){return stored.delete(key(r))},async keys(){return [...stored.keys()].map(k=>new Request(k))},async add(){}};
  const scope={self:{location:{origin:"https://app.invalid"},addEventListener:(k,cb)=>callbacks[k]=cb},URL,Request,Response,Headers,Date,Promise,Map,Set,Number,Math,navigator:{storage:{estimate:async()=>({usage:0})}},caches:{open:async()=>cache,keys:async()=>[],delete:async()=>{},match:r=>cache.match(r)},fetch:async r=>{calls++;return network(r)}};
  vm.runInNewContext(source,scope);
  return {stored,get calls(){return calls},async dispatch(url,opts,navigate=false){let result;const pending=[];const req=new Request(url,opts);if(navigate)Object.defineProperty(req,"mode",{value:"navigate"});callbacks.fetch({request:req,respondWith:p=>result=p,waitUntil:p=>pending.push(p)});if(!result)return undefined;const response=await result;await Promise.all(pending);return response},callbacks};
}
test("service worker ignores private, remote, query, range and non-raster paths",async()=>{
  const f=fixture(()=>new Response("x"));
  for(const [url,opts] of [["https://app.invalid/api/rooms/ONE"],["https://other.invalid"+image],["https://app.invalid"+image+"?x=1"],["https://app.invalid"+image,{headers:{Range:"bytes=0-9"}}],["https://app.invalid/player-images/README.md"],["https://app.invalid"+image,{headers:{Authorization:"secret"}}]])assert.equal(await f.dispatch(url,opts),undefined);
  assert.equal(f.calls,0);assert.equal(f.callbacks.message,undefined);
});
test("only bounded public hashed images cache; mutable stock and non-image responses do not",async()=>{
  const f=fixture(r=>new Response("1234",{headers:{"Content-Type":r.url.includes("bad-")?"text/html":"image/webp","Content-Length":"4","Cache-Control":"public, max-age=3600"}}));
  const url="https://app.invalid"+image;
  assert.equal(await (await f.dispatch(url)).text(),"1234");
  assert.equal(await (await f.dispatch(url)).text(),"1234");assert.equal(f.calls,1);
  await f.dispatch("https://app.invalid/player-images/_stock/no-image-available.webp");
  await f.dispatch("https://app.invalid/player-images/player/bad-abcdef1234.webp");
  assert.equal(f.stored.size,1);
});

test("actual streamed size is bounded even when Content-Length lies",async()=>{
  const f=fixture(()=>new Response(new Uint8Array(256*1024+1),{headers:{"Content-Type":"image/webp","Content-Length":"4","Cache-Control":"public, max-age=3600"}}));
  const response=await f.dispatch("https://app.invalid"+image);
  assert.equal((await response.arrayBuffer()).byteLength,256*1024+1);
  assert.equal(f.stored.size,0);
});
test("private and revalidation-only image responses never enter service worker cache",async()=>{
  for(const policy of ["private, max-age=60","public, no-cache","max-age=60"]){
    const f=fixture(()=>new Response("1234",{headers:{"Content-Type":"image/webp","Content-Length":"4","Cache-Control":policy}}));
    await f.dispatch("https://app.invalid"+image);
    assert.equal(f.stored.size,0);
  }
});

test("concurrent requests for the same uncached image do not duplicate cache writes", async () => {
  let puts = 0;
  const stored = new Map();
  const callbacks = {};
  const key = r => typeof r === "string" ? new URL(r, "https://app.invalid").href : r.url;
  const cache = {
    async match(r) { return stored.get(key(r))?.clone(); },
    async put(r, v) { puts++; stored.set(key(r), v.clone()); },
    async delete(r) { return stored.delete(key(r)); },
    async keys() { return [...stored.keys()].map(k => new Request(k)); },
    async add() {},
  };
  const scope = {
    self: { location: { origin: "https://app.invalid" }, addEventListener: (k, cb) => callbacks[k] = cb },
    URL, Request, Response, Headers, Date, Promise, Map, Set, Number, Math,
    navigator: { storage: { estimate: async () => ({ usage: 0 }) } },
    caches: { open: async () => cache, keys: async () => [], delete: async () => {}, match: r => cache.match(r) },
    fetch: async () => {
      await new Promise(r => setTimeout(r, 10));
      return new Response("1234", { headers: { "Content-Type": "image/webp", "Content-Length": "4", "Cache-Control": "public, max-age=3600" } });
    },
  };
  vm.runInNewContext(source, scope);
  const dispatch = async () => {
    let result; const pending = [];
    callbacks.fetch({ request: new Request("https://app.invalid" + image), respondWith: p => result = p, waitUntil: p => pending.push(p) });
    const resp = await result;
    await Promise.all(pending);
    return resp;
  };
  await Promise.all([dispatch(), dispatch()]);
  assert.equal(puts, 1);
});

test("origin zero freshness is not cached and short max-age expires", async t => {
  let now=1000000;
  t.mock.method(Date,"now",()=>now);
  let policy="public, max-age=0";
  const f=fixture(()=>new Response("1234",{headers:{"Content-Type":"image/webp","Content-Length":"4","Cache-Control":policy}}));
  const url="https://app.invalid"+image;
  await f.dispatch(url);
  assert.equal(f.stored.size,0);
  policy="public, max-age=5";
  await f.dispatch(url);
  assert.equal(f.stored.size,1);
  now+=6000;
  await f.dispatch(url);
  assert.equal(f.calls,3);
});

test("navigation fallback is generic, never cached, and preserves authoritative HTTP errors",async()=>{
  let fail=true;
  const f=fixture(()=>{if(fail)throw new TypeError("offline");return new Response("Private room denied",{status:403});});
  const offline=await f.dispatch("https://app.invalid/room/ABCD",undefined,true);
  assert.equal(offline.status,503);
  assert.match(await offline.text(),/You're offline/);
  assert.equal(offline.headers.get("Cache-Control"),"no-store");
  assert.equal(f.stored.size,0);
  fail=false;
  const denied=await f.dispatch("https://app.invalid/room/ABCD",undefined,true);
  assert.equal(denied.status,403);
  assert.equal(await denied.text(),"Private room denied");
  assert.equal(f.stored.size,0);
  for(const url of ["/api/rooms/ABCD","/admin","/_next/static/chunk.js"])assert.equal(await f.dispatch("https://app.invalid"+url,undefined,true),undefined);
  assert.equal(await f.dispatch("https://app.invalid/room/ABCD",{method:"POST"},true),undefined);
});
