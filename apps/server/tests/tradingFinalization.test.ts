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
