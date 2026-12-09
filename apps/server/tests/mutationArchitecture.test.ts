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

test("general mutation rollback preserves timing metadata and commit installs updated metadata", () => {
  const e = setup(), t = timing(e);
  e.pause(room, SYSTEM_ACTOR);
  t.aiStepStartedAt.set(room, 1001);
  t.aiNextActionAt.set(room, 2002);
  t.lastActivityAt.set(room, 3003);
  const before = e.exportRoomSnapshot(room);

  assert.throws(
    () => e.prepareGeneralMutation(room, () => {
      e.resume(room, SYSTEM_ACTOR);
      throw new Error("general-rollback");
    }),
    /general-rollback/,
  );
  assert.deepEqual(e.exportRoomSnapshot(room), before);
  assert.equal(t.aiStepStartedAt.get(room), 1001);
  assert.equal(t.aiNextActionAt.get(room), 2002);
  assert.equal(t.lastActivityAt.get(room), 3003);

  const prepared = e.prepareGeneralMutation(room, () => e.resume(room, SYSTEM_ACTOR));
  assert.ok(prepared.snapshot);
  assert.equal(t.aiStepStartedAt.get(room), 1001);
  assert.equal(t.aiNextActionAt.get(room), 2002);
  assert.equal(t.lastActivityAt.get(room), 3003);
  e.commitPreparedGeneral(prepared, true);
  assert.equal(t.aiStepStartedAt.get(room), prepared.stagedAiStepStartedAt);
  assert.equal(t.aiNextActionAt.get(room), prepared.stagedAiNextActionAt);
  assert.equal(t.lastActivityAt.get(room), prepared.stagedLastActivityAt);
});

test("pending microtask publication from an evicted room never fires after room recreation", async () => {
  const e = new AuctionEngine(data);
  e.createRoom("RECR", settings);
  const updates: number[] = [];
  const persists: number[] = [];
  e.on("update", (id: string, state: { version?: number }) => {
    if (id === "RECR") updates.push(state.version ?? 0);
  });
  e.on("persist", (id: string, snap: { state?: { version?: number } } | null) => {
    if (id === "RECR" && snap?.state) persists.push(snap.state.version ?? 0);
  });

  // Trigger a coalesced microtask publication on original room, then evict & recreate synchronously.
  e.joinRoom("RECR", { participantId: "h1", managerName: "Mgr1", teamCode: "CSK" });
  e.evictRoom("RECR");
  e.createRoom("RECR", settings);

  await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
  assert.deepEqual(updates, []);
  // Only the recreated room's synchronous persist (version 1) should be observed, never version 2 from the evicted room.
  assert.deepEqual(persists, [1]);
});

test("custom player queues survive replaceRoomSnapshot and replayRecoveryEvents without leaking public metadata", () => {
  const e = new AuctionEngine(data);
  e.createRoom("CUSTREC", settings);
  const full = e.exportRoomSnapshot("CUSTREC")!;
  e.syncUpsertedPlayer({ ...full.queue![0], name: "Synced Star Override" }, false);
  const customCompact = e.exportRoomSnapshot("CUSTREC", { omitDefaultQueue: true })!;
  assert.equal(customCompact.customQueue, true);
  assert.equal(customCompact.queue?.[0].name, "Synced Star Override");

  const replica = new AuctionEngine(data);
  replica.createRoom("CUSTREC", settings);
  replica.replaceRoomSnapshot(customCompact);
  const baseVer = replica.getState("CUSTREC").version ?? 1;
  replica.replayRecoveryEvents("CUSTREC", [
    {
      version: baseVer + 1,
      event_type: "CHAT_SENT",
      payload_json: {
        msg: { id: "c1", senderId: "seat_1", senderName: "Host", teamCode: "CSK", message: "hi", at: new Date().toISOString() },
      },
    },
  ]);

  const exportedAfterReplay = replica.exportRoomSnapshot("CUSTREC", { omitDefaultQueue: true })!;
  assert.equal(exportedAfterReplay.customQueue, true);
  assert.equal(exportedAfterReplay.queue?.[0].name, "Synced Star Override");
  assert.ok(!("customQueue" in replica.getState("CUSTREC")));
});

test("candidate storage is room-scoped: rollback and commit leave a second room untouched",()=>{
  const e=setup();
  e.createRoom("OTHER",settings);
  const other=e.exportRoomSnapshot("OTHER");
  const before=e.exportRoomSnapshot(room);
  const candidate=e.prepareBidMutation(room,()=>e.bidRealtime(room,"CSK","human"));
  assert.deepEqual(e.exportRoomSnapshot(room),before);
  assert.deepEqual(e.exportRoomSnapshot("OTHER"),other);
  e.commitPreparedBid(candidate);
  assert.deepEqual(e.exportRoomSnapshot("OTHER"),other);
  assert.equal(e.getState(room).currentAuction?.highestTeamCode,"CSK");
});

test("specialized stages reject cross-room commands and commands outside their write set",()=>{
  const e=setup();
  e.createRoom("SCOPE",settings);
  e.joinRoom("SCOPE",{participantId:"other",managerName:"Other",teamCode:"CSK"});
  e.start("SCOPE",SYSTEM_ACTOR);
  const before=e.exportRoomSnapshot(room), other=e.exportRoomSnapshot("SCOPE");
  assert.throws(()=>e.prepareBidMutation(room,()=>e.bidRealtime("SCOPE","CSK","other")),/Cross-room/);
  assert.throws(()=>e.prepareBidMutation(room,()=>e.pause(room,SYSTEM_ACTOR)),/write set/);
  assert.throws(()=>e.prepareGeneralMutation(room,()=>e.evictRoom("SCOPE")),/Nested/);
  assert.deepEqual(e.exportRoomSnapshot(room),before);
  assert.deepEqual(e.exportRoomSnapshot("SCOPE"),other);
  const prepared=e.prepareBidMutation(room,()=>e.bidRealtime(room,"CSK","human"));
  e.commitPreparedBid(prepared);
  assert.equal(e.getState(room).currentAuction?.highestTeamCode,"CSK");
});

test("compact snapshots bind the catalogue and reconstruct replica AI timing", () => {
  const e=setup();
  const compact=e.exportRoomSnapshot(room,{omitDefaultQueue:true})!;
  assert.ok(compact.queueFingerprint);
  const replica=new AuctionEngine(data);
  replica.replaceRoomSnapshot(compact);
  assert.equal(timing(replica).aiStepStartedAt.get(room),timing(e).aiStepStartedAt.get(room));
  assert.equal(timing(replica).aiNextActionAt.get(room),timing(e).aiNextActionAt.get(room));
  const invalid={...compact,queueFingerprint:"invalid"};
  const empty=new AuctionEngine(data);
  assert.throws(()=>empty.hydrateRoomSnapshot(invalid),/catalogue mismatch/);
  assert.equal(empty.hasRoom(room),false);
});

test("general presence and timer transitions retain a terminal recovery checkpoint", () => {
  const e=setup();
  const before=e.exportRoomSnapshot(room,{omitDefaultQueue:true})!;
  const prepared=e.prepareGeneralMutation(room,()=>e.setParticipantConnection(room,"human",false));
  assert.ok(prepared.snapshot);
  assert.ok(prepared.events.some(event=>event.snapshot?.state.version===prepared.snapshot!.state.version));
  const replica=new AuctionEngine(data);
  replica.replaceRoomSnapshot(before);
  replica.replayRecoveryEvents(room,prepared.events.map(event=>({version:event.version,event_type:event.eventType,payload_json:event.payload,snapshot_json:event.snapshot})));
  assert.equal(replica.getState(room).version,prepared.snapshot.state.version);
  assert.equal(replica.getState(room).participants?.[0].connected,false);
});

test("cold recovery is staged, revisioned once, and never changes a live replica", () => {
  const e=setup();
  const snapshot=e.exportRoomSnapshot(room,{omitDefaultQueue:true})!;
  const now=snapshot.state.currentAuction!.deadlineAt+1000;
  const cold=e.prepareRecoverySnapshot(snapshot,[],true,now);
  assert.equal(cold.state.version,snapshot.state.version!+1);
  assert.equal(cold.state.participants?.[0].connected,false);
  assert.equal(cold.state.currentAuction?.deadlineAt,now+4000);
  assert.deepEqual(e.exportRoomSnapshot(room,{omitDefaultQueue:true}),snapshot);
  const replica=e.prepareRecoverySnapshot(snapshot,[],false,now);
  assert.equal(replica.state.version,snapshot.state.version);
  assert.equal(replica.state.currentAuction?.deadlineAt,snapshot.state.currentAuction?.deadlineAt);
});
