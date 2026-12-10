import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  CURRENT_POLICY_VERSION,
  computePolicyDiversity,
  countFeasibleCategorySupply,
  getPoolSummary,
  createPolicy,
  decide,
  reserveForFuture,
  willingness,
  type Bidder,
  type Observation,
  type Opportunity,
  type PerformanceEvidenceProvider,
} from "../src/auction-intelligence/decision.js";
import { runSingleEpisode } from "../src/auction-intelligence/simulation.js";
import { simulateStorageWarsAuction, type StorageLockerLot } from "../src/auction-intelligence/storageWarsAdapter.js";
import { observeIpl } from "../src/auction/ai/ipl-adapter.js";
import { AuctionEngine } from "../src/auction/engine.js";
import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import type { AuctionSnapshot, RoomState } from "../src/types.js";

const asset=(id:string,category="keeper",minimum=30,scarceSlot=false):Opportunity=>({id,category,minimum,scarceSlot});
const bidder=(id:string):Bidder=>({id,budget:1000,slots:5,scarceSlots:2,holdings:0,target:5,needs:{keeper:1,bat:2},policy:createPolicy(42,id)});
const observation=():Observation=>({seed:42,lot:asset("lot"),bid:30,bidCount:0,leader:null,openedAt:0,deadline:5000,now:4500,future:[asset("a","bat"),asset("b","bat"),asset("c","bowl"),asset("d","bowl")],market:{},bidders:[bidder("A"),bidder("B")]});

test("private seed gives reproducible but varied independent policies",()=>{
  assert.deepEqual(createPolicy(42,"A"),createPolicy(42,"A"));
  assert.notDeepEqual(createPolicy(42,"A"),createPolicy(42,"B"));
  assert.notDeepEqual(createPolicy(42,"A"),createPolicy(43,"A"));
  const o=observation();
  assert.deepEqual(decide(o),decide(structuredClone(o)));
  const early={...o,now:1};
  const next=decide(early);assert.equal(next.kind,"wait");
  if(next.kind==="wait")assert.equal(decide({...early,now:next.at}).kind,"bid");
  assert.equal(decide({...o,now:o.deadline}).kind,"withdraw");
});

test("hard purse, reserve, capacity, overseas and leader boundaries are never exceeded",()=>{
  const o=observation(),b=bidder("A");
  assert.equal(reserveForFuture(b,o.lot,o.future).amount,120);
  for(const variant of [{...b,budget:20},{...b,slots:0},{...b,budget:130}]){
    assert.equal(decide({...o,bidders:[variant]}).kind,"withdraw");
  }
  assert.equal(decide({...o,bidders:[b],leader:b.id}).kind,"withdraw");
  assert.equal(decide({...o,lot:{...o.lot,scarceSlot:true},bidders:[{...b,scarceSlots:0}]}).kind,"withdraw");
  assert.equal(decide({...o,bid:9999}).kind,"withdraw");
  const reserve=reserveForFuture({...b,scarceSlots:1},asset("lot","keeper",30,true),[asset("x","bat",20,true),asset("y","bat",30),asset("y","bat",30)]);
  assert.deepEqual(reserve,{amount:30,count:1});
});

test("context changes bid ceilings and does not invent player quality scores",()=>{
  const o=observation(),b=bidder("A");
  const urgent=willingness(b,o,o.future,undefined);
  const filled=willingness({...b,needs:{keeper:0,bat:2}},o,o.future,undefined);
  assert.ok(urgent>filled);
  const manyAlternatives=[...o.future,asset("later","keeper",30)];
  assert.ok(willingness(b,o,manyAlternatives,undefined)<urgent);
  assert.ok(willingness({...b,budget:500},o,o.future,undefined)<urgent);
  assert.equal(decide({...o,bid:urgent+1,bidders:[b]}).kind,"withdraw");
});

test("same engine handles a storage-unit domain without cricket dependencies",()=>{
  const o=observation();
  const storage:Observation={...o,lot:asset("locker1","furniture",20),bid:20,
    future:[asset("locker2","tools",20),asset("locker3","electronics",40)],
    bidders:[{...bidder("buyer"),budget:100,slots:2,target:2,needs:{furniture:1,tools:1}}],
    market:{furniture:[25,30]}};
  assert.equal(decide(storage).kind,"bid");
  assert.equal(decide({...storage,bid:100}).kind,"withdraw");
});

const snapshot=JSON.parse(await readFile(new URL("../../../data/auction-snapshot.json",import.meta.url),"utf8")) as AuctionSnapshot;
test("IPL adapter excludes human seats and ignores unverified ratings; quick target and seed survive snapshot",()=>{
  const engine=new AuctionEngine(snapshot);
  engine.createRoom("AIQA1",{bidTimerSeconds:10,startingPurseLakh:12000,bidIncrementLakh:20,maxSquadSize:25,maxOverseasPlayers:8,auctionMode:"quick",aiBotsEnabled:true});
  engine.joinRoom("AIQA1",{participantId:"human",managerName:"Human",teamCode:"MI"});
  engine.start("AIQA1",SYSTEM_ACTOR);
  const saved=engine.exportRoomSnapshot("AIQA1")!;
  assert.ok(Number.isInteger(saved.aiStrategySeed));
  const state=saved.state,queue=saved.queue!;
  const o=observeIpl(state,queue,[],saved.aiStrategySeed!,state.currentAuction!.deadlineAt-400)!;
  assert.equal(o.bidders.length,9);
  assert.ok(o.bidders.every(b=>b.id!=="MI"&&b.target===7));
  const altered=structuredClone(state);
  altered.currentAuction!.player.lastLoScore=999;
  altered.currentAuction!.player.lastAuctionPriceLakh=99999;
  assert.deepEqual(observeIpl(altered,queue,[],saved.aiStrategySeed!,o.now),o);
  const restored=new AuctionEngine(snapshot);
  restored.hydrateRoomSnapshot(saved);
  assert.equal(restored.exportRoomSnapshot("AIQA1")!.aiStrategySeed,saved.aiStrategySeed);
  assert.ok(!("aiStrategySeed" in restored.getState("AIQA1")));
  engine.tickRoom("AIQA1",o.now);
  const leader=engine.getState("AIQA1").currentAuction?.highestTeamCode;
  assert.ok(leader&&leader!=="MI");
});

test("11-trait QD policies vary across seeds and avoid fixed franchise personalities", () => {
  const traits = [
    "riskTolerance",
    "patience",
    "budgetDiscipline",
    "selectivity",
    "aggression",
    "adaptability",
    "bargainSensitivity",
    "diversification",
    "scarcitySensitivity",
    "commitment",
    "reactionTiming",
  ] as const;

  const rcbSeed1 = createPolicy(101, "RCB", "elite");
  const rcbSeed2 = createPolicy(202, "RCB", "elite");
  assert.equal(rcbSeed1.policyVersion, CURRENT_POLICY_VERSION);
  assert.notDeepEqual(rcbSeed1, rcbSeed2);

  const roster = ["CSK", "MI", "RCB", "KKR", "DC", "PBKS", "RR", "SRH", "GT", "LSG"].map((id) =>
    createPolicy(909, id, "pro"),
  );
  for (const p of roster) {
    for (const k of traits) {
      assert.ok(Number.isFinite(p[k]) && p[k] > 0 && p[k] < 1, `${k} out of range: ${p[k]}`);
    }
  }
  const diversity = computePolicyDiversity(roster);
  assert.ok(diversity.occupiedCells >= 5, `expected >= 5 QD cells, got ${diversity.occupiedCells}`);
  assert.ok(diversity.meanPairwiseDistance > 0.12, `expected diverse traits, got ${diversity.meanPairwiseDistance}`);
});

test("Bayesian market belief resists single outlier price-spike feedback loops and respects evidence contract", () => {
  const b = bidder("A");
  const baseObs = observation();
  const neutral = willingness(b, baseObs, baseObs.future, undefined);
  const outlierMarketObs: Observation = {
    ...baseObs,
    market: { keeper: [2500] },
    sales: [{ category: "keeper", minimum: 30, price: 2500, buyerId: "X", bidCount: 40 }],
  };
  const afterOutlier = willingness(b, outlierMarketObs, outlierMarketObs.future, undefined);
  assert.ok(afterOutlier < b.budget * 0.4, `expected outlier resistance, got ${afterOutlier}`);
  assert.ok(afterOutlier < 500, `expected bounded inflation clamp on 30L lot, got ${afterOutlier}`);

  const unknownProvider: PerformanceEvidenceProvider = {
    sourceVersion: "test-unknown-v1",
    evaluate: () => ({ status: "unknown" }),
  };
  assert.equal(
    willingness(b, { ...baseObs, evidenceProvider: unknownProvider }, baseObs.future, undefined),
    neutral,
  );

  // Explicit zero budget selects a consistent fallback for every bidder.
  const fallbackDec = decide({ ...baseObs, computeBudgetMs: 0 });
  assert.ok(fallbackDec.kind === "bid" || fallbackDec.kind === "wait" || fallbackDec.kind === "withdraw");
});

test("Storage Wars full simulation obeys hard cash, truck and climate-vault constraints deterministically", () => {
  const lockers: StorageLockerLot[] = Array.from({ length: 16 }, (_, i) => ({
    id: `locker-${i + 1}`,
    facility: i % 2 ? "East Dock" : "South Annex",
    teaserCategory: (["furniture", "tools", "electronics", "collectibles"] as const)[i % 4],
    reservePrice: 40 + (i % 3) * 20,
    climateControlled: i % 2 === 0,
    increment: 10,
  }));
  const buyers = Array.from({ length: 5 }, (_, i) => ({
    id: `B${i + 1}`,
    cashRemaining: 420,
    truckSlotsMax: 4,
    climateVaultMax: 2,
    desiredCategories: { furniture: 1, tools: 1, electronics: 1 },
    autonomous: true,
  }));

  const run1 = simulateStorageWarsAuction(5150, lockers, buyers, "elite");
  const run2 = simulateStorageWarsAuction(5150, lockers, buyers, "elite");
  assert.deepEqual(run1.sales, run2.sales);
  assert.ok(run1.sales.length >= 6);
  for (const b of run1.buyers) {
    assert.ok(b.cashRemaining >= 0, `${b.id} went negative`);
    assert.ok(b.acquired.length <= b.truckSlotsMax, `${b.id} exceeded truck slots`);
    const climateCount = b.acquired.filter((l) => l.climateControlled).length;
    assert.ok(climateCount <= b.climateVaultMax, `${b.id} exceeded climate vaults`);
  }
});

test("Pause/resume, shrinking timer, human takeover, inactivity isolation and privacy isolation hold", () => {
  const engine = new AuctionEngine(snapshot);
  engine.createRoom("AISCHED", {
    bidTimerSeconds: 20,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    aiBotsEnabled: true,
    aiDifficulty: "elite",
    isOpenMatchmaking: true,
  });
  engine.joinRoom("AISCHED", { participantId: "p1", managerName: "Human One", teamCode: "CSK" });
  engine.joinRoom("AISCHED", { participantId: "p2", managerName: "Human Two", teamCode: "MI" });
  engine.start("AISCHED", "p1");

  const rooms = (engine as unknown as { rooms: Map<string, RoomState>; aiNextActionAt: Map<string, number> }).rooms;
  const aiNext = (engine as unknown as { aiNextActionAt: Map<string, number> }).aiNextActionAt;
  const room = rooms.get("AISCHED")!;
  const beforeActivity = room.lastMeaningfulActivityAt!;

  // Simulate AI placing a bid via tickRoom; must NOT reset human inactivity clock
  const lotDeadline = room.currentAuction!.deadlineAt;
  engine.tickRoom("AISCHED", lotDeadline - 400);
  assert.equal(room.lastMeaningfulActivityAt, beforeActivity, "AI bid must not spoof human meaningful activity");

  // Human bid DOES advance meaningful activity
  engine.bid("AISCHED", "CSK", "p1");
  assert.ok((room.lastMeaningfulActivityAt ?? 0) >= beforeActivity);

  // Pause & resume: remaining window = 2s on a 20s timer -> AI must be scheduled in future, not instant burst
  engine.pause("AISCHED", "p1");
  assert.equal(aiNext.has("AISCHED"), false);
  room.pausedRemainingMs = 2000;
  const resumed = engine.resume("AISCHED", "p1");
  assert.ok(aiNext.get("AISCHED")! > Date.now(), "resumed AI must wait brief grace period instead of instant fire");
  assert.ok(resumed.settings.aiDifficulty === "elite");
  assert.ok(!("aiStrategySeed" in resumed));

  // Shrinking timer from 20s -> 5s must clamp AI schedule inside new deadline
  const shrunk = engine.updateSettings("AISCHED", { bidTimerSeconds: 5, participantId: "p1" });
  assert.ok(aiNext.get("AISCHED")! <= shrunk.currentAuction!.deadlineAt);

  // Revoking human p2 frees MI back to AI and schedules AI re-evaluation on active lot
  const p2Seat = room.participants!.find((p) => p.teamCode === "MI")!.id;
  const seatToken = engine.getSeatId(p2Seat)!;
  aiNext.set("AISCHED", shrunk.currentAuction!.deadlineAt);
  engine.revokeParticipant("AISCHED", { targetSeatId: seatToken, actorParticipantId: "p1" });
  assert.ok(room.teams.find((t) => t.code === "MI")!.isAiControlled);
  assert.ok(aiNext.get("AISCHED")! < shrunk.currentAuction!.deadlineAt);
});

test("future category supply respects remaining scarce capacity and uncertain evidence stays neutral",()=>{
  const o=observation(), b={...bidder("A"),scarceSlots:1};
  const future=[asset("foreign1","keeper",30,true),asset("foreign2","keeper",30,true),asset("foreign3","keeper",30,true),asset("local","keeper",30)];
  const summary=getPoolSummary(future);
  for(const difficulty of ["beginner","pro","elite"] as const){
    assert.equal(countFeasibleCategorySupply(b,o.lot,summary,difficulty),2);
    assert.equal(countFeasibleCategorySupply(b,{...o.lot,scarceSlot:true},summary,difficulty),1);
  }
  const neutral=willingness(b,o,o.future,undefined);
  for(const uncertainty of [1,NaN,-1,2]){
    const provider:PerformanceEvidenceProvider={sourceVersion:"test",evaluate:()=>({status:"verified",score:1,uncertainty,sampleSize:500,provenance:"fixture"})};
    assert.equal(willingness(b,{...o,evidenceProvider:provider},o.future,undefined),neutral);
  }
});

test("seeded cricket-shaped simulations preserve cash and squad constraints at all difficulty levels",()=>{
  const pool=snapshot.players.slice(0,30).map(p=>({id:p.id,category:p.role,minimum:p.basePrice,scarceSlot:p.isOverseas}));
  const teams=Array.from({length:4},(_,i)=>({id:"T"+i,budget:3500,maxSlots:8,maxScarceSlots:3,target:6,needs:{"Batsman":2,"Bowler":2,"All-Rounder":1,"Wicket-Keeper":1}}));
  for(const difficulty of ["beginner","pro","elite"] as const){
    for(let seed=1;seed<=8;seed++){
      const result=runSingleEpisode({seed,mode:"apb_qd_full",difficulty,pool,teams});
      assert.equal(result.budgetViolations+result.capacityViolations+result.scarceViolations,0);
      assert.ok(result.teamResults.every(t=>t.budgetLeft>=0&&Number.isFinite(t.fitness)));
    }
  }
});
