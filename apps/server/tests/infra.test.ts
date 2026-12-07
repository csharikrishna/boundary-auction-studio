import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { isSafeWebhookUrl } from "../src/auction/rules.js";
import { buildCorsOriginChecker, type ServerEnv } from "../src/infra/env.js";
import { createCacheClient } from "../src/infra/redisCache.js";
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
  engineB.hydrateRoomSnapshot(exported);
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
