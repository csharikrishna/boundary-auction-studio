import assert from "node:assert/strict";
import {createCacheClient} from "../apps/server/src/infra/redisCache.js";
import {AuctionEngine} from "../apps/server/src/auction/engine.js";
import {DataRepository} from "../apps/server/src/data/repository.js";
import {RoomCoordinator} from "../apps/server/src/infra/roomCoordinator.js";
import {createSupabaseStore} from "../apps/server/src/infra/supabaseStore.js";
import {SYSTEM_ACTOR} from "../apps/server/src/auction/actor.js";
async function main(){
const url=process.env.TEST_REDIS_URL;
if(!url)throw Error("Disposable TEST_REDIS_URL is required.");
const a=await createCacheClient(url),b=await createCacheClient(url);
const room="REDISQA",key="boundary:room:"+room,lock="boundary:lock:"+room;
const seed=await new DataRepository().load(),e1=new AuctionEngine(seed),e2=new AuctionEngine(seed),supabase=createSupabaseStore("","");
const c1=new RoomCoordinator({engine:e1,cache:a,supabase,instanceId:"release-a"}),c2=new RoomCoordinator({engine:e2,cache:b,supabase,instanceId:"release-b"});
try{
 assert.equal(a.mode,"redis");assert.ok(a.isConnected());assert.ok(b.isConnected());
 assert.ok(await a.acquireLock(lock,"owner-a",5000));
 assert.equal(await b.acquireLock(lock,"owner-b",5000),false);
 assert.equal(await b.commitRoomSnapshot!(key,lock,"owner-b",{state:{version:1,status:"active"}},60),false);
 assert.equal(await a.commitRoomSnapshot!(key,lock,"owner-a",{state:{version:2,status:"active"}},60),true);
 assert.equal(await a.commitRoomSnapshot!(key,lock,"owner-a",{state:{version:1,status:"active"}},60),false);
 assert.equal(await a.commitRoomSnapshot!(key,lock,"owner-a",{state:{version:2,status:"active",conflict:true}},60),false);
 assert.equal(await a.commitRoomSnapshot!(key,lock,"owner-a",{state:{status:"active",version:2}},60),true);
 await b.setJson(key,{state:{version:2,status:"active",conflict:true}},60);
 assert.deepEqual(await b.getSharedJson!(key),{state:{version:2,status:"active"}});
 assert.equal(await b.getRoomSnapshotIfNewer!(key,2),null);
 assert.deepEqual(await b.readRoomForMutation!(room,2),{pending:null,snapshot:null});
 assert.deepEqual(await b.readRoomForMutation!(room,1),{pending:null,snapshot:{state:{version:2,status:"active"}}});
 assert.equal(await a.markPendingTrade!(room,lock,"owner-a",{state:{version:3,status:"active"}}),true);
 assert.deepEqual(await b.readRoomForMutation!(room,1),{pending:{state:{version:3,status:"active"}},snapshot:null});
 assert.equal(await a.clearPendingTrade!(room,lock,"owner-a"),true);
 assert.equal(await b.getRoomSnapshotIfNewer!(key,3),null);
 assert.deepEqual(await b.getRoomSnapshotIfNewer!(key,1),{state:{version:2,status:"active"}});
 assert.equal(await b.getRoomSnapshotIfNewer!("boundary:room:MISSINGQA",0),null);
 await a.releaseLock(lock,"owner-a");await a.del(key);
 await c1.init();await c2.init();
 await c1.withRoomMutation(room,()=>e1.createRoom(room,{startingPurseLakh:12000,bidTimerSeconds:10,bidIncrementLakh:20,maxSquadSize:25,maxOverseasPlayers:8,auctionMode:"quick"}));
 const snap=await b.getSharedJson!<NonNullable<ReturnType<AuctionEngine["exportRoomSnapshot"]>>>(key);assert.ok(snap);
 e2.hydrateRoomSnapshot(snap);
 assert.equal(await b.getRoomSnapshotIfNewer!(key,snap.state.version??0),null);
 console.log("Unchanged Redis room pre-read avoids "+Buffer.byteLength(JSON.stringify(snap))+" snapshot JSON bytes (quick mode; protocol overhead excluded).");
 await c1.withRoomMutation(room,()=>e1.start(room,SYSTEM_ACTOR));
 const lot=e1.getState(room).currentAuction!;
 const bids=await Promise.allSettled([c1.withRoomMutation(room,()=>e1.bid(room,"CSK",SYSTEM_ACTOR,{playerId:lot.player.id,amountLakh:lot.nextBidLakh!}),{bid:true}),c2.withRoomMutation(room,()=>e2.bid(room,"MI",SYSTEM_ACTOR,{playerId:lot.player.id,amountLakh:lot.nextBidLakh!}),{bid:true})]);
 assert.equal(bids.filter(x=>x.status==="fulfilled").length,1);
 const after=await a.getSharedJson!<NonNullable<ReturnType<AuctionEngine["exportRoomSnapshot"]>>>(key);assert.equal(after?.state.currentAuction?.bidCount,1);
 console.log("Real Redis: exclusive lock, ownership fence, stale version rejection and two-coordinator concurrent bid passed.");
}finally{await c1.close();await c2.close();await a.del(key);await a.del(lock);await a.close();await b.close();}

}
main().catch(error=>{console.error(error);process.exitCode=1;});
