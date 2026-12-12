import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { Server } from "socket.io";
import { io as connect, type Socket } from "socket.io-client";
import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import { AuctionEngine, type PersistedRoomSnapshot } from "../src/auction/engine.js";
import { DataRepository } from "../src/data/repository.js";
import { registerRoomRoutes } from "../src/http/roomRoutes.js";
import type { ServerEnv } from "../src/infra/env.js";
import { createCacheClient } from "../src/infra/redisCache.js";
import { RoomCoordinator } from "../src/infra/roomCoordinator.js";
import { createSupabaseStore } from "../src/infra/supabaseStore.js";
import { registerSocketGateway } from "../src/ws/socketGateway.js";

const testEnv: ServerEnv = {
  port: 0,
  nodeEnv: "development",
  frontendOrigins: [],
  corsAllowVercelPreviews: false,
  importAdminKey: "test-admin",
  redisUrl: "",
  supabaseUrl: "",
  supabaseServiceKey: "",
  cdnBaseUrl: "",
};

test("two engine instances coordinate bids via shared locks, lease ticks, and pub/sub fanout", { timeout: 15000 }, async (t) => {
  const repo = new DataRepository();
  const snap = await repo.load();
  const sharedCache = await createCacheClient("");
  const supabase = createSupabaseStore("", "");

  const engineA = new AuctionEngine(snap);
  const engineB = new AuctionEngine(snap);

  const coordA = new RoomCoordinator({ engine: engineA, cache: sharedCache, supabase, instanceId: "node-a" });
  const coordB = new RoomCoordinator({ engine: engineB, cache: sharedCache, supabase, instanceId: "node-b" });

  const makeServer = async (engine: AuctionEngine, coord: RoomCoordinator) => {
    const app = express();
    app.use(express.json());
    registerRoomRoutes(app, {
      env: testEnv,
      repository: repo,
      engine,
      cache: sharedCache,
      supabase,
      resolvePrimary: () => null,
      restoreRoom: async (roomId) => {
        const fromShared = await sharedCache.getJson<PersistedRoomSnapshot>(`boundary:room:${roomId.toUpperCase()}`);
        if (fromShared) engine.hydrateRoomSnapshot(fromShared);
      },
      coordinator: coord,
    });
    const httpServer = createServer(app);
    const io = new Server(httpServer);
    await coord.init(io);
    registerSocketGateway(io, engine, undefined, coord);
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
    return { httpServer, io, base: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}` };
  };

  const nodeA = await makeServer(engineA, coordA);
  const nodeB = await makeServer(engineB, coordB);
  const sockets: Socket[] = [];

  t.after(async () => {
    for (const s of sockets) s.disconnect();
    await coordA.close();
    await coordB.close();
    await nodeA.io.close();
    await nodeB.io.close();
    await sharedCache.close();
  });

  // Create room on Node A; guest joins on Node B via shared Redis state barrier
  const createRes = await fetch(`${nodeA.base}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomId: "MULTI1", creator: { managerName: "HostA", teamCode: "CSK" } }),
  });
  assert.equal(createRes.status, 201);
  const hostBody = await createRes.json();
  const hostToken: string = hostBody.participantCredential;

  const joinBRes = await fetch(`${nodeB.base}/api/rooms/MULTI1/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ managerName: "GuestB", teamCode: "MI" }),
  });
  assert.equal(joinBRes.status, 200);
  const guestBody = await joinBRes.json();
  const guestToken: string = guestBody.participantCredential;

  // Start on Node A; connect WS listener on Node A and bid on Node B!
  const startRes = await fetch(`${nodeA.base}/api/rooms/MULTI1/start`, {
    method: "POST",
    headers: { "x-participant-id": hostToken },
  });
  assert.equal(startRes.status, 200);

  const wsOnNodeA = connect(nodeA.base, { transports: ["websocket"], forceNew: true, reconnection: false });
  sockets.push(wsOnNodeA);
  await new Promise<void>((resolve, reject) => { wsOnNodeA.once("connect", resolve); wsOnNodeA.once("connect_error", reject); });
  const joinAck = await wsOnNodeA.timeout(2000).emitWithAck("room:join", { roomId: "MULTI1", participantId: hostToken });
  assert.equal(joinAck.ok, true);

  const ticksReceived: Array<{ highestTeamCode: string | null; version: number }> = [];
  wsOnNodeA.on("room:bid_tick", (d) => ticksReceived.push(d));

  const lot = engineA.getState("MULTI1").currentAuction!;
  const bidOnB = await fetch(`${nodeB.base}/api/rooms/MULTI1/bid`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-participant-id": guestToken },
    body: JSON.stringify({ teamCode: "MI", playerId: lot.player.id, amountLakh: lot.nextBidLakh }),
  });
  assert.equal(bidOnB.status, 200);

  await new Promise((r) => setTimeout(r, 120));
  assert.ok(ticksReceived.some((t) => t.highestTeamCode === "MI"), "Node A socket should receive Pub/Sub bid tick from Node B");

  // Single-owner tick lease prevents Node B from ticking a room owned by Node A
  assert.equal(await sharedCache.acquireOrRenewLease("boundary:ticklease:MULTI1", "node-a", 8000), true);
  assert.equal(await sharedCache.acquireOrRenewLease("boundary:ticklease:MULTI1", "node-b", 8000), false);
});

test("private rooms block unauthenticated reads/joins until passcode unlocked, and session revocation kills active sockets & REST", { timeout: 15000 }, async (t) => {
  const repo = new DataRepository();
  const snap = await repo.load();
  const cache = await createCacheClient("");
  const supabase = createSupabaseStore("", "");
  const engine = new AuctionEngine(snap);
  const coord = new RoomCoordinator({ engine, cache, supabase, instanceId: "sec-node" });

  const app = express();
  app.use(express.json());
  registerRoomRoutes(app, {
    env: testEnv,
    repository: repo,
    engine,
    cache,
    supabase,
    resolvePrimary: () => null,
    restoreRoom: async () => {},
    coordinator: coord,
  });
  const httpServer = createServer(app);
  const io = new Server(httpServer);
  await coord.init(io);
  registerSocketGateway(io, engine, undefined, coord);
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;

  t.after(async () => {
    await coord.close();
    await io.close();
    await cache.close();
  });

  // Private room requires passcode
  const badPriv = await fetch(`${base}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roomId: "PRIV01", isPrivate: true }),
  });
  assert.equal(badPriv.status, 400);

  const createRes = await fetch(`${base}/api/rooms`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      roomId: "PRIV01",
      isPrivate: true,
      roomPasscode: "secret99",
      creator: { managerName: "PrivHost", teamCode: "CSK" },
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  const hostToken: string = created.participantCredential;

  // Unauthenticated reads/joins blocked cleanly with requiresPasscode
  const anonGet = await fetch(`${base}/api/rooms/PRIV01`);
  assert.equal(anonGet.status, 403);
  assert.equal((await anonGet.json()).requiresPasscode, true);
  assert.equal((await fetch(`${base}/api/rooms/PRIV01/pool`)).status, 403);
  assert.equal(
    (await fetch(`${base}/api/rooms/PRIV01/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ managerName: "Guest1", teamCode: "MI" }),
    })).status,
    403,
  );

  // Wrong passcode rejected, right passcode unlocks
  assert.equal(
    (await fetch(`${base}/api/rooms/PRIV01/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: "wrongpass" }),
    })).status,
    403,
  );
  const unlockRes = await fetch(`${base}/api/rooms/PRIV01/unlock`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "secret99" }),
  });
  assert.equal(unlockRes.status, 200);
  const { roomAccessToken } = await unlockRes.json();
  assert.match(roomAccessToken, /^r[12]\./);

  // Guest can now read & join with x-room-access
  assert.equal((await fetch(`${base}/api/rooms/PRIV01`, { headers: { "x-room-access": roomAccessToken } })).status, 200);
  const guestJoin = await fetch(`${base}/api/rooms/PRIV01/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-room-access": roomAccessToken },
    body: JSON.stringify({ managerName: "Guest1", teamCode: "MI" }),
  });
  assert.equal(guestJoin.status, 200);
  const guestData = await guestJoin.json();
  const guestToken: string = guestData.participantCredential;
  const guestSeat = engine.getSeatId(guestToken)!;

  // Connect guest socket, then host revokes guest's session!
  const guestSocket = connect(base, { transports: ["websocket"], forceNew: true, reconnection: false });
  await new Promise<void>((r, rej) => { guestSocket.once("connect", r); guestSocket.once("connect_error", rej); });
  const joinAck = await guestSocket.timeout(2000).emitWithAck("room:join", { roomId: "PRIV01", participantId: guestToken });
  assert.equal(joinAck.ok, true);

  let disconnectedByRevoke = false;
  guestSocket.on("disconnect", () => { disconnectedByRevoke = true; });

  const revokeRes = await fetch(`${base}/api/rooms/PRIV01/participants/${encodeURIComponent(guestSeat)}/revoke`, {
    method: "POST",
    headers: { "x-participant-id": hostToken },
  });
  assert.equal(revokeRes.status, 200);

  await new Promise((r) => setTimeout(r, 100));
  assert.equal(disconnectedByRevoke, true, "Revoked guest socket should be disconnected immediately");

  // Revoked token is rejected on both REST and WS
  const postRevokeChat = await fetch(`${base}/api/rooms/PRIV01/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-participant-id": guestToken },
    body: JSON.stringify({ message: "Still here?" }),
  });
  assert.equal(postRevokeChat.status, 401);

  const retrySocket = connect(base, { transports: ["websocket"], forceNew: true, reconnection: false });
  await new Promise<void>((r, rej) => { retrySocket.once("connect", r); retrySocket.once("connect_error", rej); });
  const retryAck = await retrySocket.timeout(2000).emitWithAck("room:join", { roomId: "PRIV01", participantId: guestToken });
  assert.equal(retryAck.ok, false);
  retrySocket.disconnect();
});

test("crash recovery replays trailing append-only events onto older room snapshots cleanly", async () => {
  const repo = new DataRepository();
  const snap = await repo.load();
  const source = new AuctionEngine(snap);
  source.createRoom("REC01", { bidTimerSeconds: 10, startingPurseLakh: 12000, bidIncrementLakh: 20, maxSquadSize: 25, maxOverseasPlayers: 8, auctionMode: "quick", bidIncrementMode: "ipl", autoAdvanceSeconds: 1, aiBotsEnabled: false });
  source.joinRoom("REC01", { participantId: "h1", managerName: "Host", teamCode: "CSK" });
  source.start("REC01", SYSTEM_ACTOR);

  const staleSnap = source.exportRoomSnapshot("REC01")!;
  const baseVersion = staleSnap.state.version!;
  const lot = staleSnap.state.currentAuction!;

  // Crash happened after 1 bid & 1 chat before snapshot flush
  const restored = new AuctionEngine(snap);
  restored.hydrateRoomSnapshot(staleSnap);
  const changed = restored.replayRecoveryEvents("REC01", [
    {
      version: baseVersion + 1,
      event_type: "BID_PLACED",
      payload_json: {
        teamCode: "CSK",
        playerId: lot.player.id,
        currentBidLakh: lot.player.basePrice,
        nextBidLakh: lot.player.basePrice + 20,
        bidCount: 1,
        deadlineAt: Date.now() + 8000,
      },
    },
    {
      version: baseVersion + 2,
      event_type: "CHAT_SENT",
      payload_json: {
        msg: { id: "c-1", senderId: "seat_1", senderName: "Host", teamCode: "CSK", message: "Recovered!", at: new Date().toISOString() },
      },
    },
  ]);

  assert.equal(changed, true);
  const recState = restored.getState("REC01");
  assert.equal(recState.version, baseVersion + 2);
  assert.equal(recState.currentAuction?.highestTeamCode, "CSK");
  assert.equal(recState.currentAuction?.currentBidLakh, lot.player.basePrice);
  assert.equal(recState.chat?.[0]?.message, "Recovered!");
});


test("durable trade barrier survives a worker losing its cache acknowledgement",async t=>{
 const repo=new DataRepository(),snap=await repo.load(),cache=await createCacheClient("");
 t.after(()=>cache.close());
 const a=new AuctionEngine(snap),b=new AuctionEngine(snap);
 a.joinRoom("STARTER",{participantId:"seller",managerName:"Seller",teamCode:"CSK"});
 a.start("STARTER",SYSTEM_ACTOR);
 a.bid("STARTER","CSK",SYSTEM_ACTOR);
 const now=a.getState("STARTER").currentAuction!;
 a.tickRoom("STARTER",now.deadlineAt+1);
 const before=a.exportRoomSnapshot("STARTER")!;
 const player=before.state.teams.find(t=>t.code==="CSK")!.squad[0];
 assert.ok(player);
 b.replaceRoomSnapshot(before);
 await cache.setJson("boundary:room:STARTER",before);
 let stored:PersistedRoomSnapshot|null=null;
 const db={...createSupabaseStore("",""),enabled:true,
  async commitTradeSnapshot(_id:string,_version:number,value:unknown){stored=JSON.parse(JSON.stringify(value));return true;},
  async loadRoomSnapshot<T>(){return stored as T|null;}
 };
 const brokenCache={...cache,async setJson(){throw new Error("injected cache failure");}};
 const first=new RoomCoordinator({engine:a,cache:brokenCache,supabase:db});
 const second=new RoomCoordinator({engine:b,cache,supabase:db});
 await assert.rejects(first.withTradeMutation("STARTER",()=>a.listPlayerForTrade("STARTER",{sellerTeamCode:"CSK",playerId:player.playerId,askingPriceLakh:400,participantId:"seller"})),/storage recovery/);
 assert.equal(a.getState("STARTER").transfers?.length,0);
 assert.ok(await cache.getPendingTrade!("STARTER"));
 await second.withRoomMutation("STARTER",()=>undefined);
 assert.equal(b.getState("STARTER").transfers?.length,1);
 assert.equal(await cache.getPendingTrade!("STARTER"),null);
});

test("durable revocation survives cache acknowledgement failure",async t=>{
 const snap=await new DataRepository().load(),cache=await createCacheClient("");
 t.after(()=>cache.close());
 const a=new AuctionEngine(snap),b=new AuctionEngine(snap);
 a.joinRoom("STARTER",{participantId:"host",managerName:"Host",teamCode:"CSK"});
 a.joinRoom("STARTER",{participantId:"guest",managerName:"Guest",teamCode:"MI"});
 const before=a.exportRoomSnapshot("STARTER")!;
 b.replaceRoomSnapshot(before);
 await cache.setJson("boundary:room:STARTER",before);
 let stored:PersistedRoomSnapshot|null=null, commits=0;
 const db={...createSupabaseStore("",""),enabled:true,
  async commitRevocationSnapshot(_id:string,_version:number,value:unknown){stored=JSON.parse(JSON.stringify(value));commits++;return true;},
  async loadRoomSnapshot<T>(){return stored as T|null;}
 };
 const first=new RoomCoordinator({engine:a,cache:{...cache,async markRevoked(){throw new Error("injected revocation cache failure");}},supabase:db});
 const second=new RoomCoordinator({engine:b,cache,supabase:db});
 await assert.rejects(first.withRoomMutation("STARTER",()=>a.revokeParticipant("STARTER",{actorParticipantId:"host",targetSeatId:a.getSeatId("guest")!}),{revokeReason:"Removed"}),/injected revocation cache failure/);
 assert.ok(a.hasParticipant("STARTER","guest"));
 assert.ok(await cache.getPendingTrade!("STARTER"));
 await second.withRoomRead("STARTER",()=>b.getState("STARTER"));
 assert.equal(b.hasParticipant("STARTER","guest"),false);
 assert.equal(await second.isTokenRevoked("guest"),true);
 assert.equal(await cache.getPendingTrade!("STARTER"),null);
 assert.equal(commits,2);
});


test("JSON parser errors never expose raw credential-bearing bodies", async () => {
  const {safeBodyParserError}=await import("../src/http/utils.js");
  const error=Object.assign(new SyntaxError("secret-body"),{type:"entity.parse.failed",body:'{"passcode":"secret"}'});
  assert.deepEqual(safeBodyParserError(error),{status:400,message:"Malformed JSON request."});
  assert.deepEqual(safeBodyParserError({type:"entity.too.large",body:"private"}),{status:413,message:"Request body too large."});
  assert.equal(safeBodyParserError(new Error("unexpected")),null);
});


test("production startup rejects missing storage, reused secrets, unsafe origins and experimental compression",async()=>{
 const {assertProductionConfiguration}=await import("../src/infra/env.js");
 const good={port:4000,nodeEnv:"production",frontendOrigins:["https://app.invalid"],corsAllowVercelPreviews:false,importAdminKey:"a".repeat(32),redisUrl:"redis://internal.invalid:6379",supabaseUrl:"https://db.invalid",supabaseServiceKey:"db-key",cdnBaseUrl:""};
 const vars={PARTICIPANT_SESSION_SECRET:"b".repeat(32)};
 assert.doesNotThrow(()=>assertProductionConfiguration(good,vars));
 for(const bad of [{redisUrl:""},{supabaseServiceKey:""},{frontendOrigins:["*"]},{frontendOrigins:["http://app.invalid"]},{importAdminKey:vars.PARTICIPANT_SESSION_SECRET}]) assert.throws(()=>assertProductionConfiguration({...good,...bad},vars));
 assert.throws(()=>assertProductionConfiguration(good,{...vars,WS_COMPRESSION_CONCURRENCY:"32"}));
 assert.throws(()=>assertProductionConfiguration(good,{...vars,ALLOW_LOCAL_ADMIN_BYPASS:"true"}));
 assert.doesNotThrow(()=>assertProductionConfiguration({...good,nodeEnv:"development",redisUrl:""},{}));
});
