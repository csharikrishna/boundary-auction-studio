import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { isSafeWebhookUrl } from "../src/auction/rules.js";
import { buildCorsOriginChecker, type ServerEnv } from "../src/infra/env.js";
import { createCacheClient } from "../src/infra/redisCache.js";
import { RoomCoordinator } from "../src/infra/roomCoordinator.js";
import { createSupabaseStore } from "../src/infra/supabaseStore.js";
import type { AuctionSnapshot } from "../src/types.js";

const snapshot = JSON.parse(
  await readFile(new URL("../../../data/auction-snapshot.json", import.meta.url), "utf8"),
) as AuctionSnapshot;

test("in-memory cache fallback stores, retrieves, expires, and invalidates JSON keys cleanly", async () => {
  const cache = await createCacheClient("");
  assert.equal(cache.mode, "memory");
  assert.equal(cache.isConnected(), true);
  await cache.setJson("boundary:test", { ok: true, count: 3 }, 60);
  assert.deepEqual(await cache.getJson("boundary:test"), { ok: true, count: 3 });
  await cache.del("boundary:test");
  assert.equal(await cache.getJson("boundary:test"), null);
  await cache.close();
});

test("CORS origin checker permits configured frontend origins and optional Vercel preview URLs", () => {
  const env: ServerEnv = {
    port: 4000,
    nodeEnv: "production",
    frontendOrigins: ["https://boundary.example.com"],
    corsAllowVercelPreviews: true,
    importAdminKey: "secret",
    redisUrl: "",
    supabaseUrl: "",
    supabaseServiceKey: "",
    cdnBaseUrl: "",
  };
  const checker = buildCorsOriginChecker(env);
  assert.equal(typeof checker, "function");
  if (typeof checker !== "function") return;

  let allowed = false;
  checker("https://boundary.example.com", (_err, ok) => { allowed = Boolean(ok); });
  assert.equal(allowed, true);

  let previewAllowed = false;
  checker("https://boundary-auction-studio-abc123.vercel.app", (_err, ok) => { previewAllowed = Boolean(ok); });
  assert.equal(previewAllowed, true);

  let alienVercelRejected: Error | null = null;
  checker("https://evil-attacker.vercel.app", (err) => { alienVercelRejected = err; });
  assert.ok(alienVercelRejected instanceof Error);

  let rejectedErr: Error | null = null;
  checker("https://evil.example.net", (err) => { rejectedErr = err; });
  assert.ok(rejectedErr instanceof Error);

  assert.equal(isSafeWebhookUrl("https://discord.com/api/webhooks/123"), true);
  assert.equal(isSafeWebhookUrl("https://0.0.0.0/hook"), false);
  assert.equal(isSafeWebhookUrl("https://[::ffff:127.0.0.1]/hook"), false);
  assert.equal(isSafeWebhookUrl("https://100.64.0.1/hook"), false);
  assert.equal(isSafeWebhookUrl("https://metadata.google.internal/computeMetadata"), false);
  assert.equal(isSafeWebhookUrl("https://user:pass@discord.com/hook"), false);
});

test("Supabase store disables cleanly when credentials are unset and engine restores room snapshots", async () => {
  const store = createSupabaseStore("", "");
  assert.equal(store.enabled, false);
  assert.equal(await store.loadRoomSnapshot("ROOM1"), null);

  const engineA = new AuctionEngine(snapshot);
  engineA.createRoom("COLD1", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 25,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
  });
  engineA.joinRoom("COLD1", { participantId: "p1", managerName: "Host", teamCode: "CSK" });
  engineA.start("COLD1", SYSTEM_ACTOR);
  engineA.bid("COLD1", "CSK", SYSTEM_ACTOR);

  const exported = engineA.exportRoomSnapshot("COLD1");
  assert.ok(exported);

  const engineB = new AuctionEngine(snapshot);
  assert.equal(engineB.hasRoom("COLD1"), false);
  const candidate = engineB.prepareRecoverySnapshot(exported, [], true);
  assert.equal(candidate.state.version, (exported.state.version ?? 0) + 1);
  assert.equal(engineB.hasRoom("COLD1"), false);
  engineB.hydrateRoomSnapshot(candidate);
  assert.equal(engineB.hasRoom("COLD1"), true);
  const restored = engineB.getState("COLD1");
  assert.equal(restored.currentAuction?.highestTeamCode, "CSK");
  assert.equal(restored.teams.find((t) => t.code === "CSK")?.ownerName, "Host");
  assert.equal(restored.participants?.every((p) => p.connected === false), true);
});

test("idle rooms with no movement evict after 10 minutes and empty active rooms auto-pause", () => {
  const engine = new AuctionEngine(snapshot);

  engine.createRoom("GHOST1", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 25,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
  });
  engine.createRoom("AWAY01", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 25,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: true,
  });
  engine.joinRoom("AWAY01", { participantId: "p1", managerName: "Host", teamCode: "CSK" });
  engine.start("AWAY01", SYSTEM_ACTOR);
  engine.setParticipantConnection("AWAY01", "p1", false);

  const tPlus40s = Date.now() + 40_000;
  engine.sweepIdleRooms(tPlus40s);
  assert.equal(engine.getState("AWAY01").paused, true);
  assert.equal(engine.hasRoom("GHOST1"), true);

  const tPlus11m = Date.now() + 11 * 60_000;
  const evicted = engine.sweepIdleRooms(tPlus11m);
  assert.equal(evicted.includes("GHOST1"), true);
  assert.equal(evicted.includes("AWAY01"), true);
  assert.equal(engine.hasRoom("GHOST1"), false);
  assert.equal(engine.hasRoom("AWAY01"), false);
  assert.equal(engine.hasRoom("STARTER"), true);
});

test("engine enforces host-only actions, team bid ownership, seat ID masking, and capped pool pages", () => {
  const engine = new AuctionEngine(snapshot);
  engine.createRoom("SEC001", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 25,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "mega",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
  });

  engine.joinRoom("SEC001", { participantId: "secret-host-uuid", managerName: "HostMgr", teamCode: "CSK" });
  const publicState = engine.joinRoom("SEC001", { participantId: "secret-guest-uuid", managerName: "GuestMgr", teamCode: "MI" });

  // Raw UUIDs are never leaked in room state broadcasts
  assert.notEqual(publicState.hostParticipantId, "secret-host-uuid");
  assert.ok(publicState.hostParticipantId?.startsWith("seat_"));
  assert.equal(publicState.participants?.some((p) => p.id === "secret-host-uuid"), false);
  assert.ok(publicState.viewerSeatId?.startsWith("seat_"));
  assert.notEqual(publicState.viewerSeatId, publicState.hostParticipantId);

  // Guest / empty actor cannot invoke host actions
  assert.throws(() => engine.start("SEC001", "secret-guest-uuid"), /Only the room host/);
  assert.throws(() => engine.start("SEC001", ""), /Only the room host/);
  assert.throws(() => engine.addExpansionTeam("SEC001", { code: "GL", name: "Gujarat Lions", participantId: "secret-guest-uuid" }), /Only the room host/);

  // Host starts cleanly
  engine.start("SEC001", "secret-host-uuid");
  assert.throws(() => engine.pause("SEC001", "secret-guest-uuid"), /Only the room host/);
  assert.throws(() => engine.endAuction("SEC001", "secret-guest-uuid"), /Only the room host/);

  // Players cannot bid for another team or an unclaimed franchise
  assert.throws(() => engine.bid("SEC001", "CSK", "secret-guest-uuid"), /Only Chennai Super Kings/);
  assert.throws(() => engine.bid("SEC001", "RCB", "secret-guest-uuid"), /Claim RCB/);
  assert.throws(() => engine.bid("SEC001", "MI", ""), /Only Mumbai Indians/);

  // Legitimate bid succeeds
  const afterBid = engine.bid("SEC001", "MI", "secret-guest-uuid");
  assert.equal(afterBid.currentAuction?.highestTeamCode, "MI");

  // Pool endpoint caps at 24 rows and strips CSV historical prices
  const pool = engine.getPool("SEC001", { status: "all", limit: 500, offset: 0 });
  assert.equal(pool.items.length, 24);
  assert.equal(pool.items[0].lastAuctionPriceLakh, undefined);
});

test("memory rate limiter has a fixed window and isolates keys",async()=>{
  const cache=await createCacheClient("");
  assert.equal(await cache.consumeRateLimit("a",2,10000),true);
  assert.equal(await cache.consumeRateLimit("a",2,10000),true);
  assert.equal(await cache.consumeRateLimit("a",2,10000),false);
  assert.equal(await cache.consumeRateLimit("b",2,10000),true);
  await cache.close();
});

test("byte-budgeted disposable cache preserves authoritative memory-mode room snapshots", async () => {
  const previous = process.env.LOCAL_CACHE_MAX_BYTES;
  process.env.LOCAL_CACHE_MAX_BYTES = "1024";
  const cache = await createCacheClient("");
  try {
    await cache.setJson("boundary:room:KEEP", { value: "x".repeat(2048) });
    await cache.setJson("one", { value: "a".repeat(200) });
    await cache.setJson("two", { value: "b".repeat(200) });
    assert.equal(await cache.getJson("one"), null);
    assert.ok(await cache.getJson("two"));
    assert.ok(await cache.getJson("boundary:room:KEEP"));
    await cache.setJson("oversized", { value: "x".repeat(1000) });
    assert.equal(await cache.getJson("oversized"), null);
    assert.ok(await cache.getJson("two"));
  } finally {
    await cache.close();
    if (previous === undefined) delete process.env.LOCAL_CACHE_MAX_BYTES;
    else process.env.LOCAL_CACHE_MAX_BYTES = previous;
  }
});

test("staged bid does not change authoritative state or emit until commit", () => {
  const engine = new AuctionEngine(snapshot);
  engine.createRoom("STAGE1", { bidTimerSeconds: 10, startingPurseLakh: 12000,
    bidIncrementLakh: 25, maxSquadSize: 25, maxOverseasPlayers: 8, auctionMode: "quick",
    bidIncrementMode: "ipl", autoAdvanceSeconds: 0, aiBotsEnabled: false });
  engine.joinRoom("STAGE1", { participantId: "host", managerName: "Host", teamCode: "CSK" });
  engine.start("STAGE1", SYSTEM_ACTOR);
  const before = engine.getRoomVersion("STAGE1");
  let ticks = 0, audits = 0;
  engine.on("bidTick", () => ticks++);
  engine.on("auditEvent", (event) => { if (event.eventType === "BID_PLACED") audits++; });
  const lot = engine.getState("STAGE1").currentAuction!;
  const prepared = engine.prepareBidMutation("STAGE1", () => engine.bidRealtime("STAGE1", "CSK", "host", { playerId: lot.player.id, amountLakh: lot.nextBidLakh! }));
  assert.equal(engine.getRoomVersion("STAGE1"), before);
  assert.equal(engine.getState("STAGE1").currentAuction?.highestTeamCode, null);
  assert.equal(ticks, 0);
  assert.equal(audits, 0);
  engine.commitPreparedBid(prepared);
  assert.equal(engine.getRoomVersion("STAGE1"), before + 1);
  assert.equal(engine.getState("STAGE1").currentAuction?.highestTeamCode, "CSK");
  assert.equal(ticks, 1);
  assert.equal(audits, 1);
  assert.throws(() => engine.commitPreparedBid(prepared), /Room changed/);
});

test("coordinated general mutations isolate uncommitted state, roll back on Redis failure, and postChat skips full update", async () => {
  const engine = new AuctionEngine(snapshot);
  const cache = await createCacheClient("");
  const supabase = createSupabaseStore("", "");
  let failCommit = false;
  cache.commitRoomSnapshot = async (_key, _lockKey, _owner, value, ttl) => {
    if (failCommit) return false;
    await cache.setJson(_key, value, ttl);
    return true;
  };
  const coordinator = new RoomCoordinator({ engine, cache, supabase });
  let updates = 0, chats = 0, persists = 0;
  engine.on("update", () => updates++);
  engine.on("chat", () => chats++);
  engine.on("persist", (_id, _snap, sharedCommitted) => { if (sharedCommitted) persists++; });

  try {
    failCommit = true;
    await assert.rejects(
      () => coordinator.withRoomMutation("FAIL01", () => engine.createRoom("FAIL01", {
        bidTimerSeconds: 10, startingPurseLakh: 12000, bidIncrementLakh: 25,
        maxSquadSize: 25, maxOverseasPlayers: 8, auctionMode: "quick",
        bidIncrementMode: "ipl", autoAdvanceSeconds: 0, aiBotsEnabled: false,
      }), { skipPreRead: true }),
      /Shared state confirmation failed/,
    );
    assert.equal(engine.hasRoom("FAIL01"), false);
    assert.equal(updates, 0);
    assert.equal(persists, 0);

    failCommit = false;
    await coordinator.withRoomMutation("GEN01", () => {
      engine.createRoom("GEN01", {
        bidTimerSeconds: 10, startingPurseLakh: 12000, bidIncrementLakh: 25,
        maxSquadSize: 25, maxOverseasPlayers: 8, auctionMode: "quick",
        bidIncrementMode: "ipl", autoAdvanceSeconds: 0, aiBotsEnabled: false,
      });
      return engine.joinRoom("GEN01", { participantId: "host", managerName: "Host", teamCode: "CSK" });
    }, { skipPreRead: true });
    assert.equal(engine.hasRoom("GEN01"), true);
    assert.equal(persists, 1);

    const beforeStartVersion = engine.getRoomVersion("GEN01");
    const updatesBeforeFail = updates;
    failCommit = true;
    await assert.rejects(
      () => coordinator.withRoomMutation("GEN01", () => engine.start("GEN01", "host")),
      /Shared state confirmation failed/,
    );
    assert.equal(engine.getRoomVersion("GEN01"), beforeStartVersion);
    assert.equal(engine.getState("GEN01").status, "waiting");
    assert.equal(updates, updatesBeforeFail);

    failCommit = false;
    await coordinator.withRoomMutation("GEN01", () => engine.start("GEN01", "host"));
    assert.equal(engine.getState("GEN01").status, "active");

    const updatesBeforeChat = updates;
    await coordinator.withRoomMutation("GEN01", () => engine.postChat("GEN01", "host", "Good luck!"));
    assert.equal(chats, 1);
    assert.equal(updates, updatesBeforeChat);

    const lotDeltas: Array<{ version: number; soldPurchase?: { teamCode: string; purchase: { playerId: string } } }> = [];
    const presenceDeltas: Array<{ version: number; participants: Array<{ id: string; connected?: boolean }>; hostParticipantId: string | null }> = [];
    engine.on("lotDelta", (_id, d) => lotDeltas.push(d));
    engine.on("presence", (_id, d) => presenceDeltas.push(d));

    await coordinator.withRoomMutation("GEN01", () => engine.setParticipantConnection("GEN01", "host", false));
    assert.equal(presenceDeltas.length, 1);
    assert.ok(presenceDeltas[0].participants.every((p) => p.id.startsWith("seat_")));
    assert.ok(presenceDeltas[0].hostParticipantId?.startsWith("seat_"));
    assert.equal(presenceDeltas[0].participants[0].connected, false);
    await coordinator.withRoomMutation("GEN01", () => engine.setParticipantConnection("GEN01", "host", true));
    assert.equal(presenceDeltas.length, 2);
    assert.equal(presenceDeltas[1].participants[0].connected, true);

    const cur = engine.getState("GEN01").currentAuction!;
    await coordinator.withRoomMutation("GEN01", () => engine.bidRealtime("GEN01", "CSK", "host", { playerId: cur.player.id, amountLakh: cur.nextBidLakh! }), { bid: true });
    await coordinator.withRoomMutation("GEN01", () => engine.tickRoom("GEN01", Date.now() + 60_000));
    assert.equal(lotDeltas.length, 1);
    assert.equal(lotDeltas[0].soldPurchase?.teamCode, "CSK");
    assert.equal(lotDeltas[0].soldPurchase?.purchase.playerId, cur.player.id);
    assert.ok(Buffer.byteLength(JSON.stringify(lotDeltas[0])) < Buffer.byteLength(JSON.stringify(engine.getState("GEN01"))) / 3);
    assert.equal(updates, updatesBeforeChat);

    // Compact transport snapshot omits default queue and reconstructs identically on restore
    const transportSnap = engine.exportRoomSnapshot("GEN01", { omitDefaultQueue: true })!;
    const fullSnap = engine.exportRoomSnapshot("GEN01")!;
    assert.equal(transportSnap.queue, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(transportSnap)) < Buffer.byteLength(JSON.stringify(fullSnap)));
    const restored = new AuctionEngine(snapshot);
    restored.hydrateRoomSnapshot(transportSnap);
    assert.deepEqual(restored.exportRoomSnapshot("GEN01")!.queue, fullSnap.queue);
  } finally {
    await coordinator.close();
    await cache.close();
  }
});

test("room audit backpressure keeps other rooms moving and preserves per-room FIFO", async () => {
  const { RoomAuditQueue } = await import("../src/infra/auditQueue.js");
  const q = new RoomAuditQueue<{roomId:string;seq:number}>(()=>100);
  q.push({roomId:"A",seq:1}); q.push({roomId:"A",seq:2}); q.push({roomId:"B",seq:1});
  assert.equal(q.next(100,32,1000)?.id,"A");
  q.fail("A",100);
  const healthy=q.next(100,32,1000)!;
  assert.equal(healthy.id,"B"); q.acknowledge("B",1);
  assert.equal(q.next(100,32,1000),null);
  assert.equal(q.roomUsage("A").bytes,200);
  const retry=q.next(1200,32,1000)!;
  assert.deepEqual(retry.entries.map(e=>e.seq),[1,2]);
  q.acknowledge("A",2);
  assert.equal(q.length,0); assert.equal(q.bytes,0);
});

test("redis-configured cache fails closed on locks, quotas, revocations, tombstones, and presence when disconnected", async () => {
  const cache = await createCacheClient("redis://127.0.0.1:1");
  const engine = new AuctionEngine(snapshot);
  const supabase = createSupabaseStore("", "");
  const coordinator = new RoomCoordinator({ engine, cache, supabase });
  try {
    assert.equal(cache.mode, "redis");
    assert.equal(cache.isConnected(), false);
    assert.equal(await cache.ping(), false);
    assert.equal(await cache.acquireLock("boundary:lock:DISC", "owner-1", 5000), false);
    assert.equal(await cache.acquireOrRenewLease("boundary:ticklease:DISC", "owner-1", 5000), false);
    assert.equal(await cache.consumeSharedQuota!("voice:quota:DISC", 10, 60_000), false);
    assert.equal(await cache.commitRoomSnapshot!("boundary:room:DISC", "boundary:lock:DISC", "owner-1", { state: { version: 1 } }, 60), false);

    await assert.rejects(() => cache.getSharedJson!("boundary:room:DISC"), /Shared Redis unavailable/);
    await assert.rejects(() => cache.markRevoked("tok_disc", 60), /Shared revocation storage unavailable/);
    assert.equal(await cache.isRevoked("tok_disc"), true);
    await assert.rejects(() => cache.isRevoked("tok_disc_unknown"), /Shared revocation storage unavailable/);
    await assert.rejects(() => cache.readRevocationStatus!("tok_disc_unknown"), /Shared revocation storage unavailable/);
    await assert.rejects(() => cache.markRoomDisbanded!("DISC", 60), /Shared room tombstone storage unavailable/);
    await assert.rejects(() => cache.isRoomDisbanded!("DISC"), /Shared room tombstone storage unavailable/);
    await assert.rejects(() => cache.renewPresenceLease!("DISC", "p1", "sock1", "w1", 5000), /Shared presence storage unavailable/);
    await assert.rejects(() => cache.releasePresenceLease!("DISC", "p1", "sock1", "w1"), /Shared presence storage unavailable/);
    await assert.rejects(() => cache.countActivePresence!("DISC", "p1"), /Shared presence storage unavailable/);
    await assert.rejects(
      () => coordinator.withRoomMutation("DISC", () => {}),
      /Shared coordination unavailable/,
    );
    await assert.rejects(
      () => cache.readRoomForMutationChecked!("DISC", 0),
      /Shared coordination unavailable/,
    );
  } finally {
    await coordinator.close();
    await cache.close();
  }
});

test("readRoomForMutationChecked avoids parsing unchanged memory snapshots and enforces tombstones, pending barriers, and expiry", async () => {
  const cache = await createCacheClient("");
  try {
    await cache.setJson("boundary:room:CHK1", { state: { version: 3, status: "active" } }, 60);
    assert.deepEqual(await cache.readRoomForMutationChecked!("chk1", 3), { pending: null, snapshot: null });
    assert.deepEqual(await cache.readRoomForMutationChecked!("chk1", 2), { pending: null, snapshot: { state: { version: 3, status: "active" } } });

    // Missing/malformed version metadata falls back safely to parsing.
    await cache.setJson("boundary:room:CHK2", { state: { status: "active" } }, 60);
    assert.deepEqual(await cache.readRoomForMutationChecked!("CHK2", 99), { pending: null, snapshot: { state: { status: "active" } } });

    // Pending trade barrier takes precedence over snapshot.
    assert.equal(await cache.acquireLock("boundary:lock:CHK1", "own-1", 5000), true);
    assert.equal(await cache.markPendingTrade!("CHK1", "boundary:lock:CHK1", "own-1", { kind: "trade", version: 4 }), true);
    assert.deepEqual(await cache.readRoomForMutationChecked!("CHK1", 0), { pending: { kind: "trade", version: 4 }, snapshot: null });

    // Disbanded tombstone takes precedence over everything.
    await cache.markRoomDisbanded!("CHK1", 60);
    assert.deepEqual(await cache.readRoomForMutationChecked!("CHK1", 0), { pending: null, snapshot: null, disbanded: true });
  } finally {
    await cache.close();
  }
});

test("local fanout optimization never suppresses another subscriber or an unknown handler", async () => {
  const cache=await createCacheClient("");
  const own=()=>{}, peer=()=>{};
  try {
    assert.equal(cache.hasOtherLocalSubscribers!("channel",own),true);
    const off=await cache.subscribe("channel",own);
    assert.equal(cache.hasOtherLocalSubscribers!("channel",own),false);
    assert.equal(cache.hasOtherLocalSubscribers!("channel",peer),true);
    const offPeer=await cache.subscribe("channel",peer);
    assert.equal(cache.hasOtherLocalSubscribers!("channel",own),true);
    await offPeer(); assert.equal(cache.hasOtherLocalSubscribers!("channel",own),false);
    await off(); assert.equal(cache.hasOtherLocalSubscribers!("channel",own),true);
  } finally {await cache.close();}
});
