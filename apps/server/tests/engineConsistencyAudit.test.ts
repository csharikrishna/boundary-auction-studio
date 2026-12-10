import assert from "node:assert/strict";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import type { AuctionSnapshot, Player } from "../src/types.js";

function makePlayer(index: number, basePrice = 100, isOverseas = false): Player {
  return {
    id: `p-${index}`,
    auctionIndex: index,
    name: `Player ${index}`,
    role: index % 2 === 0 ? "Batsman" : "Bowler",
    country: isOverseas ? "AUS" : "IND",
    isOverseas,
    isCapped: true,
    basePrice,
    set: "Marquee",
  };
}

function makeSnapshot(count = 12): AuctionSnapshot {
  return {
    generatedAt: new Date().toISOString(),
    sourceWorkbook: "test",
    counts: { teams: 10, totalPlayers: count, soldPlayers: 0, unsoldPlayers: 0, notReachedPlayers: count, processedPlayers: 0 },
    teams: [],
    players: Array.from({ length: count }, (_, idx) => makePlayer(idx + 1)),
    purchases: [],
    unsoldPlayers: [],
    notReachedPlayers: [],
  };
}

test("isTestRoom handles mixed-case and whitespace room IDs", () => {
  const engine = new AuctionEngine(makeSnapshot());
  assert.equal(engine.isTestRoom("test"), true);
  assert.equal(engine.isTestRoom(" TEST "), true);
  assert.equal(engine.isTestRoom("STARTER"), false);
});

test("staged bid and trade mutations reject stale expectations and roll back cleanly on failure", () => {
  const engine = new AuctionEngine(makeSnapshot());
  engine.createRoom("ROOM01", {
    bidTimerSeconds: 10,
    startingPurseLakh: 500,
    bidIncrementLakh: 20,
    maxSquadSize: 15,
    maxOverseasPlayers: 4,
    auctionMode: "mega",
    bidIncrementMode: "fixed",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
  });
  engine.joinRoom("ROOM01", { participantId: "p-mi", managerName: "Host MI", teamCode: "MI" });
  engine.joinRoom("ROOM01", { participantId: "p-csk", managerName: "Guest CSK", teamCode: "CSK" });
  engine.start("ROOM01", "p-mi");

  const startVersion = engine.getRoomVersion("ROOM01");
  const activePlayer = engine.getState("ROOM01").currentAuction!.player;

  // Stale bid price must fail and leave room version unchanged
  assert.throws(() => {
    const prepared = engine.prepareBidMutation("ROOM01", () => {
      engine.bidRealtime("ROOM01", "MI", "p-mi", { playerId: activePlayer.id, amountLakh: activePlayer.basePrice + 20 });
    });
    engine.commitPreparedBid(prepared);
  }, /price changed|Review the current bid/i);
  assert.equal(engine.getRoomVersion("ROOM01"), startVersion);

  // Valid bid commits and conserves purse until lot settlement
  const bidPrepared = engine.prepareBidMutation("ROOM01", () => {
    engine.bidRealtime("ROOM01", "MI", "p-mi", { playerId: activePlayer.id, amountLakh: activePlayer.basePrice });
  });
  engine.commitPreparedBid(bidPrepared);
  assert.equal(engine.getRoomVersion("ROOM01"), startVersion + 1);

  // Finalize lot into CSK/MI ownership, then verify integer lakh conservation across cash transfer
  engine.bid("ROOM01", "CSK", "p-csk", { playerId: activePlayer.id, amountLakh: activePlayer.basePrice + 20 });
  const beforeFinalize = engine.getState("ROOM01");
  const miPurseBefore = beforeFinalize.teams.find((t) => t.code === "MI")!.purseLakh;
  const cskPurseBefore = beforeFinalize.teams.find((t) => t.code === "CSK")!.purseLakh;

  // Force finalize via tick after deadline
  const snap = engine.exportRoomSnapshot("ROOM01")!;
  snap.state.currentAuction!.deadlineAt = Date.now() - 1000;
  engine.replaceRoomSnapshot({ ...snap, state: { ...snap.state, version: (snap.state.version || 0) + 1 } });
  engine.tickRoom("ROOM01", Date.now());

  const afterLot = engine.getState("ROOM01");
  const cskAfterLot = afterLot.teams.find((t) => t.code === "CSK")!;
  assert.equal(cskAfterLot.purseLakh, cskPurseBefore - (activePlayer.basePrice + 20));
  assert.equal(cskAfterLot.squad.length, 1);

  // List and complete two-party cash trade, checking integer lakh conservation
  const listed = engine.listPlayerForTrade("ROOM01", {
    sellerTeamCode: "CSK",
    playerId: activePlayer.id,
    askingPriceLakh: 200,
    participantId: "p-csk",
  });
  const listing = listed.transfers![0]!;
  const agreed = engine.buyTradeListingDirect("ROOM01", {
    listingId: listing.id,
    buyerTeamCode: "MI",
    participantId: "p-mi",
    expectedPriceLakh: 200,
    expectedRevision: listing.revision,
  });
  const agreement = agreed.transfers![0]!.agreement!;
  engine.respondToTradeOffer("ROOM01", {
    listingId: listing.id,
    offerId: agreement.id,
    actorTeamCode: "CSK",
    action: "confirm",
    expectedPriceLakh: 200,
    expectedRevision: agreement.id,
    participantId: "p-csk",
  });
  const settled = engine.respondToTradeOffer("ROOM01", {
    listingId: listing.id,
    offerId: agreement.id,
    actorTeamCode: "MI",
    action: "confirm",
    expectedPriceLakh: 200,
    expectedRevision: agreement.id,
    participantId: "p-mi",
  });

  const miFinal = settled.teams.find((t) => t.code === "MI")!;
  const cskFinal = settled.teams.find((t) => t.code === "CSK")!;
  assert.equal(miFinal.purseLakh, miPurseBefore - 200);
  assert.equal(cskFinal.purseLakh, cskPurseBefore - (activePlayer.basePrice + 20) + 200);
  assert.equal(miFinal.purseLakh + cskFinal.purseLakh, miPurseBefore + cskPurseBefore - (activePlayer.basePrice + 20));
});

test("events endpoint enforces active seat membership and sanitizes afterVersion, and unlock enforces per-room rate limit", async () => {
  const express = (await import("express")).default;
  const { registerRoomRoutes } = await import("../src/http/roomRoutes.js");
  const { issueParticipantCredential } = await import("../src/infra/participantSession.js");
  const { createCacheClient } = await import("../src/infra/redisCache.js");
  const engine = new AuctionEngine(makeSnapshot());
  engine.createRoom("EVT001", {
    bidTimerSeconds: 10,
    startingPurseLakh: 5000,
    bidIncrementLakh: 20,
    maxSquadSize: 15,
    maxOverseasPlayers: 4,
    auctionMode: "mega",
    bidIncrementMode: "fixed",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
    isPrivate: true,
  });
  const pid = issueParticipantCredential("EVT001");
  engine.joinRoom("EVT001", { participantId: pid, managerName: "Host", teamCode: "MI" });

  const cache = await createCacheClient("");
  let seenAfterVersion: number | undefined;
  const app = express();
  app.use(express.json());
  registerRoomRoutes(app, {
    env: {
      port: 0,
      nodeEnv: "test",
      corsOrigin: "*",
      importAdminKey: "",
      supabaseUrl: "",
      supabaseServiceRoleKey: "",
      redisUrl: "",
      logLevel: "silent",
      enableRoomCoordinator: false,
    } as never,
    repository: { get: () => makeSnapshot() } as never,
    engine,
    cache,
    supabase: {
      enabled: true,
      health: () => ({ enabled: false }),
      loadRoomEvents: async (_roomId: string, afterVersion = 0) => {
        seenAfterVersion = afterVersion;
        return [];
      },
      reserveRoomCode: async () => true,
    } as never,
    resolvePrimary: () => null,
    restoreRoom: async () => {},
  });

  const server = app.listen(0);
  const port = (server.address() as { port: number }).port;
  try {
    // Non-member with signed credential for another room or revoked/unseated cannot read /events
    const outsiderPid = issueParticipantCredential("EVT001");
    const denied = await fetch(`http://127.0.0.1:${port}/api/rooms/EVT001/events`, {
      headers: { "x-participant-id": outsiderPid },
    });
    assert.equal(denied.status, 401);

    // Valid member with non-numeric afterVersion gets sanitized 0 (not NaN)
    const allowed = await fetch(`http://127.0.0.1:${port}/api/rooms/EVT001/events?afterVersion=notanumber`, {
      headers: { "x-participant-id": pid },
    });
    assert.equal(allowed.status, 200);
    assert.equal(seenAfterVersion, 0);

    // Per-room unlock rate limit triggers even across distinct IPs/requests
    for (let i = 0; i < 25; i++) {
      await cache.consumeRateLimit("unlock-room:EVT001", 25, 5 * 60_000);
    }
    const throttled = await fetch(`http://127.0.0.1:${port}/api/rooms/EVT001/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passcode: "wrong" }),
    });
    assert.equal(throttled.status, 429);
  } finally {
    server.close();
  }
});
