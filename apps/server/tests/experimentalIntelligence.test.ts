import test from "node:test";
import assert from "node:assert/strict";
import { AuctionEngine } from "../src/auction/engine.js";
import { DataRepository } from "../src/data/repository.js";
import { loadServerEnv } from "../src/infra/env.js";
import { PlayerIntelligenceService } from "../src/research/playerIntelligence.js";
import type { Purchase } from "../src/types.js";

test("experimental player intelligence flag is disabled by default", () => {
  const prev = process.env.ENABLE_EXPERIMENTAL_PLAYER_INTELLIGENCE;
  delete process.env.ENABLE_EXPERIMENTAL_PLAYER_INTELLIGENCE;
  const env = loadServerEnv();
  assert.equal(env.enableExperimentalPlayerIntelligence, false);
  if (prev !== undefined) process.env.ENABLE_EXPERIMENTAL_PLAYER_INTELLIGENCE = prev;
});

test("PlayerIntelligenceService loads calibrated dataset and maps canonical auction players", async () => {
  const svc = new PlayerIntelligenceService();
  const loaded = await svc.load();
  assert.equal(loaded, true);

  const summary = svc.getSummary();
  assert.ok(summary);
  assert.equal(summary.playerCount, 809);
  assert.equal(summary.mappingStats.matchedTotal, 272);

  const kohli = svc.getPlayerProfile("virat-kohli");
  const bumrah = svc.getPlayerProfile("jasprit-bumrah");
  assert.ok(kohli && bumrah);
  assert.ok(kohli.calibratedHistoricalRating > 95);
  assert.ok(bumrah.calibratedHistoricalRating > 95);

  const cmp = svc.comparePlayers("virat-kohli", "jasprit-bumrah");
  assert.ok(cmp);
  assert.ok(cmp.deltas.battingScore > 40);
  assert.ok(cmp.deltas.bowlingScore < -40);
});

test("exact constrained Best XI optimizer respects overseas cap and maximizes calibrated XI score", async () => {
  const svc = new PlayerIntelligenceService();
  await svc.load();

  const makePurchase = (
    playerId: string,
    playerName: string,
    role: string,
    isOverseas: boolean,
    priceLakh = 200,
  ): Purchase => ({
    playerId,
    playerName,
    playerIndex: 0,
    teamCode: "TST",
    priceLakh,
    role,
    country: isOverseas ? "AUS" : "IND",
    isOverseas,
    isCapped: true,
    soldAt: new Date().toISOString(),
  });

  const squad: Purchase[] = [
    makePurchase("jos-buttler", "Jos Buttler", "Wicket-Keeper", true, 1200),
    makePurchase("rishabh-pant", "Rishabh Pant", "Wicket-Keeper", false, 1400),
    makePurchase("virat-kohli", "Virat Kohli", "Batsman", false, 1500),
    makePurchase("rohit-sharma", "Rohit Sharma", "Batsman", false, 1200),
    makePurchase("suryakumar-yadav", "Suryakumar Yadav", "Batsman", false, 1300),
    makePurchase("shubman-gill", "Shubman Gill", "Batsman", false, 1100),
    makePurchase("hardik-pandya", "Hardik Pandya", "All-Rounder", false, 1200),
    makePurchase("sunil-narine", "Sunil Narine", "All-Rounder", true, 1200),
    makePurchase("rashid-khan", "Rashid Khan", "All-Rounder", true, 1400),
    makePurchase("andre-russell", "Andre Russell", "All-Rounder", true, 1100),
    makePurchase("trent-boult", "Trent Boult", "Bowler", true, 900),
    makePurchase("jasprit-bumrah", "Jasprit Bumrah", "Bowler", false, 1600),
    makePurchase("yuzvendra-chahal", "Yuzvendra Chahal", "Bowler", false, 1000),
    makePurchase("bhuvneshwar-kumar", "Bhuvneshwar Kumar", "Bowler", false, 800),
  ];

  const evalResult = svc.evaluateSquad(squad, 4);
  assert.equal(evalResult.bestXI.length, 11);
  assert.ok(evalResult.bestXI.filter((p) => p.isOverseas).length <= 4);
  assert.ok(evalResult.xiAverageRating > 90);
});

test("chat publish does not needlessly bump poolVersion while player pool query stays accurate", async () => {
  const repo = new DataRepository();
  const snapshot = await repo.load();
  const engine = new AuctionEngine(snapshot);
  const created = engine.createRoom("OPT1", {
    bidTimerSeconds: 15,
    startingPurseLakh: 12000,
    bidIncrementLakh: 25,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
  });
  const roomId = created.roomId;
  const hostId = "host-opt-1";
  engine.joinRoom(roomId, { participantId: hostId, managerName: "Host", teamCode: "CSK" });

  const initialState = engine.getState(roomId);
  const v0 = initialState.poolVersion || 1;
  engine.postChat(roomId, hostId, "hello world");
  const afterChat = engine.getState(roomId);
  assert.equal(afterChat.poolVersion, v0);

  const poolRes = engine.getPool(roomId, { status: "pending", category: "batsman", limit: 10, offset: 0 });
  assert.ok(poolRes.counts.all === snapshot.players.length);
  assert.ok(poolRes.items.length <= 10);
});
