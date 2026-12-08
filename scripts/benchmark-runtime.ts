import {performance} from "node:perf_hooks";
import {DataRepository} from "../apps/server/src/data/repository.js";
import {AuctionEngine} from "../apps/server/src/auction/engine.js";
import {queryRoomPool} from "../apps/server/src/auction/poolQuery.js";
async function main(){
const old=(await import("../apps/server/src/auction/.baselinePoolQuery.js")).queryRoomPool as typeof queryRoomPool;
const seed=await new DataRepository().load();
const engine=new AuctionEngine(seed),s=engine.exportRoomSnapshot("STARTER")!,queue=s.queue!;
function run(fn:typeof queryRoomPool,iterations:number,sortBy:string){
 const start=performance.now();
 for(let i=0;i<iterations;i++)fn(s.state,queue,s.purchases,s.unsoldIndices,{status:"all",sortBy,limit:24,offset:(i%10)*24});
 return performance.now()-start;
}
for(const sort of ["order","name"]){
 run(old,300,sort);run(queryRoomPool,300,sort);
 const before:number[]=[],after:number[]=[];
 for(let k=0;k<5;k++){if(k%2){after.push(run(queryRoomPool,1500,sort));before.push(run(old,1500,sort));}else{before.push(run(old,1500,sort));after.push(run(queryRoomPool,1500,sort));}}
 const med=(a:number[])=>a.sort((x,y)=>x-y)[2];
 console.log(JSON.stringify({benchmark:"pool-query",rows:queue.length,sort,iterations:1500,baselineMs:med(before),optimizedMs:med(after),ratio:med(after)/med(before)}));
}
console.log(JSON.stringify({benchmark:"snapshot-wire-size",bytes:Buffer.byteLength(JSON.stringify(s)),unchangedSnapshotReadBytes:0,excludingRedisProtocolOverhead:true}));
const before=old(s.state,queue,s.purchases,s.unsoldIndices,{status:"all"}),after=queryRoomPool(s.state,queue,s.purchases,s.unsoldIndices,{status:"all"});
console.log(JSON.stringify({benchmark:"pool-response-bytes",baseline:Buffer.byteLength(JSON.stringify(before)),withSetMetadata:Buffer.byteLength(JSON.stringify(after))}));

}
main().catch(error=>{console.error(error);process.exitCode=1;});
