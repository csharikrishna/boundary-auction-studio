import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import type { AuctionSnapshot, RoomState } from "../src/types.js";

const snapshot = JSON.parse(
  await readFile(new URL("../../../data/auction-snapshot.json", import.meta.url), "utf8"),
) as AuctionSnapshot;

type EngineInternals = { rooms: Map<string, RoomState> };
function expireCurrentPlayer(engine: AuctionEngine, roomId: string) {
  const rooms = (engine as unknown as EngineInternals).rooms;
  const room = rooms.get(roomId.toUpperCase());
  assert.ok(room?.currentAuction, "expected a current player");
  room.currentAuction.deadlineAt = Date.now() - 1;
  engine.tick();
}

test("auction starts, increments bids and finalizes a purchase exactly once", () => {
  const engine = new AuctionEngine(snapshot);
  const started = engine.start("starter", SYSTEM_ACTOR);
  assert.equal(started.status, "active");
  assert.equal(started.currentAuction?.player.name, "Pat Cummins");
  assert.equal(started.currentAuction?.currentBidLakh, 200);

  const firstBid = engine.bid("starter", "PBKS", SYSTEM_ACTOR);
  assert.equal(firstBid.currentAuction?.currentBidLakh, 200);
  assert.equal(firstBid.currentAuction?.highestTeamCode, "PBKS");

  const secondBid = engine.bid("STARTER", "CSK", SYSTEM_ACTOR);
  assert.equal(secondBid.currentAuction?.currentBidLakh, 220);
  assert.equal(secondBid.currentAuction?.highestTeamCode, "CSK");
  assert.equal(secondBid.currentAuction?.bidCount, 2);

  expireCurrentPlayer(engine, "starter");
  const finalized = engine.getState("STARTER");
  assert.equal(finalized.status, "ready");
  assert.equal(finalized.currentAuction?.status, "sold");

  const csk = finalized.teams.find((team) => team.code === "CSK");
  const pbks = finalized.teams.find((team) => team.code === "PBKS");
  assert.equal(csk?.spentLakh, 220);
  assert.equal(csk?.purseLakh, 11780);
  assert.equal(csk?.squad.length, 1);
  assert.equal(pbks?.squad.length, 0);

  const next = engine.next("starter", SYSTEM_ACTOR);
  assert.equal(next.status, "active");
  assert.equal(next.currentPlayerIndex, 1);
});

test("an auction with no bids resolves as unsold", () => {
  const engine = new AuctionEngine(snapshot);
  engine.start("STARTER", SYSTEM_ACTOR);
  expireCurrentPlayer(engine, "STARTER");
  const result = engine.getState("STARTER");
  assert.equal(result.status, "ready");
  assert.equal(result.currentAuction?.status, "unsold");
  assert.ok(result.teams.every((team) => team.squad.length === 0));
});

test("team purse and squad limits are enforced on the server", () => {
  const engine = new AuctionEngine(snapshot);
  const internals = engine as unknown as EngineInternals;
  const room = internals.rooms.get("STARTER");
  assert.ok(room);
  room.teams.find((team) => team.code === "PBKS")!.purseLakh = 100;
  engine.start("STARTER", SYSTEM_ACTOR);
  assert.throws(() => engine.bid("STARTER", "PBKS", SYSTEM_ACTOR), /does not have enough purse/);

  const secondEngine = new AuctionEngine(snapshot);
  const secondRoom = (secondEngine as unknown as EngineInternals).rooms.get("STARTER");
  assert.ok(secondRoom);
  secondRoom.teams.find((team) => team.code === "PBKS")!.squad.push(...Array.from({ length: 25 }, (_, index) => ({
    playerIndex: 1000 + index, playerId: `test-${index}`, playerName: `Test ${index}`,
    teamName: "Punjab Kings", teamCode: "PBKS", role: "Batsman", priceLakh: 1,
    priceCrore: 0.01, basePriceLakh: 1, basePriceCrore: 0.01, bidCount: 1,
    country: "IND", isOverseas: false, isCapped: true, auctionSet: "TEST",
  })));
  secondEngine.start("STARTER", SYSTEM_ACTOR);
  assert.throws(() => secondEngine.bid("STARTER", "PBKS", SYSTEM_ACTOR), /filled its squad slots/);
});

test("getPool and finalized squads enrich players with wired primaryImage", () => {
  const engine = new AuctionEngine(snapshot, (playerId) => ({
    url: `/player-images/${playerId}/mock.webp`,
    sourceUrl: `/player-images/${playerId}/mock.webp`,
    provider: "Admin Upload",
    attribution: "Uploaded by Auction Admin",
  }));
  engine.start("STARTER", SYSTEM_ACTOR);
  const pool = engine.getPool("STARTER", { status: "all", limit: 20 });
  assert.ok(pool.items.length > 0);
  assert.equal(pool.items[0].primaryImage?.url, `/player-images/${pool.items[0].id}/mock.webp`);

  engine.bid("STARTER", "MI", SYSTEM_ACTOR);
  expireCurrentPlayer(engine, "STARTER");
  const mi = engine.getState("STARTER").teams.find((t) => t.code === "MI");
  assert.equal(mi?.squad[0]?.primaryImage?.url, `/player-images/${mi?.squad[0]?.playerId}/mock.webp`);
});

test("room owner can edit live bid timer between 5s and 60s while rivals are blocked", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", { participantId: "host-1", managerName: "HostMgr", teamCode: "CSK" });
  engine.joinRoom("STARTER", { participantId: "guest-1", managerName: "RivalMgr", teamCode: "MI" });
  engine.start("STARTER", SYSTEM_ACTOR);

  assert.throws(
    () => engine.updateSettings("STARTER", { bidTimerSeconds: 22, participantId: "guest-1" }),
    /Only the room owner/,
  );
  assert.throws(
    () => engine.updateSettings("STARTER", { bidTimerSeconds: 2, participantId: "host-1" }),
    /between 5 and 60/,
  );

  const updated = engine.updateSettings("STARTER", { bidTimerSeconds: 25, participantId: "host-1" });
  assert.equal(updated.settings.bidTimerSeconds, 25);
});

test("bid emits compact bidTick delta with monotonically incremented version", async () => {
  const engine = new AuctionEngine(snapshot);
  const fullUpdates: string[] = [];
  const bidDeltas: Array<{ version: number; bidCount: number; currentBidLakh: number }> = [];
  engine.on("update", (roomId: string) => fullUpdates.push(roomId));
  engine.on("bidTick", (_roomId: string, delta: { version: number; bidCount: number; currentBidLakh: number }) => {
    bidDeltas.push(delta);
  });

  engine.start("STARTER", SYSTEM_ACTOR);
  await new Promise((r) => setTimeout(r, 10));
  const updatesBeforeBids = fullUpdates.length;

  const afterBid = engine.bid("STARTER", "CSK", SYSTEM_ACTOR);
  assert.equal(bidDeltas.length, 1);
  assert.equal(bidDeltas[0].bidCount, 1);
  assert.equal(bidDeltas[0].currentBidLakh, afterBid.currentAuction?.currentBidLakh);
  assert.equal(bidDeltas[0].version, afterBid.version);
  assert.equal(fullUpdates.length, updatesBeforeBids);
});

test("ready-state pause prevents timer advance and explicit next until resume", () => {
  const engine = new AuctionEngine(snapshot);
  engine.start("STARTER", SYSTEM_ACTOR);
  expireCurrentPlayer(engine, "STARTER");
  const room = (engine as unknown as EngineInternals).rooms.get("STARTER")!;
  room.readyAdvanceAt = Date.now() + 1000;
  engine.pause("STARTER", SYSTEM_ACTOR);
  engine.tickRoom("STARTER", Date.now() + 10000);
  assert.equal(engine.getState("STARTER").status, "ready");
  assert.throws(() => engine.next("STARTER", SYSTEM_ACTOR), /paused/);
  engine.resume("STARTER", SYSTEM_ACTOR);
  assert.equal(engine.next("STARTER", SYSTEM_ACTOR).status, "active");
});

test("mid-lot takeover preserves the leading commitment and records purse adjustment", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", { participantId: "peer", managerName: "Peer", teamCode: "CSK" });
  engine.start("STARTER", SYSTEM_ACTOR);
  const room = (engine as unknown as EngineInternals).rooms.get("STARTER")!;
  const peer = room.teams.find(t => t.code === "CSK")!;
  peer.purseLakh = 5;
  peer.spentLakh = room.settings.startingPurseLakh - 5;
  engine.bid("STARTER", "MI", SYSTEM_ACTOR);
  const price = room.currentAuction!.currentBidLakh;
  const joined = engine.joinRoom("STARTER", { participantId: "new", managerName: "New Manager", teamCode: "MI" });
  const team = joined.teams.find(t => t.code === "MI")!;
  assert.equal(team.purseLakh, price);
  assert.equal(team.purseLakh + team.spentLakh, room.settings.startingPurseLakh + (team.purseAdjustmentLakh ?? 0));
  expireCurrentPlayer(engine, "STARTER");
  assert.equal(engine.getState("STARTER").teams.find(t => t.code === "MI")!.purseLakh, 0);
});

test("first returning manager receives host authority if previous host remains disconnected", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", { participantId: "host", managerName: "Host", teamCode: "CSK" });
  engine.joinRoom("STARTER", { participantId: "guest", managerName: "Guest", teamCode: "MI" });
  engine.setParticipantConnection("STARTER", "guest", false);
  engine.setParticipantConnection("STARTER", "host", false);
  engine.setParticipantConnection("STARTER", "guest", true);
  assert.equal(engine.getState("STARTER").hostParticipantId, engine.getSeatId("guest"));
});

test("a released empty franchise keeps its purse; reconnect grace protects an absent manager",()=>{
  const engine=new AuctionEngine(snapshot);
  engine.joinRoom("STARTER",{participantId:"host",managerName:"Host",teamCode:"CSK"});
  engine.joinRoom("STARTER",{participantId:"away",managerName:"Away",teamCode:"MI"});
  engine.start("STARTER",SYSTEM_ACTOR);
  engine.bid("STARTER","CSK",SYSTEM_ACTOR);
  expireCurrentPlayer(engine,"STARTER");
  const state=(engine as unknown as EngineInternals).rooms.get("STARTER")!;
  const target=state.participants!.find(p=>p.id==="away")!;
  const seat=engine.getSeatId("away")!;
  const before=state.teams.find(t=>t.code==="MI")!.purseLakh;
  assert.throws(()=>engine.revokeParticipant("STARTER",{targetSeatId:seat,actorParticipantId:"host",onlyAway:true}),/grace period/);
  engine.setParticipantConnection("STARTER","away",false);
  assert.throws(()=>engine.revokeParticipant("STARTER",{targetSeatId:seat,actorParticipantId:"host",onlyAway:true}),/grace period/);
  target.awaySince=Date.now()-61_000;
  engine.setParticipantConnection("STARTER","away",true);
  assert.throws(()=>engine.revokeParticipant("STARTER",{targetSeatId:seat,actorParticipantId:"host",onlyAway:true}),/grace period/);
  engine.setParticipantConnection("STARTER","away",false);
  target.awaySince=Date.now()-61_000;
  engine.revokeParticipant("STARTER",{targetSeatId:seat,actorParticipantId:"host",onlyAway:true});
  assert.equal(engine.hasParticipant("STARTER","away"),false);
  engine.joinRoom("STARTER",{participantId:"replacement",managerName:"Replacement",teamCode:"MI"});
  const after=engine.getState("STARTER","replacement");
  assert.equal(after.teams.find(t=>t.code==="MI")!.purseLakh,before);
  assert.equal(after.teams.find(t=>t.code==="MI")!.ownerParticipantId,after.viewerSeatId);
  assert.throws(()=>engine.joinRoom("STARTER",{participantId:"away",managerName:"Away",teamCode:"MI"}),/already managed/);
});
