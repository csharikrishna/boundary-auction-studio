import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { AuctionEngine } from "../apps/server/src/auction/engine.js";
import { DataRepository } from "../apps/server/src/data/repository.js";
import { RoomCoordinator } from "../apps/server/src/infra/roomCoordinator.js";
import { createCacheClient } from "../apps/server/src/infra/redisCache.js";
import { createSupabaseStore } from "../apps/server/src/infra/supabaseStore.js";
import { issueParticipantCredential } from "../apps/server/src/infra/participantSession.js";

async function main() {
  const {values}=parseArgs({options:{cycles:{type:"string",default:"100"},seconds:{type:"string",default:"0"}}});
  const count=Number(values.cycles),duration=Number(values.seconds);
  assert.ok(Number.isSafeInteger(count)&&count>=1&&count<=3600,"cycles must be 1–3600");
  assert.ok(Number.isSafeInteger(duration)&&duration>=0&&duration<=3600,"seconds must be 0–3600");
  assert.ok(global.gc,"Run with --expose-gc");
  const engine=new AuctionEngine(await new DataRepository().load());
  const cache=await createCacheClient("");
  const coordinator=new RoomCoordinator({engine,cache,supabase:createSupabaseStore("",""),instanceId:"lifecycle-soak"});
  const baselineRooms=engine.getRoomCount();
  const delay=monitorEventLoopDelay({resolution:10});
  const settings={bidTimerSeconds:60,startingPurseLakh:12000,bidIncrementLakh:20,maxSquadSize:25,maxOverseasPlayers:8,auctionMode:"quick" as const,bidIncrementMode:"ipl" as const,autoAdvanceSeconds:2,aiBotsEnabled:false,isTestRoom:true};
  function memory(){global.gc!();const m=process.memoryUsage();return {heapMb:m.heapUsed/1048576,rssMb:m.rss/1048576,externalMb:m.external/1048576};}
  let completed=0, bids=0;
  async function cycle(i:number){
    const id="SOAK"+i.toString(36).toUpperCase().padStart(5,"0");
    const host=issueParticipantCredential(id),peer=issueParticipantCredential(id);
    await coordinator.withRoomMutation(id,()=>{
      engine.createRoom(id,settings);
      engine.joinRoom(id,{participantId:host,managerName:"Soak Host",teamCode:"CSK",connected:true});
      engine.joinRoom(id,{participantId:peer,managerName:"Soak Peer",teamCode:"MI",connected:true});
    },{skipPreRead:true});
    await coordinator.withRoomMutation(id,()=>engine.start(id,host));
    for(const [pid,team] of [[host,"CSK"],[peer,"MI"]]){
      const lot=engine.getState(id).currentAuction!;
      await coordinator.withRoomMutation(id,()=>engine.bidRealtime(id,team,pid,{playerId:lot.player.id,amountLakh:lot.nextBidLakh??lot.player.basePrice}),{bid:true});
      bids++;
    }
    await coordinator.withRoomMutation(id,()=>engine.endAuction(id,host));
    const final=engine.getState(id);
    assert.equal(final.status,"complete");
    assert.equal(final.teams.find(t=>t.code==="MI")?.squad.length,1);
    await coordinator.withRoomMutation(id,()=>engine.disbandRoom(id,"Local soak cleanup"));
    assert.equal(engine.hasRoom(id),false);
    assert.equal(engine.getRoomCount(),baselineRooms);
    assert.equal(await cache.getJson("boundary:room:"+id),null);
    assert.equal(await cache.isRoomDisbanded?.(id),true);
    completed++;
  }
  try {
    // Warm startup allocations before recording post-GC baseline.
    for(let i=0;i<5;i++)await cycle(i);
    completed=0;bids=0;
    const before=memory(),start=performance.now();
    delay.enable();
    let peakHeap=before.heapMb,peakRss=before.rssMb;
    for(let i=0;i<count;i++){
      await cycle(i+5);
      if(duration)await sleep(Math.max(0,start+(i+1)*duration*1000/count-performance.now()));
      else if(i%10===0)await sleep(1);
      if((i+1)%Math.max(1,Math.floor(count/10))===0){
        const m=memory();peakHeap=Math.max(peakHeap,m.heapMb);peakRss=Math.max(peakRss,m.rssMb);
        console.log(JSON.stringify({cycles:completed,elapsedMs:Math.round(performance.now()-start),...m,activeRooms:engine.getRoomCount()}));
      }
    }
    const after=memory();
    assert.equal(completed,count);assert.equal(bids,count*2);
    console.log(JSON.stringify({workload:"local-memory-coordinator-lifecycle",cycles:completed,bids,wallMs:Math.round(performance.now()-start),before,after,peakSampledHeapMb:peakHeap,peakSampledRssMb:peakRss,heapDeltaMb:after.heapMb-before.heapMb,eventLoopP99Ms:delay.percentile(99)/1e6,activeRooms:engine.getRoomCount(),baselineRooms,retainedTombstones:"Expected until configured TTL; no hosted capacity or leak certification"}));
  } finally {delay.disable();await coordinator.close();await cache.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
