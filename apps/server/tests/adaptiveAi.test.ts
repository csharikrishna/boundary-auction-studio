import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPolicy, decide, reserveForFuture, willingness, type Observation, type Bidder, type Opportunity } from "../src/auction-intelligence/decision.js";
import { observeIpl } from "../src/auction/ai/ipl-adapter.js";
import { AuctionEngine } from "../src/auction/engine.js";
import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import type { AuctionSnapshot } from "../src/types.js";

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
