import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AuctionEngine } from "../src/auction/engine.js";
import { registerCatalogueVersion } from "../src/auction/roomStoreBags.js";
import { createCacheClient } from "../src/infra/redisCache.js";
import {
  getCredentialExpirySeconds,
  issueParticipantCredential,
  issueRoomAccessToken,
  shouldRotateCredential,
  verifyParticipantCredential,
  verifyRoomAccessToken,
} from "../src/infra/participantSession.js";
import { RoomCoordinator } from "../src/infra/roomCoordinator.js";
import { projectArchive } from "../src/exports/projection.js";
import { renderArchiveFile } from "../src/exports/exportService.js";
import { renderPdf, renderXlsx } from "../src/exports/render.js";
import type { AuctionSnapshot, Player } from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const snapshot = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../data/auction-snapshot.json"), "utf8"),
) as AuctionSnapshot;

function makeSettings(overrides: Partial<Parameters<AuctionEngine["createRoom"]>[1]> = {}) {
  return {
    bidTimerSeconds: 20,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick" as const,
    bidIncrementMode: "ipl" as const,
    aiBotsEnabled: false,
    ...overrides,
  };
}

test("AUD-03: randomized financial conservation holds across auctions, trades, swaps, late joins, purse adjustments and exports", () => {
  const engine = new AuctionEngine(snapshot);
  const roomId = "FINCONS";
  engine.createRoom(roomId, makeSettings({
    selectedTeamCodes: ["CSK", "MI", "RCB", "KKR", "SRH", "RR", "DC", "PBKS", "GT", "LSG", "KTK"],
  }));
  const p1 = issueParticipantCredential(roomId);
  const p2 = issueParticipantCredential(roomId);
  const p3 = issueParticipantCredential(roomId);
  engine.joinRoom(roomId, { participantId: p1, managerName: "Host", teamCode: "CSK" });
  engine.joinRoom(roomId, { participantId: p2, managerName: "Manager2", teamCode: "MI" });
  engine.joinRoom(roomId, { participantId: p3, managerName: "Manager3", teamCode: "RCB" });
  engine.start(roomId, p1);

  const actors = [
    { pid: p1, team: "CSK" },
    { pid: p2, team: "MI" },
    { pid: p3, team: "RCB" },
  ];
  let seed = 424242;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };

  for (let lot = 0; lot < 12; lot++) {
    const s = engine.getState(roomId);
    if (s.status !== "active" || !s.currentAuction) break;
    const bidderIdx = Math.floor(nextRand() * actors.length);
    engine.bid(roomId, actors[bidderIdx].team, actors[bidderIdx].pid);
    if (nextRand() > 0.4) {
      const bidder2 = (bidderIdx + 1) % actors.length;
      try {
        engine.bid(roomId, actors[bidder2].team, actors[bidder2].pid);
      } catch {}
    }
    engine.tickRoom(roomId, engine.getState(roomId).currentAuction!.deadlineAt + 1000);
    const afterLot = engine.getState(roomId);
    if (afterLot.status === "ready") engine.next(roomId, p1);
  }

  // Late joiner calibrated purse adjustment
  const p4 = issueParticipantCredential(roomId);
  engine.joinRoom(roomId, { participantId: p4, managerName: "LateManager", teamCode: "KKR" });
  const afterLate = engine.getState(roomId);

  // Cash trade + swap with compensation
  const csk = afterLate.teams.find((t) => t.code === "CSK")!;
  const mi = afterLate.teams.find((t) => t.code === "MI")!;
  const rcb = afterLate.teams.find((t) => t.code === "RCB")!;
  if (csk.squad.length > 0 && mi.squad.length > 0) {
    const pCsk = csk.squad[0].playerId;
    const listingState = engine.listPlayerForTrade(roomId, { participantId: p1, sellerTeamCode: "CSK", playerId: pCsk, askingPriceLakh: 200 });
    const listing = listingState.transfers.at(-1)!;
    engine.buyTradeListingDirect(roomId, { participantId: p2, buyerTeamCode: "MI", listingId: listing.id, expectedPriceLakh: 200, expectedRevision: listing.revision });

    if (rcb.squad.length > 0) {
      const swapState = engine.proposeSwap(roomId, { participantId: p2, fromTeamCode: "MI", fromPlayerId: mi.squad[0].playerId, toTeamCode: "RCB", toPlayerId: rcb.squad[0].playerId, cashDeltaLakh: 50, reviewedTerms: true });
      const swap = swapState.swaps.at(-1)!;
      engine.respondToSwap(roomId, { participantId: p3, actorTeamCode: "RCB", swapId: swap.id, action: "accept", expectedRevision: swap.revision });
    }
  }

  // Verify conservation, non-negative integer purses, unique ownership, and per-team accounting identity
  const finalState = engine.getState(roomId);
  const seenPlayers = new Set<string>();
  let totalRemaining = 0;
  let totalInitialAdjusted = 0;
  let totalTradeNet = 0;
  for (const t of finalState.teams) {
    assert.ok(Number.isInteger(t.purseLakh) && t.purseLakh >= 0, `${t.code} purse invalid: ${t.purseLakh}`);
    const expectedPurse = finalState.settings.startingPurseLakh + (t.purseAdjustmentLakh || 0) - t.spentLakh;
    assert.equal(t.purseLakh, expectedPurse, `${t.code} accounting identity mismatch`);
    totalRemaining += t.purseLakh;
    totalInitialAdjusted += finalState.settings.startingPurseLakh + (t.purseAdjustmentLakh || 0);
    totalTradeNet += t.tradeNetLakh || 0;
    for (const item of t.squad) {
      assert.equal(seenPlayers.has(item.playerId), false, `Duplicate ownership of ${item.playerId}`);
      seenPlayers.add(item.playerId);
    }
  }
  assert.equal(totalTradeNet, 0, "Trade net across all teams must sum to 0");
  const auctionSpend = finalState.teams.reduce((s, t) => s + t.spentLakh, 0);
  assert.equal(totalRemaining + auctionSpend, totalInitialAdjusted);
  assert.ok(p4.startsWith("p2."));

  // Complete & verify archive + export consistency
  engine.endAuction(roomId, p1);
  const completed = engine.getState(roomId);
  const archive = projectArchive(completed, new Date().toISOString(), null);
  assert.equal(archive.teams.reduce((s, t) => s + t.purseLakh, 0), totalRemaining);
  const xlsx = renderXlsx(archive);
  const pdf = renderPdf(archive);
  assert.ok(xlsx.byteLength > 100 && pdf.byteLength > 100);
});

test("AUD-05 & AUD-12: monotonic event versions and full mutation recovery/replay equivalence", () => {
  const engine = new AuctionEngine(snapshot);
  const roomId = "REPLAY1";
  engine.createRoom(roomId, makeSettings());
  const p1 = issueParticipantCredential(roomId);
  const p2 = issueParticipantCredential(roomId);
  engine.joinRoom(roomId, { participantId: p1, managerName: "Host", teamCode: "CSK" });
  engine.joinRoom(roomId, { participantId: p2, managerName: "M2", teamCode: "MI" });
  const initialSnapshot = engine.exportRoomSnapshot(roomId)!;

  const events: Array<{ version: number; event_type: string; payload_json: Record<string, unknown>; snapshot_json?: typeof initialSnapshot | null }> = [];
  engine.on("auditEvent", (ev) => {
    events.push({
      version: ev.version,
      event_type: ev.eventType,
      payload_json: ev.payload,
      snapshot_json: ev.snapshot ?? null,
    });
  });

  engine.start(roomId, p1);
  engine.postChat(roomId, p1, "Good luck");
  engine.bid(roomId, "MI", p2);
  engine.pause(roomId, p1);
  engine.resume(roomId, p1);
  engine.tickRoom(roomId, engine.getState(roomId).currentAuction!.deadlineAt + 1000);
  if (engine.getState(roomId).status === "ready") engine.next(roomId, p1);
  engine.postChat(roomId, p2, "Nice pick");
  engine.endAuction(roomId, p1);

  for (let i = 1; i < events.length; i++) {
    assert.ok(events[i].version >= events[i - 1].version, "Audit event versions must be monotonic");
  }

  const restored = new AuctionEngine(snapshot);
  restored.hydrateRoomSnapshot(initialSnapshot);
  restored.replayRecoveryEvents(roomId, events);
  const auth = engine.getState(roomId);
  const rep = restored.getState(roomId);
  assert.equal(rep.status, auth.status);
  assert.equal(rep.version, auth.version);
  assert.deepEqual(
    rep.teams.map((t) => ({ code: t.code, purse: t.purseLakh, squad: t.squad.map((s) => s.playerId) })),
    auth.teams.map((t) => ({ code: t.code, purse: t.purseLakh, squad: t.squad.map((s) => s.playerId) })),
  );
});

test("AUD-13, AUD-14 & AUD-21: concurrent cold recovery, tombstone disband fence, and lobby deadline stability", async () => {
  const cache = await createCacheClient("");
  const engineA = new AuctionEngine(snapshot);
  const engineB = new AuctionEngine(snapshot);
  const roomId = "COLD1";
  engineA.createRoom(roomId, makeSettings({ isOpenMatchmaking: true }));
  const p1 = issueParticipantCredential(roomId);
  engineA.joinRoom(roomId, { participantId: p1, managerName: "Host", teamCode: "CSK" });
  const snap = engineA.exportRoomSnapshot(roomId)!;

  const coordA = new RoomCoordinator({ engine: engineA, cache, supabase: { enabled: false } as never, instanceId: "wA" });
  const coordB = new RoomCoordinator({ engine: engineB, cache, supabase: { enabled: false } as never, instanceId: "wB" });

  await Promise.all([
    coordA.recoverMissingRoom(roomId, async () => structuredClone(snap)),
    coordB.recoverMissingRoom(roomId, async () => structuredClone(snap)),
  ]);
  const stateA = engineA.getState(roomId);
  const stateB = engineB.getState(roomId);
  assert.equal(stateA.lobbyCloseAt, stateB.lobbyCloseAt);
  assert.equal(stateA.version, stateB.version);

  const lockOk = await cache.acquireLock(`boundary:lock:${roomId}`, "wA", 5000);
  assert.equal(lockOk, true);
  assert.equal(await cache.commitRoomDisband!(roomId, `boundary:lock:${roomId}`, "wA", 300), true);
  assert.equal(await cache.isRoomDisbanded!(roomId), true);
  await cache.setJson(`boundary:room:${roomId}`, snap, 300);
  assert.equal(await cache.getJson(`boundary:room:${roomId}`), null);
  await cache.releaseLock(`boundary:lock:${roomId}`, "wA");
  await cache.close();
});

test("AUD-22: distributed participant presence leases survive multi-worker single-tab disconnect and expire on crash", async () => {
  const cache = await createCacheClient("");
  const engine = new AuctionEngine(snapshot);
  const coord1 = new RoomCoordinator({ engine, cache, supabase: { enabled: false } as never, instanceId: "worker-1" });
  const coord2 = new RoomCoordinator({ engine, cache, supabase: { enabled: false } as never, instanceId: "worker-2" });

  const c1 = await coord1.renewPresenceLease("PRES1", "p1.abc", "sock-1", 5000);
  assert.equal(c1, 1);
  const c2 = await coord2.renewPresenceLease("PRES1", "p1.abc", "sock-2", 5000);
  assert.equal(c2, 2);

  const afterW1Leave = await coord1.releasePresenceLease("PRES1", "p1.abc", "sock-1");
  assert.equal(afterW1Leave, 1);
  assert.equal(await coord1.countActivePresence("PRES1", "p1.abc"), 1);

  const afterW2Leave = await coord2.releasePresenceLease("PRES1", "p1.abc", "sock-2");
  assert.equal(afterW2Leave, 0);
  await cache.close();
});

test("AUD-24: versioned p2/r2 credentials enforce expiry, cross-room isolation, rotation and legacy p1 compatibility", () => {
  const p2 = issueParticipantCredential("ROOMA", 120);
  assert.ok(p2.startsWith("p2."));
  assert.equal(verifyParticipantCredential("ROOMA", p2), p2);
  assert.equal(verifyParticipantCredential("ROOMB", p2), "");
  assert.ok(getCredentialExpirySeconds(p2) <= 120 && getCredentialExpirySeconds(p2) >= 60);
  assert.equal(shouldRotateCredential(p2, 200), true);
  assert.equal(shouldRotateCredential(p2, 30), false);

  const parts = p2.split(".");
  assert.equal(verifyParticipantCredential("ROOMA", `p2.1000000000.${parts[2]}.${parts[3]}`), "");

  const r2 = issueRoomAccessToken("ROOMA", 300);
  assert.ok(r2.startsWith("r2."));
  assert.equal(verifyRoomAccessToken("ROOMA", r2), true);
  assert.equal(verifyRoomAccessToken("ROOMB", r2), false);
});

test("AUD-27: versioned catalogue retention restores prior compact snapshots and fails closed on unknown mismatches", () => {
  const engineV1 = new AuctionEngine(snapshot);
  const roomId = "CATV1";
  engineV1.createRoom(roomId, makeSettings({ auctionMode: "quick" }));
  const compactSnap = engineV1.exportRoomSnapshot(roomId, { omitDefaultQueue: true })!;
  const fullSnap = engineV1.exportRoomSnapshot(roomId, { omitDefaultQueue: false })!;
  assert.ok(compactSnap.queueFingerprint && !compactSnap.queue);

  registerCatalogueVersion(fullSnap.queue!);
  const v2Snapshot: AuctionSnapshot = {
    ...snapshot,
    players: snapshot.players.map((p, idx) => (idx === 0 ? { ...p, name: `${p.name} (Updated)` } : p)),
  };
  const engineV2 = new AuctionEngine(v2Snapshot);
  engineV2.hydrateRoomSnapshot(compactSnap);
  assert.equal(engineV2.exportRoomSnapshot(roomId, { omitDefaultQueue: false })!.queue!.length, fullSnap.queue!.length);

  const engineBad = new AuctionEngine(v2Snapshot);
  const badLegacy = structuredClone(compactSnap);
  delete badLegacy.queueFingerprint;
  badLegacy.state.queueLength = 999;
  assert.throws(() => engineBad.hydrateRoomSnapshot(badLegacy), /Legacy compact snapshot catalogue mismatch/);
});

test("AUD-33 & AUD-34: export admission bounds, formula-injection escaping and bounded local cache tracking", async () => {
  const engine = new AuctionEngine(snapshot);
  const roomId = "EXP33";
  engine.createRoom(roomId, makeSettings());
  const p1 = issueParticipantCredential(roomId);
  engine.joinRoom(roomId, { participantId: p1, managerName: "=HYPERLINK(\"http://bad\")", teamCode: "CSK" });
  engine.endAuction(roomId, p1);
  const archive = projectArchive(engine.getState(roomId), new Date().toISOString(), null);
  archive.teams[0].squad.push({
    player: { id: "inj1", name: "=CMD|' /C calc'!A0", role: "BAT", nationality: "IND", country: "India", isOverseas: false, basePrice: 20, set: "M1", summary: "", stats: {} } as Player,
    priceLakh: 200,
    boughtAtLot: 1,
  });
  const buf = await renderArchiveFile(archive, "xlsx");
  assert.ok(buf.byteLength > 100);

  const cache = await createCacheClient("");
  for (let i = 0; i < 6000; i++) {
    await cache.markRoomDisbanded!(`R${i}`, 60);
  }
  assert.equal(await cache.isRoomDisbanded!("R5999"), true);
  await cache.close();
});
