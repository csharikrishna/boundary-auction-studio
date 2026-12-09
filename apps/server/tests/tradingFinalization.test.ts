import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {AuctionEngine,type PersistedRoomSnapshot} from "../src/auction/engine.js";
import {SYSTEM_ACTOR} from "../src/auction/actor.js";
import {RoomCoordinator} from "../src/infra/roomCoordinator.js";
import {createCacheClient} from "../src/infra/redisCache.js";
import {createSupabaseStore} from "../src/infra/supabaseStore.js";
import {projectArchive,reportSheets} from "../src/exports/projection.js";
import type {AuctionSnapshot} from "../src/types.js";

const data=JSON.parse(await readFile(new URL("../../../data/auction-snapshot.json",import.meta.url),"utf8")) as AuctionSnapshot;
const room="STARTER";
function setup(){
 const engine=new AuctionEngine(data);
 for(const code of ["CSK","MI","RCB"])engine.joinRoom(room,{teamCode:code,participantId:"p-"+code,managerName:code});
 engine.start(room,SYSTEM_ACTOR);
 for(const code of ["CSK","MI"]){
  engine.bid(room,code,SYSTEM_ACTOR);
  engine.tickRoom(room,engine.getState(room).currentAuction!.deadlineAt+1);
  if(code==="CSK")engine.next(room,SYSTEM_ACTOR);
 }
 return engine;
}
const team=(e:AuctionEngine,c:string)=>e.getState(room).teams.find(t=>t.code===c)!;
const swapPayload=(e:AuctionEngine,cashDeltaLakh:number)=>({fromTeamCode:"CSK",toTeamCode:"MI",fromPlayerId:team(e,"CSK").squad[0].playerId,toPlayerId:team(e,"MI").squad[0].playerId,cashDeltaLakh,reviewedTerms:true,participantId:"p-CSK"});
test("negative swap compensation preserves total money, ledger provenance and cached pool; retry is a no-op",()=>{
 const e=setup(),before=e.exportRoomSnapshot(room)!,payload=swapPayload(e,-300);
 e.getPool(room,{status:"sold",limit:50});
 const sw=e.proposeSwap(room,payload).swaps![0];
 const response={swapId:sw.id,actorTeamCode:"MI",action:"accept" as const,expectedRevision:sw.revision,participantId:"p-MI"};
 e.respondToSwap(room,response);
 assert.equal(team(e,"CSK").tradeNetLakh,300);
 assert.equal(team(e,"MI").tradeNetLakh,-300);
 assert.equal(team(e,"CSK").purseLakh,before.state.teams.find(t=>t.code==="CSK")!.purseLakh+300);
 const after=e.exportRoomSnapshot(room)!;
 assert.equal(after.state.teams.reduce((n,t)=>n+t.purseLakh,0),before.state.teams.reduce((n,t)=>n+t.purseLakh,0));
 assert.equal(after.state.teams.reduce((n,t)=>n+(t.tradeNetLakh??0),0),0);
 for(const p of after.purchases){
  assert.deepEqual(p,after.state.teams.find(t=>t.code===p.teamCode)!.squad.find(x=>x.playerId===p.playerId));
  const original=before.purchases.find(x=>x.playerId===p.playerId)!;
  assert.equal(p.auctionPriceLakh,original.auctionPriceLakh??original.priceLakh);
 }
 assert.equal(e.getPool(room,{status:"sold",limit:50}).items.find(p=>p.id===payload.fromPlayerId)?.soldToTeamCode,"MI");
 e.respondToSwap(room,response);
 assert.deepEqual(e.exportRoomSnapshot(room),after);
});
test("invalid cash and unreviewed legacy proposals cannot settle",()=>{
 const e=setup();
 for(const amount of [NaN,Infinity,-Infinity,1,-19,20.5,50001])assert.throws(()=>e.proposeSwap(room,swapPayload(e,amount)));
 const p=e.proposeSwap(room,{...swapPayload(e,0),reviewedTerms:false}).swaps![0];
 assert.throws(()=>e.respondToSwap(room,{swapId:p.id,actorTeamCode:"MI",action:"accept",expectedRevision:p.revision,participantId:"p-MI"}),/consent/);
 assert.equal(team(e,"CSK").squad[0].playerId,p.fromPlayerId);
});
test("cash settlement invalidates competing direct swaps and updates a prewarmed pool",()=>{
 const e=setup(),p=swapPayload(e,0),sw=e.proposeSwap(room,p).swaps![0];
 const l=e.listPlayerForTrade(room,{sellerTeamCode:"CSK",playerId:p.fromPlayerId,askingPriceLakh:400,participantId:"p-CSK"}).transfers![0];
 const a=e.buyTradeListingDirect(room,{listingId:l.id,buyerTeamCode:"RCB",expectedPriceLakh:400,expectedRevision:l.revision??l.updatedAt,participantId:"p-RCB"}).transfers![0].agreement!;
 e.getPool(room,{status:"sold",limit:50});
 for(const code of ["RCB","CSK"])e.respondToTradeOffer(room,{listingId:l.id,offerId:a.id,actorTeamCode:code,action:"confirm",expectedPriceLakh:400,expectedRevision:a.id,participantId:"p-"+code});
 assert.notEqual(e.getState(room).swaps!.find(s=>s.id===sw.id)!.status,"pending");
 assert.throws(()=>e.respondToSwap(room,{swapId:sw.id,actorTeamCode:"MI",action:"accept",expectedRevision:sw.revision,participantId:"p-MI"}));
 assert.equal(e.getPool(room,{status:"sold",limit:50}).items.find(x=>x.id===p.fromPlayerId)?.soldToTeamCode,"RCB");
});
test("trade preparation remains private until storage confirms; ambiguous settlement freezes mutations",async()=>{
 const e=setup(),cache=await createCacheClient("");
 let stored:PersistedRoomSnapshot|null=null,fail=false,hold=false,entered!:()=>void,release!:()=>void;
 const started=new Promise<void>(r=>{entered=r;});
 const gate=new Promise<void>(r=>{release=r;});
 const store={...createSupabaseStore("",""),enabled:true,
  async commitTradeSnapshot(_room:string,_version:number,snapshot:unknown){
   if(hold){entered();await gate;}
   if(fail)throw Error("injected storage failure");
   stored=structuredClone(snapshot) as PersistedRoomSnapshot;return true;
  },
  async loadRoomSnapshot<T>(){return stored as T|null;}
 };
 const c=new RoomCoordinator({engine:e,cache,supabase:store});
 try{
  await Promise.resolve();
  const player=team(e,"CSK").squad[0];
  hold=true;
  const listing=c.withTradeMutation(room,()=>e.listPlayerForTrade(room,{sellerTeamCode:"CSK",playerId:player.playerId,askingPriceLakh:400,participantId:"p-CSK"}));
  await started;
  assert.equal(e.getState(room).transfers?.length??0,0);
  release();const l=(await listing).transfers![0];hold=false;
  const a=(await c.withTradeMutation(room,()=>e.buyTradeListingDirect(room,{listingId:l.id,buyerTeamCode:"RCB",expectedPriceLakh:400,expectedRevision:l.revision??l.updatedAt,participantId:"p-RCB"}))).transfers![0].agreement!;
  const confirm=(code:string)=>()=>e.respondToTradeOffer(room,{listingId:l.id,offerId:a.id,actorTeamCode:code,action:"confirm",expectedPriceLakh:400,expectedRevision:a.id,participantId:"p-"+code});
  await c.withTradeMutation(room,confirm("RCB"));
  const before=e.exportRoomSnapshot(room);
  fail=true;
  await assert.rejects(c.withTradeMutation(room,confirm("CSK")),/storage recovery/);
  assert.deepEqual(e.exportRoomSnapshot(room),before);
  assert.equal(team(e,"CSK").squad[0].playerId,player.playerId);
  await assert.rejects(c.withRoomMutation(room,()=>{}),/uncertain/);
 }finally{await cache.close();}
});

 test("archive records both cash direction and transaction identity without exposing seat fingerprints",()=>{
 const e=setup(),p=swapPayload(e,-300),sw=e.proposeSwap(room,p).swaps![0];
 e.respondToSwap(room,{swapId:sw.id,actorTeamCode:"MI",action:"accept",expectedRevision:sw.revision,participantId:"p-MI"});
 const archive=projectArchive(e.endAuction(room,SYSTEM_ACTOR),null,null),trade=archive.trades.find(t=>t.id===sw.id)!;
 assert.equal(trade.kind,"swap");assert.equal(trade.cashPayer,"MI");assert.equal(trade.cashRecipient,"CSK");assert.equal(trade.priceLakh,300);
 const sheets=reportSheets(archive);
 assert.ok(sheets.find(s=>s.name==="Trades")!.rows.some(row=>row.includes(sw.id)&&row.includes(300)));
 assert.equal(archive.teams.reduce((n,t)=>n+t.tradeNetLakh,0),0);
 assert.equal(JSON.stringify(archive).includes("fromSeat"),false);
 });


test("mixed repeated swaps and cash transfers preserve every ledger and financial invariant",()=>{
 const e=setup(),before=e.exportRoomSnapshot(room)!;
 const purse=before.state.teams.reduce((n,t)=>n+t.purseLakh,0);
 const original=new Map(before.purchases.map(p=>[p.playerId,{price:p.auctionPriceLakh??p.priceLakh,team:p.auctionTeamCode??p.teamCode}]));
 for(let i=0;i<75;i++){
  const p=swapPayload(e,[0,20,-20,300,-300][i%5]),sw=e.proposeSwap(room,p).swaps![0];
  const accept={swapId:sw.id,actorTeamCode:"MI",action:"accept" as const,expectedRevision:sw.revision,participantId:"p-MI"};
  e.respondToSwap(room,accept);e.respondToSwap(room,accept);
  if(i%5===0){
   const id=team(e,"CSK").squad[0].playerId;
   for(const [seller,buyer] of [["CSK","MI"],["MI","CSK"]]){
    const l=e.listPlayerForTrade(room,{sellerTeamCode:seller,playerId:id,askingPriceLakh:400,participantId:"p-"+seller}).transfers![0];
    const a=e.buyTradeListingDirect(room,{listingId:l.id,buyerTeamCode:buyer,expectedPriceLakh:400,expectedRevision:l.revision??l.updatedAt,participantId:"p-"+buyer}).transfers![0].agreement!;
    for(const code of [buyer,seller])e.respondToTradeOffer(room,{listingId:l.id,offerId:a.id,actorTeamCode:code,action:"confirm",expectedPriceLakh:400,expectedRevision:a.id,participantId:"p-"+code});
   }
  }
  const snap=e.exportRoomSnapshot(room)!;
  assert.equal(snap.state.teams.reduce((n,t)=>n+t.purseLakh,0),purse);
  assert.equal(snap.state.teams.reduce((n,t)=>n+(t.tradeNetLakh??0),0),0);
  const all=snap.state.teams.flatMap(t=>t.squad);
  assert.equal(new Set(all.map(p=>p.playerId)).size,all.length);
  for(const t of snap.state.teams)assert.equal(t.purseLakh+t.spentLakh,before.state.teams.find(x=>x.code===t.code)!.purseLakh+before.state.teams.find(x=>x.code===t.code)!.spentLakh);
  for(const p of snap.purchases){
   assert.deepEqual(p,all.find(x=>x.playerId===p.playerId));
   assert.equal(p.auctionPriceLakh,original.get(p.playerId)?.price);
   assert.equal(p.auctionTeamCode,original.get(p.playerId)?.team);
  }
 }
 assert.equal(e.getState(room).swaps?.filter(s=>s.status==="accepted").length,75);
 assert.equal(e.getState(room).transfers?.filter(t=>t.status==="sold").length,30);
});

test("15-manager concurrent mixed cash trades, swaps, simultaneous bidding, and large history preserve all invariants", async () => {
 const bigRoom = "BIG15";
 const e = new AuctionEngine(data);
 e.createRoom(bigRoom, {
  startingPurseLakh: 12000,
  bidTimerSeconds: 15,
  bidIncrementLakh: 20,
  maxSquadSize: 25,
  maxOverseasPlayers: 8,
  auctionMode: "quick",
  extraTeams: [
   { code: "KTK", name: "Kochi" }, { code: "PWI", name: "Pune" },
   { code: "RPS", name: "Rising Pune" }, { code: "GL", name: "Gujarat Lions" }, { code: "DCH", name: "Deccan" },
  ],
 });
 const codes = e.getState(bigRoom).teams.map((t) => t.code);
 assert.equal(codes.length, 15);
 for (const code of codes) {
  e.joinRoom(bigRoom, { teamCode: code, participantId: `p-${code}`, managerName: `Mgr ${code}` });
 }
 e.start(bigRoom, SYSTEM_ACTOR);

 // Give each of the 15 teams 2 signed players
 for (let round = 0; round < 2; round++) {
  for (const code of codes) {
   if (e.getState(bigRoom).status === "ready") e.next(bigRoom, SYSTEM_ACTOR);
   e.bid(bigRoom, code, SYSTEM_ACTOR);
   e.tickRoom(bigRoom, e.getState(bigRoom).currentAuction!.deadlineAt + 1);
  }
 }
 if (e.getState(bigRoom).status === "ready") e.next(bigRoom, SYSTEM_ACTOR);
 // Active leading bid on CSK reserves CSK funds during trading
 e.bid(bigRoom, "CSK", SYSTEM_ACTOR);
 const activeBid = e.getState(bigRoom).currentAuction!;
 assert.equal(activeBid.highestTeamCode, "CSK");

 const cache = await createCacheClient("");
 const coordinator = new RoomCoordinator({ engine: e, cache, supabase: createSupabaseStore("", "") });
 const initialPurseTotal = e.getState(bigRoom).teams.reduce((n, t) => n + t.purseLakh, 0);

 try {
  // Verify live-bid reservation prevents CSK from over-spending via cash trade or swap
  const miPlayer = e.getState(bigRoom).teams.find((t) => t.code === "MI")!.squad[0];
  const overBudgetPrice = e.getState(bigRoom).teams.find((t) => t.code === "CSK")!.purseLakh - activeBid.currentBidLakh + 20;
  const overList = e.listPlayerForTrade(bigRoom, { sellerTeamCode: "MI", playerId: miPlayer.playerId, askingPriceLakh: Math.min(50000, overBudgetPrice), participantId: "p-MI" }).transfers![0];
  assert.throws(() => e.buyTradeListingDirect(bigRoom, { listingId: overList.id, buyerTeamCode: "CSK", expectedPriceLakh: overList.askingPriceLakh, expectedRevision: overList.revision, participantId: "p-CSK" }), /reserving the live bid/);
  e.cancelTradeListing(bigRoom, { listingId: overList.id, sellerTeamCode: "MI", expectedRevision: overList.revision, participantId: "p-MI" });

  // Unauthorized actor & cross-room rejections
  assert.throws(() => e.proposeSwap(bigRoom, { fromTeamCode: "MI", fromPlayerId: miPlayer.playerId, toTeamCode: "RCB", toPlayerId: e.getState(bigRoom).teams.find((t) => t.code === "RCB")!.squad[0].playerId, cashDeltaLakh: 0, reviewedTerms: true, participantId: "p-RR" }), /manager/);
  assert.throws(() => e.listPlayerForTrade("STARTER", { sellerTeamCode: "MI", playerId: miPlayer.playerId, askingPriceLakh: 200, participantId: "p-MI" }));

  // Concurrent mixed trades & swaps across 14 non-bidding teams + large history
  const tasks: Promise<unknown>[] = [];
  for (let idx = 1; idx < codes.length; idx += 2) {
   if (idx + 1 >= codes.length) break;
   const aCode = codes[idx];
   const bCode = codes[idx + 1];
   tasks.push(
    coordinator.withTradeMutation(bigRoom, () => {
     const aPlayer = e.getState(bigRoom).teams.find((t) => t.code === aCode)!.squad[0];
     const bPlayer = e.getState(bigRoom).teams.find((t) => t.code === bCode)!.squad[0];
     const sw = e.proposeSwap(bigRoom, {
      fromTeamCode: aCode,
      fromPlayerId: aPlayer.playerId,
      toTeamCode: bCode,
      toPlayerId: bPlayer.playerId,
      cashDeltaLakh: idx % 4 === 1 ? 100 : -100,
      reviewedTerms: true,
      participantId: `p-${aCode}`,
     }).swaps![0];
     return e.respondToSwap(bigRoom, {
      swapId: sw.id,
      actorTeamCode: bCode,
      action: "accept",
      expectedRevision: sw.revision,
      participantId: `p-${bCode}`,
     });
    }),
   );
  }
  const results = await Promise.allSettled(tasks);
  assert.ok(results.every((r) => r.status === "fulfilled"));

  // Build large history (60 negotiated/cancelled/completed entries)
  for (let i = 0; i < 60; i++) {
   const nonBidding = e.getState(bigRoom).teams.filter((t) => t.code !== "CSK");
   const sellerTeam = nonBidding.find((t) => t.squad.length > 0)!;
   const buyerTeam = nonBidding.find((t) => t.code !== sellerTeam.code && t.squad.length < t.maxSquadSize)!;
   const sellerCode = sellerTeam.code;
   const buyerCode = buyerTeam.code;
   const sellerPlayer = sellerTeam.squad.find((p) => !p.isOverseas) ?? sellerTeam.squad[0];
   const listed = e.listPlayerForTrade(bigRoom, { sellerTeamCode: sellerCode, playerId: sellerPlayer.playerId, askingPriceLakh: 250, allowNegotiation: true, participantId: `p-${sellerCode}` }).transfers![0];
   if (i % 2 === 0) {
    const offered = e.submitTradeOffer(bigRoom, { listingId: listed.id, buyerTeamCode: buyerCode, offerPriceLakh: 220, expectedRevision: listed.revision, participantId: `p-${buyerCode}` }).transfers![0];
    const offer = offered.offers[0];
    const agreed = e.respondToTradeOffer(bigRoom, { listingId: listed.id, offerId: offer.id, actorTeamCode: sellerCode, action: "accept", expectedPriceLakh: 220, expectedRevision: offer.revision, participantId: `p-${sellerCode}` }).transfers![0].agreement!;
    e.respondToTradeOffer(bigRoom, { listingId: listed.id, offerId: agreed.id, actorTeamCode: buyerCode, action: "confirm", expectedPriceLakh: 220, expectedRevision: agreed.id, participantId: `p-${buyerCode}` });
    e.respondToTradeOffer(bigRoom, { listingId: listed.id, offerId: agreed.id, actorTeamCode: sellerCode, action: "confirm", expectedPriceLakh: 220, expectedRevision: agreed.id, participantId: `p-${sellerCode}` });
   } else {
    e.cancelTradeListing(bigRoom, { listingId: listed.id, sellerTeamCode: sellerCode, expectedRevision: listed.revision, participantId: `p-${sellerCode}` });
   }
  }

  const finalSnap = e.exportRoomSnapshot(bigRoom)!;
  assert.equal(finalSnap.state.teams.reduce((n, t) => n + t.purseLakh, 0), initialPurseTotal);
  assert.equal(finalSnap.state.teams.reduce((n, t) => n + (t.tradeNetLakh ?? 0), 0), 0);
  const allSquadPlayers = finalSnap.state.teams.flatMap((t) => t.squad);
  assert.equal(new Set(allSquadPlayers.map((p) => p.playerId)).size, allSquadPlayers.length);
  assert.equal(finalSnap.purchases.length, allSquadPlayers.length);
  assert.ok((finalSnap.state.transfers?.length ?? 0) >= 60);
  assert.ok((finalSnap.state.swaps?.length ?? 0) >= 7);
 } finally {
  await coordinator.close();
  await cache.close();
 }
});

test("definitive trade rejection releases pending barrier without publishing candidate", async () => {
 const e=setup(),cache=await createCacheClient("");
 const store={...createSupabaseStore("",""),enabled:true,async commitTradeSnapshot(){return false;}};
 const coordinator=new RoomCoordinator({engine:e,cache,supabase:store});
 try {
  const before=e.exportRoomSnapshot(room);
  const player=team(e,"CSK").squad[0];
  await assert.rejects(coordinator.withTradeMutation(room,()=>e.listPlayerForTrade(room,{sellerTeamCode:"CSK",playerId:player.playerId,askingPriceLakh:400,participantId:"p-CSK"})),/Trade rejected by storage/);
  assert.deepEqual(e.exportRoomSnapshot(room),before);
  assert.equal(await cache.getPendingTrade?.(room),null);
  await coordinator.withRoomMutation(room,()=>{});
 } finally {await coordinator.close();await cache.close();}
});
