import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { AuctionEngine } from "../src/auction/engine.js";
import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import { MutationSession } from "../src/auction/mutationSession.js";
import type { AuctionSnapshot } from "../src/types.js";

const data = JSON.parse(await readFile(new URL("../../../data/auction-snapshot.json",import.meta.url),"utf8")) as AuctionSnapshot;
const room = "TXQA";
const settings = { auctionMode:"quick" as const, startingPurseLakh:12000, bidTimerSeconds:20,
  bidIncrementLakh:20,maxSquadSize:25,maxOverseasPlayers:8,aiBotsEnabled:true };
function setup() {
  const e = new AuctionEngine(data);
  e.createRoom(room,settings);
  e.joinRoom(room,{participantId:"human",managerName:"Manager",teamCode:"CSK"});
  e.start(room,SYSTEM_ACTOR);
  return e;
}
function timing(e:AuctionEngine) {
  // Inspect only the private scheduling metadata, which is intentionally not public.
  return e as unknown as {aiNextActionAt:Map<string,number>;aiStepStartedAt:Map<string,number>;lastActivityAt:Map<string,number>};
}

test("mutation session rejects all nested buffer types and releases correctly",()=>{
  const session = new MutationSession();
  session.setTrade({roomId:room,events:[]});
  assert.throws(()=>session.setBid({roomId:room,events:[]}),/Nested/);
  assert.throws(()=>session.setGeneral({roomId:room,events:[],chats:[],purchases:[],webhooks:[],lotDeltas:[],presenceDeltas:[],shouldPublish:false,broadcastUpdate:false}),/Nested/);
  assert.throws(()=>session.setBid(null),/ownership mismatch/);
  session.setTrade(null);
  session.assertIdle();
  session.setBid({roomId:room,events:[]});
  session.setBid(null);
});

test("optimized bid stage restores old timing and commit installs the candidate timing",()=>{
  const e=setup(), t=timing(e);
  t.aiStepStartedAt.set(room,123);
  t.aiNextActionAt.set(room,456);
  const before=e.exportRoomSnapshot(room);
  const prepared=e.prepareBidMutation(room,()=>e.bidRealtime(room,"CSK","human"));
  assert.deepEqual(e.exportRoomSnapshot(room),before);
  assert.equal(t.aiStepStartedAt.get(room),123);
  assert.equal(t.aiNextActionAt.get(room),456);
  assert.ok(prepared.aiStepStartedAt!>123);
  e.commitPreparedBid(prepared);
  assert.equal(t.aiStepStartedAt.get(room),prepared.aiStepStartedAt);
  assert.equal(t.aiNextActionAt.get(room),prepared.aiNextActionAt);
});

test("trade staging cannot leak AI deadlines or room activity on success or failure",()=>{
  const e=setup(),t=timing(e);
  e.bid(room,"CSK","human");
  e.tickRoom(room,e.getState(room).currentAuction!.deadlineAt+1);
  e.next(room,SYSTEM_ACTOR);
  const player=e.getState(room).teams.find(x=>x.code==="CSK")!.squad[0];
  const command=()=>e.listPlayerForTrade(room,{sellerTeamCode:"CSK",playerId:player.playerId,askingPriceLakh:400,participantId:"human"});
  t.aiNextActionAt.set(room,456);
  t.aiStepStartedAt.set(room,123);
  t.lastActivityAt.set(room,789);
  const before=e.exportRoomSnapshot(room);
  assert.throws(()=>e.prepareTradeMutation(room,()=>{command();throw Error("rollback");}),/rollback/);
  assert.deepEqual(e.exportRoomSnapshot(room),before);
  assert.equal(t.aiNextActionAt.get(room),456);
  assert.equal(t.aiStepStartedAt.get(room),123);
  assert.equal(t.lastActivityAt.get(room),789);
  const prepared=e.prepareTradeMutation(room,command);
  assert.ok(prepared.snapshot);
  assert.equal(t.aiNextActionAt.get(room),456);
  assert.equal(t.lastActivityAt.get(room),789);
  e.commitPreparedTrade({...prepared,snapshot:prepared.snapshot!});
  assert.equal(t.aiNextActionAt.get(room),prepared.aiNextActionAt);
  assert.equal(t.aiStepStartedAt.get(room),prepared.aiStepStartedAt);
  assert.equal(e.getState(room).transfers?.length,1);
});

test("engine rejects nested stages without poisoning the next valid transaction",()=>{
  const e=setup();
  const before=e.exportRoomSnapshot(room);
  assert.throws(()=>e.prepareGeneralMutation(room,()=>e.prepareBidMutation(room,()=>e.bidRealtime(room,"CSK","human"))),/Nested/);
  assert.deepEqual(e.exportRoomSnapshot(room),before);
  const bid=e.prepareBidMutation(room,()=>e.bidRealtime(room,"CSK","human"));
  e.commitPreparedBid(bid);
  assert.equal(e.getState(room).currentAuction?.highestTeamCode,"CSK");
});

test("custom player queues survive compact snapshot recovery and remain private metadata",()=>{
  const original=setup();
  const full=original.exportRoomSnapshot(room)!;
  assert.ok(full.queue && full.queue.length>2);
  // Legacy full snapshots may contain a non-default player queue without a marker.
  const custom=structuredClone(full);
  custom.queue![1]={...custom.queue![1],name:"Custom Player Alias"};
  const restored=new AuctionEngine(data);
  restored.hydrateRoomSnapshot(custom);
  const compact=restored.exportRoomSnapshot(room,{omitDefaultQueue:true})!;
  assert.equal(compact.customQueue,true);
  assert.equal(compact.queue?.[1].name,"Custom Player Alias");
  const again=new AuctionEngine(data);
  again.hydrateRoomSnapshot(compact);
  assert.equal(again.exportRoomSnapshot(room,{omitDefaultQueue:true})!.queue?.[1].name,"Custom Player Alias");
  assert.ok(!("customQueue" in again.getState(room)));
  const ordinary=new AuctionEngine(data);
  ordinary.hydrateRoomSnapshot(full);
  assert.equal(ordinary.exportRoomSnapshot(room,{omitDefaultQueue:true})!.queue,undefined);
});
