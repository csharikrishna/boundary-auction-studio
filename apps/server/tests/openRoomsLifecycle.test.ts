import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { Server } from "socket.io";
import { io as connect, type Socket } from "socket.io-client";
import { AuctionEngine, type PersistedRoomSnapshot } from "../src/auction/engine.js";
import {
  OPEN_ROOM_DISCONNECT_GRACE_MS,
  OPEN_ROOM_INACTIVITY_PAUSE_MS,
  OPEN_ROOM_INACTIVITY_WARN_MS,
  OPEN_ROOM_TOMBSTONE_TTL_SECONDS,
  OPEN_ROOM_WAIT_DISBAND_MS,
} from "../src/auction/engineTypes.js";
import { DataRepository } from "../src/data/repository.js";
import { registerRoomRoutes } from "../src/http/roomRoutes.js";
import type { ServerEnv } from "../src/infra/env.js";
import { createCacheClient } from "../src/infra/redisCache.js";
import { RoomCoordinator } from "../src/infra/roomCoordinator.js";
import { createSupabaseStore } from "../src/infra/supabaseStore.js";
import { registerSocketGateway } from "../src/ws/socketGateway.js";

async function createTestHarness(t: test.TestContext) {
  const repository = new DataRepository();
  const snapshot = await repository.load();
  const engine = new AuctionEngine(snapshot);
  const cache = await createCacheClient("");
  const supabase = createSupabaseStore("", "");
  const coordinator = new RoomCoordinator({ engine, cache, supabase });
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
  const disbandedRooms = new Set<string>();
  engine.on("persist", (roomId: string, snap: PersistedRoomSnapshot | null, sharedCommitted = false) => {
    if (!snap || disbandedRooms.has(roomId)) return;
    if (!sharedCommitted) void cache.setJson("boundary:room:" + roomId, snap, 6 * 3600);
    if (snap.state.settings.isOpenMatchmaking) {
      if (snap.state.status === "complete") void cache.unregisterOpenRoom?.(roomId);
      else void cache.registerOpenRoom?.(roomId);
    }
  });
  engine.on("disbanded", (roomId: string) => {
    const id = roomId.trim().toUpperCase();
    disbandedRooms.add(id);
    void cache.markRoomDisbanded?.(id, OPEN_ROOM_TOMBSTONE_TTL_SECONDS);
  });

  const restoreRoom = async (roomId: string) => {
    const id = roomId.trim().toUpperCase();
    if (engine.hasRoom(id)) return;
    if (disbandedRooms.has(id) || (await cache.isRoomDisbanded?.(id))) {
      await cache.del("boundary:room:" + id);
      return;
    }
    const fromRedis = await cache.getJson<PersistedRoomSnapshot>("boundary:room:" + id);
    if (fromRedis) engine.hydrateRoomSnapshot(fromRedis);
  };

  const app = express();
  app.use(express.json());
  registerRoomRoutes(app, {
    env,
    repository,
    engine,
    cache,
    supabase,
    resolvePrimary: () => null,
    restoreRoom,
    coordinator,
  });
  const server = createServer(app);
  const ws = new Server(server);
  await coordinator.init(ws);
  registerSocketGateway(ws, engine, restoreRoom, coordinator);
  const sockets: Socket[] = [];
  t.after(async () => {
    for (const s of sockets) s.disconnect();
    await coordinator.close();
    await ws.close();
    await cache.close();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const post = (path: string, body: unknown = {}, token?: string) =>
    fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { "x-participant-id": token } : {}) },
      body: JSON.stringify(body),
    });
  return { engine, cache, coordinator, restoreRoom, base, post, ws, sockets };
}

test("Open rooms require explicit opt-in, exclude invite/private/test/full/completed rooms, and autojoin creates quick-play fallback", { timeout: 15000 }, async (t) => {
  const { post, base, engine } = await createTestHarness(t);

  // Ordinary share-link room (no passcode, no isOpenMatchmaking) must NOT appear in /api/open-rooms.
  const shareRes = await post("/api/rooms", { roomId: "SHARE1", creator: { managerName: "HostShare", teamCode: "CSK" } });
  assert.equal(shareRes.status, 201);

  // Private & test rooms must NOT appear even if isOpenMatchmaking is passed.
  const privRes = await post("/api/rooms", { roomId: "PRIV01", isPrivate: true, roomPasscode: "secret1", isOpenMatchmaking: true });
  assert.equal(privRes.status, 201);
  const testRes = await post("/api/rooms", { roomId: "TEST01", isTestRoom: true, isOpenMatchmaking: true });
  assert.equal(testRes.status, 201);

  const emptyList = await (await fetch(base + "/api/open-rooms")).json();
  assert.equal(emptyList.rooms.length, 0);

  // Autojoin with no open rooms creates a quick-play open matchmaking room.
  const createdRes = await post("/api/open-rooms/autojoin", { managerName: "Alice" });
  assert.equal(createdRes.status, 201);
  const createdBody = await createdRes.json();
  assert.equal(createdBody.created, true);
  assert.equal(createdBody.settings.isOpenMatchmaking, true);
  assert.equal(createdBody.settings.auctionMode, "quick");
  assert.ok(createdBody.waitingExpiresAt > Date.now());
  assert.ok(createdBody.participantCredential);

  const listAfterCreate = await (await fetch(base + "/api/open-rooms")).json();
  assert.equal(listAfterCreate.rooms.length, 1);
  assert.equal(listAfterCreate.rooms[0].roomId, createdBody.roomId);
  assert.equal(listAfterCreate.rooms[0].players, 1);
  assert.equal(listAfterCreate.rooms[0].freeTeams, 9);

  // Completed open room is excluded.
  engine.endAuction(createdBody.roomId, createdBody.participantCredential);
  const listAfterComplete = await (await fetch(base + "/api/open-rooms")).json();
  assert.equal(listAfterComplete.rooms.length, 0);
});

test("Autojoin handles concurrent last-seat race atomically, preserves session on reconnect, and calibrates mid-auction purse", { timeout: 15000 }, async (t) => {
  const { post, base, engine } = await createTestHarness(t);

  const createRes = await post("/api/rooms", {
    roomId: "RACE01",
    isOpenMatchmaking: true,
    auctionMode: "quick",
    creator: { managerName: "Host1", teamCode: "CSK" },
  });
  assert.equal(createRes.status, 201);
  const hostBody = await createRes.json();

  // Fill 8 more teams leaving exactly 1 free team (total 10 teams).
  for (let i = 2; i <= 9; i++) {
    const freeCode = engine.getState("RACE01").teams.find((tm) => !tm.ownerParticipantId)!.code;
    const r = await post("/api/rooms/RACE01/join", { managerName: `Mgr${i}`, teamCode: freeCode });
    assert.equal(r.status, 200);
  }

  // Two users race for the last seat simultaneously.
  const [r1, r2] = await Promise.all([
    post("/api/open-rooms/autojoin", { roomId: "RACE01", managerName: "LastA" }),
    post("/api/open-rooms/autojoin", { roomId: "RACE01", managerName: "LastB" }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const loser = r1.status === 409 ? await r1.json() : await r2.json();
  assert.equal(loser.code, "ROOM_FULL");

  // Full room is excluded from GET /api/open-rooms.
  const openList = await (await fetch(base + "/api/open-rooms")).json();
  assert.equal(openList.rooms.length, 0);

  // Reconnecting with existing credential preserves seat without creating a second seat.
  const reconnectRes = await post("/api/open-rooms/autojoin", { roomId: "RACE01", managerName: "Host1" }, hostBody.participantCredential);
  assert.equal(reconnectRes.status, 200);
  const reconnectBody = await reconnectRes.json();
  assert.equal(reconnectBody.participants.length, 10);

  // Mid-auction joiner purse fairness on a second open room.
  const midRes = await post("/api/rooms", {
    roomId: "FAIR01",
    isOpenMatchmaking: true,
    auctionMode: "quick",
    creator: { managerName: "Leader", teamCode: "MI" },
  });
  assert.equal(midRes.status, 201);
  const midBody = await midRes.json();
  const secondRes = await post("/api/open-rooms/autojoin", { roomId: "FAIR01", managerName: "Peer2" });
  assert.equal(secondRes.status, 200);
  engine.start("FAIR01", midBody.participantCredential);
  engine.bid("FAIR01", "MI", midBody.participantCredential);
  // Advance deadline and finalize first player so MI spends purse.
  const stateBefore = engine.getState("FAIR01");
  const firstPrice = stateBefore.currentAuction!.currentBidLakh;
  assert.ok(firstPrice > 0);
  // Force finalize via tickRoom after deadline.
  engine.tickRoom("FAIR01", stateBefore.currentAuction!.deadlineAt + 10);
  const lateRes = await post("/api/open-rooms/autojoin", { roomId: "FAIR01", managerName: "LateJoiner" });
  assert.equal(lateRes.status, 200);
  const lateBody = await lateRes.json();
  const lateTeam = lateBody.teams.find((tm: { ownerParticipantId?: string | null }) => tm.ownerParticipantId === lateBody.viewerSeatId);
  assert.ok(lateTeam);
  assert.ok(lateTeam.purseLakh < 12000, "Mid-auction joiner should receive calibrated purse below starting purse");
});

test("Open room lifecycle: <2 humans disbands with durable tombstone, >=2 auto-starts, inactivity warns at 2m & pauses at 3m, disconnect grace recovers", { timeout: 15000 }, async (t) => {
  const { post, base, engine, cache, coordinator, restoreRoom, sockets } = await createTestHarness(t);

  // 1. Invite room (<2 humans after 120s) is NOT auto-disbanded.
  await post("/api/rooms", { roomId: "INVITE1", isOpenMatchmaking: false, creator: { managerName: "InviteHost", teamCode: "CSK" } });
  const inviteNow = Date.now() + OPEN_ROOM_WAIT_DISBAND_MS + 5000;
  assert.equal(engine.needsTick("INVITE1", inviteNow), false);
  assert.equal(engine.hasRoom("INVITE1"), true);

  // 2. Open matchmaking room with <2 humans disbands after 120s, notifies socket, and writes tombstone.
  const loneRes = await post("/api/rooms", { roomId: "LONE01", isOpenMatchmaking: true, creator: { managerName: "LoneHost", teamCode: "CSK" } });
  assert.equal(loneRes.status, 201);
  const loneBody = await loneRes.json();
  const loneSock = connect(base, { transports: ["websocket"], forceNew: true, reconnection: false });
  sockets.push(loneSock);
  await new Promise<void>((resolve, reject) => { loneSock.once("connect", resolve); loneSock.once("connect_error", reject); });
  const joinAck = await loneSock.timeout(2000).emitWithAck("room:join", { roomId: "LONE01", participantId: loneBody.participantCredential });
  assert.equal(joinAck.ok, true);
  const resyncAck = await loneSock.timeout(2000).emitWithAck("room:resync", { roomId: "LONE01" });
  assert.equal(resyncAck.ok, true);

  const disbandedPromise = new Promise<{ roomId: string; reason: string }>((resolve) => {
    loneSock.once("room:disbanded", (payload) => resolve(payload));
  });

  const disbandTime = Date.now() + OPEN_ROOM_WAIT_DISBAND_MS + 1000;
  await coordinator.withRoomMutation("LONE01", () => engine.tickRoom("LONE01", disbandTime));
  const disbandedPayload = await disbandedPromise;
  assert.equal(disbandedPayload.roomId, "LONE01");
  assert.equal(engine.hasRoom("LONE01"), false);
  assert.equal(await cache.isRoomDisbanded?.("LONE01"), true);

  // Tombstone prevents resurrection via restoreRoom, HTTP GET, and Socket join.
  await restoreRoom("LONE01");
  assert.equal(engine.hasRoom("LONE01"), false);
  const getDisbanded = await fetch(base + "/api/rooms/LONE01");
  assert.equal(getDisbanded.status, 410);
  const rejoinAck = await loneSock.timeout(2000).emitWithAck("room:join", { roomId: "LONE01", participantId: loneBody.participantCredential });
  assert.equal(rejoinAck.ok, false);
  assert.equal(rejoinAck.disbanded, true);

  // 3. >=2 humans -> auto-start countdown -> auto-start -> inactivity warn (2m) & pause (3m) -> chat does NOT reset timer.
  const openRes = await post("/api/rooms", { roomId: "LIVE01", isOpenMatchmaking: true, auctionMode: "quick", creator: { managerName: "MgrOne", teamCode: "CSK" } });
  assert.equal(openRes.status, 201);
  const p1 = await openRes.json();
  const p2Res = await post("/api/open-rooms/autojoin", { roomId: "LIVE01", managerName: "MgrTwo" });
  assert.equal(p2Res.status, 200);
  const p2 = await p2Res.json();
  assert.equal(p2.autoStartAt, null, "HTTP registration alone must not start the room");
  await coordinator.withRoomMutation("LIVE01", () => engine.setParticipantConnection("LIVE01", p1.participantCredential, true));
  await coordinator.withRoomMutation("LIVE01", () => engine.setParticipantConnection("LIVE01", p2.participantCredential, true));
  const countdown = engine.getState("LIVE01");
  assert.ok(countdown.autoStartAt && countdown.autoStartAt > Date.now());
  assert.equal(countdown.waitingExpiresAt, null);
  // A disconnect cancels the countdown; reconnection starts a new one.
  await coordinator.withRoomMutation("LIVE01", () => engine.setParticipantConnection("LIVE01", p2.participantCredential, false));
  assert.equal(engine.getState("LIVE01").autoStartAt, null);
  await coordinator.withRoomMutation("LIVE01", () => engine.setParticipantConnection("LIVE01", p2.participantCredential, true));
  const restarted = engine.getState("LIVE01").autoStartAt!;
  await coordinator.withRoomMutation("LIVE01", () => engine.tickRoom("LIVE01", restarted + 100));
  await coordinator.withRoomMutation("LIVE01", () => engine.setParticipantConnection("LIVE01", p2.participantCredential, false));
  let liveState = engine.getState("LIVE01");
  assert.equal(liveState.status, "active");
  const initialActivityAt = liveState.lastMeaningfulActivityAt!;

  // Chat does NOT reset lastMeaningfulActivityAt.
  engine.postChat("LIVE01", p1.participantCredential, "hello everyone");
  liveState = engine.getState("LIVE01");
  assert.equal(liveState.lastMeaningfulActivityAt, initialActivityAt);

  // Warn at 2 minutes inactivity.
  await coordinator.withRoomMutation("LIVE01", () => engine.tickRoom("LIVE01", initialActivityAt + OPEN_ROOM_INACTIVITY_WARN_MS + 100));
  liveState = engine.getState("LIVE01");
  assert.ok(liveState.inactivityWarningAt);
  assert.equal(liveState.paused, false);

  // Pause at 3 minutes inactivity.
  await coordinator.withRoomMutation("LIVE01", () => engine.tickRoom("LIVE01", initialActivityAt + OPEN_ROOM_INACTIVITY_PAUSE_MS + 100));
  liveState = engine.getState("LIVE01");
  assert.equal(liveState.paused, true);
  assert.equal(liveState.pausedReason, "inactivity");

  // Host resume resets inactivity timer & clears pausedReason.
  engine.resume("LIVE01", p1.participantCredential);
  liveState = engine.getState("LIVE01");
  assert.equal(liveState.paused, false);
  assert.equal(liveState.pausedReason, null);
  assert.equal(liveState.inactivityWarningAt, null);

  // 4. All humans disconnect -> grace period -> reconnecting recovers safely -> disconnecting again + grace elapsing disbands.
  engine.setParticipantConnection("LIVE01", p1.participantCredential, true);
  engine.setParticipantConnection("LIVE01", p1.participantCredential, false);
  liveState = engine.getState("LIVE01");
  assert.ok(liveState.disbandAt && liveState.disbandAt > Date.now());

  // Reconnect during grace cancels disband.
  engine.setParticipantConnection("LIVE01", p2.participantCredential, true);
  liveState = engine.getState("LIVE01");
  assert.equal(liveState.disbandAt, null);

  // Disconnect all again and let grace period elapse.
  engine.setParticipantConnection("LIVE01", p2.participantCredential, false);
  const graceDeadline = engine.getState("LIVE01").disbandAt!;
  await coordinator.withRoomMutation("LIVE01", () => engine.tickRoom("LIVE01", graceDeadline + 100));
  assert.equal(engine.hasRoom("LIVE01"), false);
  assert.equal(await cache.isRoomDisbanded?.("LIVE01"), true);
});

test("Concurrent trade & swap acceptances prevent double settlement and return clear errors", { timeout: 15000 }, async (t) => {
  const { engine, coordinator } = await createTestHarness(t);
  engine.createRoom("TRD01", { bidTimerSeconds: 10, startingPurseLakh: 12000, bidIncrementLakh: 20, maxSquadSize: 25, maxOverseasPlayers: 8 });
  engine.joinRoom("TRD01", { participantId: "p-csk", managerName: "CSKHost", teamCode: "CSK", connected: true });
  engine.joinRoom("TRD01", { participantId: "p-mi", managerName: "MIHost", teamCode: "MI", connected: true });
  engine.start("TRD01", "p-csk");

  // CSK buys player 0, MI buys player 1.
  engine.bid("TRD01", "CSK", "p-csk");
  let s = engine.getState("TRD01");
  engine.tickRoom("TRD01", s.currentAuction!.deadlineAt + 10);
  engine.next("TRD01", "p-csk");
  engine.bid("TRD01", "MI", "p-mi");
  s = engine.getState("TRD01");
  engine.tickRoom("TRD01", s.currentAuction!.deadlineAt + 10);

  s = engine.getState("TRD01");
  const cskPlayer = s.teams.find((tm) => tm.code === "CSK")!.squad[0];
  const miPlayer = s.teams.find((tm) => tm.code === "MI")!.squad[0];

  // Propose swap and run two concurrent acceptances.
  const proposed = engine.proposeSwap("TRD01", {
    fromTeamCode: "CSK",
    fromPlayerId: cskPlayer.playerId,
    toTeamCode: "MI",
    toPlayerId: miPlayer.playerId,
    reviewedTerms: true,
    participantId: "p-csk",
  });
  const swap = proposed.swaps![0];

  const [resA, resB] = await Promise.allSettled([
    coordinator.withTradeMutation("TRD01", () =>
      engine.respondToSwap("TRD01", {
        swapId: swap.id,
        actorTeamCode: "MI",
        action: "accept",
        expectedRevision: swap.revision,
        participantId: "p-mi",
      }),
    ),
    coordinator.withTradeMutation("TRD01", () =>
      engine.respondToSwap("TRD01", {
        swapId: swap.id,
        actorTeamCode: "MI",
        action: "accept",
        expectedRevision: swap.revision,
        participantId: "p-mi",
      }),
    ),
  ]);

  // One succeeds, the second is an idempotent noop (never double-settled).
  assert.equal(resA.status, "fulfilled");
  assert.equal(resB.status, "fulfilled");
  const after = engine.getState("TRD01");
  assert.equal(after.teams.find((tm) => tm.code === "CSK")!.squad[0].playerId, miPlayer.playerId);
  assert.equal(after.teams.find((tm) => tm.code === "MI")!.squad[0].playerId, cskPlayer.playerId);
});
test("A failed durable disband keeps the room available for retry", async (t) => {
  const repository = new DataRepository();
  const snapshot = await repository.load();
  const engine = new AuctionEngine(snapshot);
  const cache = await createCacheClient("");
  const supabase = createSupabaseStore("", "");
  supabase.enabled = true;
  supabase.disbandRoom = async () => { throw new Error("Database unavailable"); };
  const coordinator = new RoomCoordinator({ engine, cache, supabase });
  t.after(async () => { await coordinator.close(); await cache.close(); });
  engine.createRoom("DBFAIL1", { bidTimerSeconds: 10, startingPurseLakh: 12000, bidIncrementLakh: 20, maxSquadSize: 25, maxOverseasPlayers: 8, isOpenMatchmaking: true });
  await assert.rejects(coordinator.withRoomMutation("DBFAIL1", () => engine.disbandRoom("DBFAIL1", "Not enough players.")), /Database unavailable/);
  assert.equal(engine.hasRoom("DBFAIL1"), true);
  assert.equal(await cache.isRoomDisbanded?.("DBFAIL1"), false);
});


test("automatic matchmaking stops after uncertain admission instead of claiming another seat", {timeout:15000}, async t=>{
  const {post,engine,coordinator}=await createTestHarness(t);
  for(const roomId of ["UNCERT1","UNCERT2"]) {
    assert.equal((await post("/api/rooms",{roomId,isOpenMatchmaking:true,creator:{managerName:"Host",teamCode:"CSK"}})).status,201);
  }
  const original=coordinator.withRoomMutation.bind(coordinator);
  let attempts=0;
  t.mock.method(coordinator,"withRoomMutation",async (...args: Parameters<typeof original>)=>{
    attempts++;
    await original(...args);
    throw new Error("Simulated lost storage acknowledgement");
  });
  const result=await post("/api/open-rooms/autojoin",{managerName:"Uncertain"});
  assert.equal(result.status,503);
  assert.equal((await result.json()).code,"ADMISSION_UNCERTAIN");
  assert.equal(attempts,1);
  assert.equal(["UNCERT1","UNCERT2"].reduce((n,id)=>n+(engine.getState(id).participants?.length||0),0),3);
});
