import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { rankFranchises, selectBestPlayingXI } from "../src/auction/ranking.js";
import type { AuctionSnapshot, Franchise } from "../src/types.js";

const snapshot = JSON.parse(
  await readFile(new URL("../../../data/auction-snapshot.json", import.meta.url), "utf8"),
) as AuctionSnapshot;

test("room enforces unique manager names, team ownership, live chat, and host migration", () => {
  const engine = new AuctionEngine(snapshot);
  const created = engine.createRoom("TEST88", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 3,
    aiBotsEnabled: false,
  });
  assert.equal(created.queueLength, 75);

  const joined1 = engine.joinRoom("TEST88", { participantId: "p1", managerName: "Hari", teamCode: "PBKS" });
  assert.equal(joined1.hostParticipantId, engine.getSeatId("p1"));
  assert.notEqual(joined1.hostParticipantId, "p1");
  assert.equal(joined1.teams.find((t) => t.code === "PBKS")?.ownerName, "Hari");

  assert.throws(
    () => engine.joinRoom("TEST88", { participantId: "p2", managerName: "hari", teamCode: "MI" }),
    /already taken/,
  );
  assert.throws(
    () => engine.joinRoom("TEST88", { participantId: "p2", managerName: "Vert", teamCode: "PBKS" }),
    /already managed/,
  );

  engine.joinRoom("TEST88", { participantId: "p2", managerName: "Vert", teamCode: "GT" });
  const chatted = engine.postChat("TEST88", "p2", "Ready for the auction!");
  assert.equal(chatted.chat?.length, 1);
  assert.equal(chatted.chat?.[0].teamCode, "GT");

  // Host disconnect migrates host to Vert
  engine.setParticipantConnection("TEST88", "p1", false);
  const migrated = engine.getState("TEST88");
  assert.equal(migrated.hostParticipantId, engine.getSeatId("p2"));
  assert.ok(migrated.chat?.some((m) => m.isSystem && m.message.includes("Vert")));
});

test("IPL dynamic bid increments, pause/resume, and endAuction leaderboard ranking work", () => {
  const engine = new AuctionEngine(snapshot);
  engine.createRoom("DYN123", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
  });
  engine.joinRoom("DYN123", { participantId: "p1", managerName: "Hari", teamCode: "PBKS" });
  engine.joinRoom("DYN123", { participantId: "p2", managerName: "Vert", teamCode: "MI" });

  engine.start("DYN123", SYSTEM_ACTOR);
  const b1 = engine.bid("DYN123", "PBKS", SYSTEM_ACTOR); // 200L (2 Cr)
  assert.equal(b1.currentAuction?.currentBidLakh, 200);
  const b2 = engine.bid("DYN123", "MI", SYSTEM_ACTOR); // 220L (+20L in 2-5Cr tier)
  assert.equal(b2.currentAuction?.currentBidLakh, 220);

  const paused = engine.pause("DYN123", SYSTEM_ACTOR);
  assert.equal(paused.paused, true);
  assert.throws(() => engine.bid("DYN123", "PBKS", SYSTEM_ACTOR), /paused/);
  const resumed = engine.resume("DYN123", SYSTEM_ACTOR);
  assert.equal(resumed.paused, false);

  const ended = engine.endAuction("DYN123", SYSTEM_ACTOR);
  assert.equal(ended.status, "complete");
  assert.equal(ended.leaderboard?.length, 10);
  assert.equal(ended.leaderboard?.[0].teamCode, "MI");
  assert.equal(ended.leaderboard?.[0].playersCount, 1);
});

test("skip advances unbid active player and resolves primaryImage inline", () => {
  const engine = new AuctionEngine(snapshot, (id) => ({
    url: `/player-images/${id}/01.jpg`,
    sourceUrl: "https://commons.wikimedia.org",
    provider: "Wikimedia Commons",
    attribution: "Test",
  }));
  engine.createRoom("SKIP12", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
  });
  const started = engine.start("SKIP12", SYSTEM_ACTOR);
  assert.equal(started.currentAuction?.player.primaryImage?.url, "/player-images/pat-cummins/01.jpg");
  const skipped = engine.skip("SKIP12", SYSTEM_ACTOR);
  assert.equal(skipped.currentPlayerIndex, 1);
  assert.equal(skipped.status, "active");
});

test("supports 10 default teams plus up to 5 expansion teams (max 15) and tracks lastLot", () => {
  const engine = new AuctionEngine(snapshot);
  const created = engine.createRoom("EXP15", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
    extraTeams: [
      { code: "KTK", name: "Kochi Tuskers", color: "#10b981" },
      { code: "PWI", name: "Pune Warriors" },
    ],
  });
  assert.equal(created.teams.length, 12);
  engine.addExpansionTeam("EXP15", { code: "RPS", name: "Rising Pune", participantId: SYSTEM_ACTOR });
  engine.addExpansionTeam("EXP15", { code: "GL", name: "Gujarat Lions", participantId: SYSTEM_ACTOR });
  const at15 = engine.addExpansionTeam("EXP15", { code: "DEC", name: "Deccan Chargers", participantId: SYSTEM_ACTOR });
  assert.equal(at15.teams.length, 15);
  assert.throws(() => engine.addExpansionTeam("EXP15", { code: "SIX", name: "Team 16", participantId: SYSTEM_ACTOR }), /Maximum of 15/);

  engine.joinRoom("EXP15", { participantId: "u1", managerName: "Kiran", teamCode: "KTK" });
  engine.start("EXP15", SYSTEM_ACTOR);
  engine.bid("EXP15", "KTK", SYSTEM_ACTOR);
  const ended = engine.endAuction("EXP15", SYSTEM_ACTOR);
  assert.equal(ended.leaderboard?.length, 15);
  assert.equal(ended.leaderboard?.[0].teamCode, "KTK");
  assert.equal(ended.lastLot?.teamCode, "KTK");
  assert.equal(ended.lastLot?.status, "sold");
});

test("handles simultaneous concurrent bid bursts without corrupting purse or bid order", async () => {
  const engine = new AuctionEngine(snapshot);
  engine.createRoom("BURST1", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 0,
    aiBotsEnabled: false,
  });
  engine.start("BURST1", SYSTEM_ACTOR);
  const codes = ["MI", "CSK", "RCB", "KKR", "DC", "PBKS", "RR", "SRH", "GT", "LSG"];
  const results = await Promise.allSettled(
    codes.map((code) => Promise.resolve().then(() => engine.bid("BURST1", code, SYSTEM_ACTOR))),
  );
  const succeeded = results.filter((r) => r.status === "fulfilled").length;
  assert.equal(succeeded, 10);
  const state = engine.getState("BURST1");
  assert.equal(state.currentAuction?.bidCount, 10);
  assert.equal(state.currentAuction?.highestTeamCode, "LSG");
  assert.ok((state.currentAuction?.currentBidLakh || 0) >= 380);
});

test("rankFranchises rewards balanced 18-player squads over single-star teams", () => {
  const balancedTeam: Franchise = {
    code: "MI",
    name: "Mumbai Indians",
    purseLakh: 1000,
    spentLakh: 11000,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    ownerName: "Manas",
    squad: [
      ...Array.from({ length: 2 }, (_, i) => ({
        playerIndex: i, playerId: `wk-${i}`, playerName: `WK ${i}`, teamName: "Mumbai Indians", teamCode: "MI",
        role: "Wicket-Keeper", priceLakh: 600, priceCrore: 6, basePriceLakh: 200, basePriceCrore: 2, bidCount: 5,
        country: "IND", isOverseas: false, isCapped: true, auctionSet: "Marquee",
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        playerIndex: 10 + i, playerId: `bat-${i}`, playerName: `BAT ${i}`, teamName: "Mumbai Indians", teamCode: "MI",
        role: "Batsman", priceLakh: 600, priceCrore: 6, basePriceLakh: 150, basePriceCrore: 1.5, bidCount: 4,
        country: i === 0 ? "AUS" : "IND", isOverseas: i === 0, isCapped: true, auctionSet: "Batsmen",
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        playerIndex: 20 + i, playerId: `ar-${i}`, playerName: `AR ${i}`, teamName: "Mumbai Indians", teamCode: "MI",
        role: "All-Rounder", priceLakh: 600, priceCrore: 6, basePriceLakh: 150, basePriceCrore: 1.5, bidCount: 4,
        country: i < 2 ? "ENG" : "IND", isOverseas: i < 2, isCapped: true, auctionSet: "All-Rounders",
      })),
      ...Array.from({ length: 6 }, (_, i) => ({
        playerIndex: 30 + i, playerId: `bowl-${i}`, playerName: `BOWL ${i}`, teamName: "Mumbai Indians", teamCode: "MI",
        role: "Bowler", priceLakh: 600, priceCrore: 6, basePriceLakh: 150, basePriceCrore: 1.5, bidCount: 4,
        country: i < 2 ? "RSA" : "IND", isOverseas: i < 2, isCapped: true, auctionSet: "Bowlers",
      })),
    ],
  };

  const sparseTeam: Franchise = {
    code: "CSK",
    name: "Chennai Super Kings",
    purseLakh: 9000,
    spentLakh: 3000,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    ownerName: "Srikanth",
    squad: [
      {
        playerIndex: 99, playerId: "star-1", playerName: "Star Bat", teamName: "Chennai Super Kings", teamCode: "CSK",
        role: "Batsman", priceLakh: 3000, priceCrore: 30, basePriceLakh: 200, basePriceCrore: 2, bidCount: 15,
        country: "IND", isOverseas: false, isCapped: true, auctionSet: "Marquee",
      },
    ],
  };

  const ranked = rankFranchises([sparseTeam, balancedTeam], 12000);
  assert.equal(ranked[0].teamCode, "MI");
  assert.equal(ranked[0].bestXI.length, 11);
  assert.ok(ranked[0].totalScore > ranked[1].totalScore);
});

test("XI selects a feasible role mix under overseas cap and ignores bid inflation", () => {
  const make = (id: string, role: string, overseas = false, capped = false) => ({
    playerId: id, playerName: id, role, isOverseas: overseas, isCapped: capped,
    auctionSet: "regular", priceLakh: 100, bidCount: 1, teamCode: "MI",
  }) as Franchise["squad"][number];
  const squad = [
    make("wk", "WK"), ...[1,2,3,4].map(i=>make("bat"+i,"BAT",true,true)),
    ...[1,2,3].map(i=>make("local"+i,"BAT")),
    make("ar1","AR",true,true), make("ar2","AR",true,true),
    ...[1,2,3].map(i=>make("bowl"+i,"BOWL")),
  ];
  const team = { code:"MI", name:"Mumbai", squad, purseLakh:10000, spentLakh:2000, maxOverseasPlayers:8 } as Franchise;
  const before = rankFranchises([team],12000)[0];
  const inflated = rankFranchises([{...team,squad:squad.map(p=>({...p,priceLakh:p.priceLakh*100,bidCount:100}))}],12000)[0];
  assert.equal(before.bestXI.length,11);
  assert.ok(before.bestXI.filter(p=>p.isOverseas).length<=4);
  assert.ok(before.bestXI.filter(p=>p.role==="AR").length>=2);
  assert.deepEqual(before.bestXI.map(p=>p.playerId),inflated.bestXI.map(p=>p.playerId));
  assert.equal(before.breakdown.starXI,inflated.breakdown.starXI);
});

test("playing XI evaluates evidence once per unique player, not per DP candidate", () => {
  const engine=new AuctionEngine(snapshot);
  engine.createRoom("XIBOUND",{bidTimerSeconds:10,startingPurseLakh:12000,bidIncrementLakh:20,maxSquadSize:25,maxOverseasPlayers:8,auctionMode:"quick",aiBotsEnabled:false});
  const template=engine.getState("XIBOUND").teams[0];
  const squad=Array.from({length:18},(_,i)=>({playerId:"xi-"+i,playerName:"Player "+i,playerIndex:i,role:["Wicket-Keeper","Batsman","All-Rounder","Bowler"][i%4],country:"IND",isOverseas:i%4===0,isCapped:true,auctionSet:"Set",priceLakh:100,priceCrore:1,basePriceLakh:20,basePriceCrore:0.2,bidCount:1,teamCode:template.code,teamName:template.name}));
  let calls=0;
  const provider={sourceVersion:"fixture",evaluate:()=>{calls++;return {status:"unknown" as const};}};
  const actual=selectBestPlayingXI(squad,4,provider);
  assert.equal(calls,squad.length);
  assert.deepEqual(actual,selectBestPlayingXI(squad,4));
  assert.equal(actual.length,11);
  assert.ok(actual.filter(p=>p.isOverseas).length<=4);
});

test("rankFranchises separates squad quality from financial efficiency and handles edge-case squads", () => {
  const mk = (id: string, role: string, priceLakh: number, overseas = false, capped = true) => ({
    playerIndex: Number(id.replace(/\D/g, "")) || 1,
    playerId: id,
    playerName: id,
    teamName: "Test Team",
    teamCode: "TST",
    role,
    priceLakh,
    priceCrore: priceLakh / 100,
    basePriceLakh: 50,
    basePriceCrore: 0.5,
    bidCount: 1,
    country: overseas ? "AUS" : "IND",
    isOverseas: overseas,
    isCapped: capped,
    auctionSet: "Batsmen",
  }) as Franchise["squad"][number];

  const baseSquad = [
    mk("p1", "Wicket-Keeper", 100), mk("p2", "Wicket-Keeper", 100),
    mk("p3", "Batsman", 100), mk("p4", "Batsman", 100), mk("p5", "Batsman", 100), mk("p6", "Batsman", 100), mk("p7", "Batsman", 100),
    mk("p8", "All-Rounder", 100), mk("p9", "All-Rounder", 100), mk("p10", "All-Rounder", 100), mk("p11", "All-Rounder", 100),
    mk("p12", "Bowler", 100), mk("p13", "Bowler", 100), mk("p14", "Bowler", 100), mk("p15", "Bowler", 100),
  ];

  const cheapTeam: Franchise = {
    code: "CHEAP", name: "Cheap XI", purseLakh: 10500, spentLakh: 1500,
    maxSquadSize: 25, maxOverseasPlayers: 8, squad: baseSquad,
  };
  const expensiveTeam: Franchise = {
    code: "EXPN", name: "Expensive XI", purseLakh: 1500, spentLakh: 10500,
    maxSquadSize: 25, maxOverseasPlayers: 8, squad: baseSquad.map((p) => ({ ...p, priceLakh: 700, priceCrore: 7 })),
  };
  const allOverseasTeam: Franchise = {
    code: "OVRS", name: "All Overseas", purseLakh: 10500, spentLakh: 1500,
    maxSquadSize: 25, maxOverseasPlayers: 4, squad: baseSquad.map((p) => ({ ...p, isOverseas: true, country: "AUS" })),
  };
  const noWkNoBowlTeam: Franchise = {
    code: "BATS", name: "All Batsmen", purseLakh: 10500, spentLakh: 1500,
    maxSquadSize: 25, maxOverseasPlayers: 8, squad: baseSquad.map((p) => ({ ...p, role: "Batsman" })),
  };
  const adjustedTeam: Franchise = {
    code: "ADJT", name: "Trade Adjusted", purseLakh: 9500, spentLakh: 1500, purseAdjustmentLakh: -1000,
    maxSquadSize: 25, maxOverseasPlayers: 8, squad: baseSquad,
  };

  const [first, second] = rankFranchises([expensiveTeam, cheapTeam], 12000);
  assert.equal(first.teamCode, "CHEAP");
  assert.equal(second.teamCode, "EXPN");
  assert.equal(first.breakdown.depth, second.breakdown.depth);
  assert.equal(first.breakdown.balance, second.breakdown.balance);
  assert.equal(first.breakdown.starXI, second.breakdown.starXI);
  assert.ok(first.breakdown.efficiency > second.breakdown.efficiency);

  const [edgeBalanced, edgeOverseas, edgeBats] = rankFranchises([cheapTeam, allOverseasTeam, noWkNoBowlTeam], 12000);
  assert.equal(edgeBalanced.teamCode, "CHEAP");
  assert.ok(edgeBalanced.totalScore > edgeOverseas.totalScore);
  assert.ok(edgeBalanced.totalScore > edgeBats.totalScore);
  assert.ok(edgeBats.gaps.includes("Missing a wicket-keeper"));
  assert.ok(edgeBats.gaps.includes("Light on specialist bowlers"));
  assert.ok(edgeOverseas.bestXI.length <= 4);

  const [adjRanked] = rankFranchises([adjustedTeam], 12000);
  assert.ok(adjRanked.breakdown.efficiency < first.breakdown.efficiency);
});
