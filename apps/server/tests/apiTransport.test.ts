import assert from "node:assert/strict";
import test from "node:test";
import { request } from "../../web/lib/apiTransport.js";
import { ApiError } from "../../web/lib/api.js";
import { ApiError as TransportError } from "../../web/lib/apiTransport.js";

test("API facade preserves error identity and transport does not retry mutations", async (t) => {
  assert.equal(ApiError, TransportError);
  const previous=globalThis.fetch;
  t.after(()=>{globalThis.fetch=previous;});
  let calls=0;
  globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify({error:"retry later",code:"busy"}),{status:503});};
  await assert.rejects(request("/api/rooms/TEST/bid",{method:"POST",body:"{}"}),(e:unknown)=>e instanceof ApiError&&e.status===503&&e.code==="busy");
  assert.equal(calls,1);
});

test("private conditional GET cache and request dedup are credential scoped", async(t)=>{
  const previous=globalThis.fetch;
  const prevWindow=Object.getOwnPropertyDescriptor(globalThis,"window");
  let pid="p1";
  Object.defineProperty(globalThis,"window",{configurable:true,value:{location:{protocol:"http:",hostname:"localhost"},localStorage:{getItem:()=>pid},sessionStorage:{getItem:()=>null}}});
  t.after(()=>{globalThis.fetch=previous;if(prevWindow)Object.defineProperty(globalThis,"window",prevWindow);else Reflect.deleteProperty(globalThis,"window");});
  let calls=0;const headers:Headers[]=[];
  globalThis.fetch=async(_input,init)=>{calls++;const h=new Headers(init?.headers);headers.push(h);
    if(h.get("If-None-Match"))return new Response(null,{status:304,headers:{"X-Room-Server-Now":"456"}});
    return new Response(JSON.stringify({participant:h.get("x-participant-id"),serverNow:123}),{status:200,headers:{ETag:'"tag"'}});
  };
  const path="/api/rooms/DOCQA";
  const [a,b]=await Promise.all([request<{participant:string}>(path),request<{participant:string}>(path)]);
  assert.equal(calls,1);assert.deepEqual(a,b);assert.equal(a.participant,"p1");
  const cached=await request<{serverNow:number}>(path);assert.equal(cached.serverNow,456);
  pid="p2";const fresh=await request<{participant:string}>(path);assert.equal(fresh.participant,"p2");
  assert.equal(calls,3);assert.equal(headers[2].get("If-None-Match"),null);
});

test("explicit admin and room credentials never share a deduplicated response", async(t)=>{
  const previous=globalThis.fetch;
  const prevWindow=Object.getOwnPropertyDescriptor(globalThis,"window");
  Object.defineProperty(globalThis,"window",{configurable:true,value:{location:{protocol:"http:",hostname:"localhost"},localStorage:{getItem:()=>"stored"},sessionStorage:{getItem:()=>null}}});
  t.after(()=>{globalThis.fetch=previous;if(prevWindow)Object.defineProperty(globalThis,"window",prevWindow);else Reflect.deleteProperty(globalThis,"window");});
  let calls=0;
  globalThis.fetch=async(_input,init)=>{
    calls++;
    const h=new Headers(init?.headers);
    return new Response(JSON.stringify({actor:h.get("x-admin-key")||h.get("x-participant-id")}),{headers:{ETag:'"private"'}});
  };
  const [adminA,adminB]=await Promise.all([
    request<{actor:string}>("/api/admin/player-images",{headers:{"x-admin-key":"admin-A"}}),
    request<{actor:string}>("/api/admin/player-images",{headers:{"x-admin-key":"admin-B"}}),
  ]);
  assert.deepEqual([adminA.actor,adminB.actor],["admin-A","admin-B"]);
  const [a,b]=await Promise.all([
    request<{actor:string}>("/api/rooms/HEADQA",{headers:{"x-participant-id":"A"}}),
    request<{actor:string}>("/api/rooms/HEADQA",{headers:{"x-participant-id":"B"}}),
  ]);
  assert.deepEqual([a.actor,b.actor],["A","B"]);
  assert.equal(calls,4);
});

test("GET retry retains the original authorization despite a browser session change", async(t)=>{
  const previous=globalThis.fetch;
  const prevWindow=Object.getOwnPropertyDescriptor(globalThis,"window");
  let pid="original";
  Object.defineProperty(globalThis,"window",{configurable:true,value:{location:{protocol:"http:",hostname:"localhost"},localStorage:{getItem:()=>pid},sessionStorage:{getItem:()=>null}}});
  t.after(()=>{globalThis.fetch=previous;if(prevWindow)Object.defineProperty(globalThis,"window",prevWindow);else Reflect.deleteProperty(globalThis,"window");});
  const actors:(string|null)[]=[];
  globalThis.fetch=async(_input,init)=>{
    actors.push(new Headers(init?.headers).get("x-participant-id"));
    if(actors.length===1){pid="different";return new Response("unavailable",{status:503});}
    return new Response(JSON.stringify({actor:actors.at(-1)}));
  };
  assert.equal((await request<{actor:string}>("/api/rooms/RETRYQA")).actor,"original");
  assert.deepEqual(actors,["original","original"]);
});
