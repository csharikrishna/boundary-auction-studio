import assert from "node:assert/strict";
import test from "node:test";
import { request, edgeRequest, isPublicEdgePath, requestDeadline } from "../../web/lib/apiTransport.js";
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

test("room access token change or revocation does not reuse conditional pool ETag when participant stays identical", async (t) => {
  const previous = globalThis.fetch;
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  let accessToken: string | null = "access-A";
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { protocol: "http:", hostname: "localhost" },
      localStorage: { getItem: () => "pid-fixed" },
      sessionStorage: { getItem: () => accessToken },
    },
  });
  t.after(() => {
    globalThis.fetch = previous;
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const sentHeaders: Headers[] = [];
  globalThis.fetch = async (_input, init) => {
    const h = new Headers(init?.headers);
    sentHeaders.push(h);
    if (h.get("If-None-Match") === '"pool-tag-A"') return new Response(null, { status: 304 });
    return new Response(JSON.stringify({ access: h.get("x-room-access") || null }), {
      status: 200,
      headers: { ETag: h.get("x-room-access") === "access-A" ? '"pool-tag-A"' : '"pool-tag-other"' },
    });
  };
  const poolPath = "/api/rooms/POOLTOK/pool?status=pending";
  assert.equal((await request<{ access: string | null }>(poolPath)).access, "access-A");
  assert.equal((await request<{ access: string | null }>(poolPath)).access, "access-A");
  assert.equal(sentHeaders[1].get("If-None-Match"), '"pool-tag-A"');

  accessToken = "access-B";
  assert.equal((await request<{ access: string | null }>(poolPath)).access, "access-B");
  assert.equal(sentHeaders[2].get("If-None-Match"), null);

  accessToken = null;
  assert.equal((await request<{ access: string | null }>(poolPath)).access, null);
  assert.equal(sentHeaders[3].get("If-None-Match"), null);
});

test("only explicit public edge routes are eligible; queries and private endpoints stay on origin",()=>{
  for(const path of ["/api/dashboard","/api/teams","/api/player-images/status","/api/players/virat-kohli/images"])assert.ok(isPublicEdgePath(path));
  for(const path of ["/api/rooms/ABCD","/api/admin/player-images","/api/players?q=x","/api/purchases?limit=12","/api/teams?x=1","/api/players/%2f/images"])assert.equal(isPublicEdgePath(path),false);
});

test("request deadline forwards cancellation and disposes parent listener", async()=>{
  const parent=new AbortController();
  const deadline=requestDeadline(10000,parent.signal);
  parent.abort(new Error("cancelled"));
  assert.equal(deadline.signal.aborted,true);
  assert.equal(deadline.signal.reason,parent.signal.reason);
  deadline.dispose();
  const next=new AbortController();
  const disposed=requestDeadline(10000,next.signal);
  disposed.dispose();
  next.abort();
  assert.equal(disposed.signal.aborted,false);
  const expired=requestDeadline(1);
  try {
    await new Promise<void>(resolve=>expired.signal.addEventListener("abort",()=>resolve(),{once:true}));
    assert.equal(expired.signal.reason.name,"TimeoutError");
  } finally { expired.dispose(); }
});
test("already cancelled origin requests never reach fetch",async t=>{
  let calls=0;
  t.mock.method(globalThis,"fetch",async()=>{calls++;return new Response("{}")});
  const controller=new AbortController();
  controller.abort(new Error("cancelled"));
  await assert.rejects(request("/api/teams",{signal:controller.signal}),/cancelled/);
  assert.equal(calls,0);
});

test("edgeRequest isolates 5xx route cooldowns, applies global 429 cooldown, and falls back to origin", async (t) => {
  const prevCdn = process.env.NEXT_PUBLIC_CDN_URL;
  const prevFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_CDN_URL = "https://cdn.invalid";
  t.after(() => {
    if (prevCdn === undefined) delete process.env.NEXT_PUBLIC_CDN_URL;
    else process.env.NEXT_PUBLIC_CDN_URL = prevCdn;
    globalThis.fetch = prevFetch;
  });

  const hits: string[] = [];
  let teamsStatus = 502;
  let dashboardStatus = 200;
  globalThis.fetch = async (input) => {
    const url = String(input);
    hits.push(url);
    if (url.startsWith("https://cdn.invalid/edge-api/teams")) {
      return teamsStatus === 200
        ? new Response(JSON.stringify({ source: "edge-teams" }), { status: 200, headers: { "Content-Type": "application/json" } })
        : new Response("err", { status: teamsStatus });
    }
    if (url.startsWith("https://cdn.invalid/edge-api/dashboard")) {
      return dashboardStatus === 200
        ? new Response(JSON.stringify({ source: "edge-dashboard" }), { status: 200, headers: { "Content-Type": "application/json" } })
        : new Response("err", { status: dashboardStatus });
    }
    return new Response(JSON.stringify({ source: "origin", url }), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  // 502 on /api/teams cools down only /api/teams and falls back to origin
  const r1 = await edgeRequest<{ source: string }>("/api/teams");
  assert.equal(r1.source, "origin");
  assert.deepEqual(hits.slice(0, 2), ["https://cdn.invalid/edge-api/teams", "http://localhost:4000/api/teams"]);

  // /api/teams skips edge while cooled down; /api/dashboard still uses edge
  teamsStatus = 200;
  const r2 = await edgeRequest<{ source: string }>("/api/teams");
  assert.equal(r2.source, "origin");
  const r3 = await edgeRequest<{ source: string }>("/api/dashboard");
  assert.equal(r3.source, "edge-dashboard");

  // 429 on /api/dashboard triggers global edge cooldown
  dashboardStatus = 429;
  const r4 = await edgeRequest<{ source: string }>("/api/dashboard");
  assert.equal(r4.source, "origin");
  dashboardStatus = 200;
  const beforeCount = hits.length;
  const r5 = await edgeRequest<{ source: string }>("/api/players/virat-kohli/images");
  assert.equal(r5.source, "origin");
  assert.equal(hits[beforeCount], "http://localhost:4000/api/players/virat-kohli/images");
});

test("known offline browser never sends or queues a mutation",async t=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,"window");
  Object.defineProperty(globalThis,"window",{configurable:true,value:{navigator:{onLine:false}}});
  t.after(()=>{if(previous)Object.defineProperty(globalThis,"window",previous);else Reflect.deleteProperty(globalThis,"window");});
  let calls=0;
  t.mock.method(globalThis,"fetch",async()=>{calls++;return new Response("{}")});
  await assert.rejects(request("/api/rooms/TEST/bid",{method:"POST",body:"{}"}),/offline/i);
  await assert.rejects(request("/api/rooms/TEST"),/offline/i);
  assert.equal(calls,0);
});


test("origin requests disallow redirects even if caller requests follow", async t => {
  t.mock.method(globalThis,"fetch",async (_url,init)=>{
    assert.equal(init?.redirect,"error");
    assert.equal(new Headers(init?.headers).get("x-admin-key"),"test-key");
    return new Response("{}",{status:200});
  });
  await request("/api/admin/player-images",{headers:{"x-admin-key":"test-key"},redirect:"follow"});
});
