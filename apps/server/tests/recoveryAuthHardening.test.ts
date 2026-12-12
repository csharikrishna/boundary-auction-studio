import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { Server } from "socket.io";
import { io as connect, type Socket } from "socket.io-client";
import { AuctionEngine } from "../src/auction/engine.js";
import { DataRepository } from "../src/data/repository.js";
import { registerRoomRoutes } from "../src/http/roomRoutes.js";
import { issueParticipantCredential } from "../src/infra/participantSession.js";
import { createCacheClient } from "../src/infra/redisCache.js";
import { RoomCoordinator } from "../src/infra/roomCoordinator.js";
import { createSupabaseStore } from "../src/infra/supabaseStore.js";
import type { ServerEnv } from "../src/infra/env.js";
import { registerVoiceGateway } from "../src/voice/gateway.js";
import { registerSocketGateway } from "../src/ws/socketGateway.js";

test("AUD-08 & AUD-24: join/resync ACK correlation, live socket expiry revalidation, and end-to-end credential rotation across REST/WS/Voice", { timeout: 20000 }, async (t) => {
  const repository = new DataRepository();
  const engine = new AuctionEngine(await repository.load());
  const cache = await createCacheClient("");
  const supabase = createSupabaseStore("", "");
  const coordinator = new RoomCoordinator({ engine, cache, supabase });
  await coordinator.init();

  const env: ServerEnv = {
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
  const app = express();
  app.use(express.json());
  registerRoomRoutes(app, { env, repository, engine, cache, supabase, coordinator, resolvePrimary: () => null, restoreRoom: async () => {} });

  const server = createServer(app);
  const ws = new Server(server);
  registerSocketGateway(ws, engine, undefined, coordinator);
  const voice = registerVoiceGateway(ws, {
    engine,
    coordinator,
    cache,
    restoreRoom: async () => {},
    enabled: true,
    mode: "p2p",
  });

  const clients: Socket[] = [];
  t.after(async () => {
    for (const s of clients) s.disconnect();
    await voice.close();
    await coordinator.close();
    await ws.close();
    await cache.close();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown = {}, token?: string) =>
    fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { "x-participant-id": token } : {}) },
      body: JSON.stringify(body),
    });

  // Create room with host CSK and second manager MI
  const createRes = await post("/api/rooms", { roomId: "ROTATE1", creator: { managerName: "HostMgr", teamCode: "CSK" } });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  const hostOld: string = created.participantCredential;

  const joinRes = await post("/api/rooms/ROTATE1/join", { managerName: "RivalMgr", teamCode: "MI" });
  assert.equal(joinRes.status, 200);
  const rivalCred: string = (await joinRes.json()).participantCredential;
  // A newly claimed seat is reserved even before its first socket connects.
  const rivalSeat = engine.getSeatId(rivalCred)!;
  assert.equal((await post(`/api/rooms/ROTATE1/participants/${rivalSeat}/revoke`, { onlyAway: true }, hostOld)).status, 409);
  const unclaimed = await fetch(base + "/api/rooms/ROTATE1");
  const spectatorTag=unclaimed.headers.get("etag");
  assert.ok(spectatorTag);
  assert.match(unclaimed.headers.get("content-type") || "", /application\/json/);
  const spectatorState=await unclaimed.json();
  assert.equal(spectatorState.viewerSeatId, null);
  assert.equal(typeof spectatorState.serverNow,"number");
  const unchanged=await fetch(base+"/api/rooms/ROTATE1",{headers:{"if-none-match":spectatorTag}});
  assert.equal(unchanged.status,304);
  const personalized=await fetch(base+"/api/rooms/ROTATE1",{headers:{"if-none-match":spectatorTag,"x-participant-id":hostOld}});
  assert.equal(personalized.status,200);
  assert.notEqual(personalized.headers.get("etag"),spectatorTag);
  assert.ok((await personalized.json()).viewerSeatId);

  // Start auction and buy one player for CSK, then create a swap proposal to verify seatFingerprint survives rotation
  assert.equal((await post("/api/rooms/ROTATE1/start", {}, hostOld)).status, 200);
  let state = engine.getState("ROTATE1");
  const lot1 = state.currentAuction!;
  assert.equal((await post("/api/rooms/ROTATE1/bid", { teamCode: "CSK", playerId: lot1.player.id, amountLakh: lot1.nextBidLakh }, hostOld)).status, 200);
  engine.tickRoom("ROTATE1", engine.getState("ROTATE1").currentAuction!.deadlineAt + 1000);
  if (engine.getState("ROTATE1").status === "ready") {
    assert.equal((await post("/api/rooms/ROTATE1/next", {}, hostOld)).status, 200);
  }
  const lot2 = engine.getState("ROTATE1").currentAuction!;
  assert.equal((await post("/api/rooms/ROTATE1/bid", { teamCode: "MI", playerId: lot2.player.id, amountLakh: lot2.nextBidLakh }, rivalCred)).status, 200);
  engine.tickRoom("ROTATE1", engine.getState("ROTATE1").currentAuction!.deadlineAt + 1000);

  state = engine.getState("ROTATE1");
  const cskPlayer = state.teams.find((tm) => tm.code === "CSK")!.squad[0].playerId;
  const miPlayer = state.teams.find((tm) => tm.code === "MI")!.squad[0].playerId;
  const swapRes = await post(
    "/api/rooms/ROTATE1/swaps",
    { fromTeamCode: "CSK", fromPlayerId: cskPlayer, toTeamCode: "MI", toPlayerId: miPlayer, cashDeltaLakh: 0, reviewedTerms: true },
    hostOld,
  );
  assert.equal(swapRes.status, 200);
  const swap = (await swapRes.json()).swaps.at(-1) as { id: string; revision: string };
  const swapId = swap.id;

  // Connect WS and Voice with hostOld; verify AUD-08 join/resync ACK correlation
  const hostWs = connect(base, { transports: ["websocket"], forceNew: true, reconnection: false });
  clients.push(hostWs);
  await new Promise<void>((resolve, reject) => {
    hostWs.once("connect", resolve);
    hostWs.once("connect_error", reject);
  });

  let latestWsState: { roomId?: string; version?: number; viewerSeatId?: string | null; spectatorCount?: number } | null = null;
  hostWs.on("room:state", (s) => {
    latestWsState = s;
  });
  const joinAck = await hostWs.timeout(2000).emitWithAck("room:join", { roomId: "ROTATE1", participantId: hostOld });
  assert.equal(joinAck.ok, true);
  assert.equal(joinAck.roomId, "ROTATE1");
  assert.equal(joinAck.version, latestWsState!.version);
  assert.equal(joinAck.viewerSeatId, latestWsState!.viewerSeatId);

  const resyncAck = await hostWs.timeout(2000).emitWithAck("room:resync", { roomId: "ROTATE1" });
  assert.equal(resyncAck.ok, true);
  assert.equal(resyncAck.roomId, "ROTATE1");
  assert.equal(resyncAck.version, latestWsState!.version);
  assert.equal(typeof latestWsState!.spectatorCount, "number");

  const hostVoice = connect(`${base}/voice`, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    auth: { roomId: "ROTATE1", participantId: hostOld },
  });
  clients.push(hostVoice);
  await new Promise<void>((resolve, reject) => {
    hostVoice.once("connect", resolve);
    hostVoice.once("connect_error", reject);
  });
  const voiceInit = await hostVoice.timeout(2000).emitWithAck("voice:rpc", { action: "init" });
  assert.equal(voiceInit.ok, true);

  // Listen for rotation notice on old WS (must be rotated: true, NOT revoked: true)
  let wsErrPayload: { rotated?: boolean; revoked?: boolean } | null = null;
  hostWs.on("room:error", (err) => {
    wsErrPayload = err;
  });
  const voiceDisconnected = new Promise<void>((resolve) => {
    hostVoice.once("disconnect", () => resolve());
  });

  // Rotate host credential via REST
  const preparedRes = await post("/api/rooms/ROTATE1/sessions/prepare", {}, hostOld);
  assert.equal(preparedRes.status, 200);
  const prepared = (await preparedRes.json()).participantCredential;
  assert.equal((await post("/api/rooms/ROTATE1/chat", { message: "unclaimed" }, prepared)).status, 401);
  const rotateRes = await post("/api/rooms/ROTATE1/sessions/rotate", { preparedCredential: prepared }, hostOld);
  assert.equal(rotateRes.status, 200);
  const rotated = await rotateRes.json();
  const hostNew: string = rotated.participantCredential;
  assert.ok(hostNew.startsWith("p2."));
  assert.equal(hostNew, prepared, "The client must know the credential before committing rotation");
  assert.notEqual(hostNew, hostOld);
  assert.equal(rotated.state.participants.length, 2, "Rotation must not duplicate participants");
  assert.equal(rotated.state.hostParticipantId, rotated.state.viewerSeatId, "Rotation must preserve host status");
  const recovered = await fetch(base + "/api/rooms/ROTATE1", { headers: { "x-participant-id": prepared } });
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).viewerSeatId, rotated.state.viewerSeatId, "Lost response recovery uses the pre-issued credential");
  assert.equal((await post("/api/rooms/ROTATE1/sessions/rotate", { preparedCredential: rivalCred }, hostNew)).status, 409, "A claimed credential cannot become a second seat");

  await voiceDisconnected;
  assert.equal(wsErrPayload?.rotated, true);
  assert.notEqual(wsErrPayload?.revoked, true);

  // Old credential is rejected on REST, WS, and Voice
  assert.equal((await post("/api/rooms/ROTATE1/chat", { message: "stale" }, hostOld)).status, 401);
  const oldVoiceRetry = connect(`${base}/voice`, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    auth: { roomId: "ROTATE1", participantId: hostOld },
  });
  clients.push(oldVoiceRetry);
  const oldVoiceErr = await new Promise<Error>((resolve) => {
    oldVoiceRetry.once("connect_error", resolve);
  });
  assert.ok(oldVoiceErr);

  // New credential works on REST, WS, Voice, and preserves pending swap seatFingerprint
  const acceptSwapRes = await post(
    `/api/rooms/ROTATE1/swaps/${swapId}/respond`,
    { actorTeamCode: "MI", action: "accept", expectedRevision: swap.revision },
    rivalCred,
  );
  assert.equal(acceptSwapRes.status, 200);
  const afterSwap = await acceptSwapRes.json();
  assert.equal(afterSwap.teams.find((tm: { code: string }) => tm.code === "CSK").squad[0].playerId, miPlayer);

  const newWs = connect(base, { transports: ["websocket"], forceNew: true, reconnection: false });
  clients.push(newWs);
  await new Promise<void>((resolve, reject) => {
    newWs.once("connect", resolve);
    newWs.once("connect_error", reject);
  });
  const newJoinAck = await newWs.timeout(2000).emitWithAck("room:join", { roomId: "ROTATE1", participantId: hostNew });
  assert.equal(newJoinAck.ok, true);
  assert.equal((await newWs.timeout(2000).emitWithAck("room:pause", { roomId: "ROTATE1" })).ok, true);

  const newVoice = connect(`${base}/voice`, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    auth: { roomId: "ROTATE1", participantId: hostNew },
  });
  clients.push(newVoice);
  await new Promise<void>((resolve, reject) => {
    newVoice.once("connect", resolve);
    newVoice.once("connect_error", reject);
  });
  assert.equal((await newVoice.timeout(2000).emitWithAck("voice:rpc", { action: "init" })).ok, true);

  // Hold only Date steady while real sockets connect: a 1s credential uses
  // whole-second expiry, so it could otherwise expire during admission near
  // a second boundary. Advance the clock explicitly after both connections.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const shortHost = issueParticipantCredential("ROTATE1", 1);
  engine.rotateParticipantCredential("ROTATE1", hostNew, shortHost);

  const expWs = connect(base, { transports: ["websocket"], forceNew: true, reconnection: false });
  clients.push(expWs);
  await new Promise<void>((resolve, reject) => {
    expWs.once("connect", resolve);
    expWs.once("connect_error", reject);
  });
  assert.equal((await expWs.timeout(2000).emitWithAck("room:join", { roomId: "ROTATE1", participantId: shortHost })).ok, true);

  const expVoice = connect(`${base}/voice`, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
    auth: { roomId: "ROTATE1", participantId: shortHost },
  });
  clients.push(expVoice);
  await new Promise<void>((resolve, reject) => {
    expVoice.once("connect", resolve);
    expVoice.once("connect_error", reject);
  });
  assert.equal((await expVoice.timeout(2000).emitWithAck("voice:rpc", { action: "init" })).ok, true);

  t.mock.timers.tick(1200);

  const expiredWsAck = await new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`WS expiry timeout: connected=${expWs.connected}`)), 3000);
    expWs.emit("room:resume", { roomId: "ROTATE1" }, (reply: { ok: boolean; error?: string }) => {
      clearTimeout(timer);
      resolve(reply);
    });
  });
  assert.equal(expiredWsAck.ok, false);
  assert.match(expiredWsAck.error || "", /expired|revoked/i);

  const expiredVoiceAck = await new Promise<{ ok: boolean }>((resolve) => {
    expVoice.once("disconnect", () => resolve({ ok: false }));
    expVoice.emit("voice:rpc", { action: "init" }, (reply: { ok: boolean }) => resolve(reply));
  });
  assert.equal(expiredVoiceAck.ok, false);
});

test("AUD-22: expired distributed presence leases trigger authoritative reconciliation on crash while preserving multi-tab connections", async () => {
  const repository = new DataRepository();
  const engine = new AuctionEngine(await repository.load());
  const cache = await createCacheClient("");
  const supabase = createSupabaseStore("", "");
  const coord1 = new RoomCoordinator({ engine, cache, supabase, instanceId: "worker-1" });
  const coord2 = new RoomCoordinator({ engine, cache, supabase, instanceId: "worker-2" });

  const roomId = "PRESREC";
  engine.createRoom(roomId, {
    bidTimerSeconds: 15,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    aiBotsEnabled: false,
    isOpenMatchmaking: true,
  });

  const pHost = issueParticipantCredential(roomId);
  const pRival = issueParticipantCredential(roomId);
  engine.joinRoom(roomId, { participantId: pHost, managerName: "Host", teamCode: "CSK", connected: true });
  engine.joinRoom(roomId, { participantId: pRival, managerName: "Rival", teamCode: "MI", connected: true });

  // Host has 1 tab on worker-1 with short lease; Rival has 2 tabs across worker-1 and worker-2
  await coord1.renewPresenceLease(roomId, pHost, "host-sock-1", 60);
  await coord1.renewPresenceLease(roomId, pRival, "rival-sock-1", 5000);
  await coord2.renewPresenceLease(roomId, pRival, "rival-sock-2", 5000);

  // Rival closes one tab on worker-1 -> still connected via worker-2
  const remainingRival = await coord1.releasePresenceLease(roomId, pRival, "rival-sock-1");
  assert.equal(remainingRival, 1);

  // Wait for host lease to expire without firing disconnect (worker-1 crash)
  await new Promise((r) => setTimeout(r, 120));
  await coord2.reconcilePresence(roomId);

  const state = engine.getState(roomId);
  const hostSeat = state.teams.find((tm) => tm.code === "CSK")!.ownerParticipantId;
  const rivalSeat = state.teams.find((tm) => tm.code === "MI")!.ownerParticipantId;
  const hostParticipant = state.participants!.find((p) => p.id === hostSeat)!;
  const rivalParticipant = state.participants!.find((p) => p.id === rivalSeat)!;

  assert.equal(hostParticipant.connected, false, "Crashed worker's expired lease must mark host offline");
  assert.equal(rivalParticipant.connected, true, "Multi-tab manager must stay online");
  assert.equal(state.hostParticipantId, rivalSeat, "Host must transfer to remaining connected manager");

  await coord1.close();
  await coord2.close();
  await cache.close();
});
