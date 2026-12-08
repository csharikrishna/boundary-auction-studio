import assert from "node:assert/strict";
import test from "node:test";
import {DataRepository} from "../src/data/repository.js";
import {AuctionEngine} from "../src/auction/engine.js";
import {SYSTEM_ACTOR} from "../src/auction/actor.js";
import {AuditQueue} from "../src/infra/auditQueue.js";
import {ResourceMonitor} from "../src/infra/resourceMonitor.js";
import {queryRoomPool} from "../src/auction/poolQuery.js";
const seed=await new DataRepository().load();
test("pool pagination preserves canonical order, exact group progress and cross-page shortlists",()=>{
 const e=new AuctionEngine(seed);
 const all=e.getPool("STARTER",{status:"all"});
 const queue=e.exportRoomSnapshot("STARTER")!.queue!;
 assert.equal(all.total,queue.length);
 assert.equal(all.sets?.reduce((sum,s)=>sum+s.total,0),queue.length);
 for(let offset=0;offset<queue.length;offset+=24){
  const page=e.getPool("STARTER",{status:"all",offset,limit:24});
  assert.deepEqual(page.items.map(p=>p.id),queue.slice(offset,offset+24).map(p=>p.id));
 }
 const sample=queue.filter(p=>p.isOverseas).slice(-5);
 const shortlisted=e.getPool("STARTER",{status:"all",origin:"overseas",ids:sample.map(p=>p.id)});
 assert.deepEqual(shortlisted.items.map(p=>p.id),sample.map(p=>p.id));
 assert.equal(e.getPool("STARTER",{status:"all",ids:[]}).total,0);
 for(const set of all.sets??[]){
  const group=e.getPool("STARTER",{status:"all",set:set.name});
  assert.equal(group.total,set.total);assert.ok(group.items.every(p=>p.set===set.name));
 }
 const os=e.getPool("STARTER",{status:"all",origin:"overseas",category:"bowler"});
 assert.equal(os.total,queue.filter(p=>p.isOverseas&&p.role.toLowerCase().includes("bowl")).length);
 e.start("STARTER",SYSTEM_ACTOR);
 assert.equal(e.getPool("STARTER").items[0].poolStatus,"active");
 e.bid("STARTER","CSK",SYSTEM_ACTOR);
 const lot=e.getState("STARTER").currentAuction!;
 e.tickRoom("STARTER",lot.deadlineAt+1);
 const sold=e.getPool("STARTER",{status:"sold"});
 assert.equal(sold.items[0].id,lot.player.id);
 assert.equal(sold.sets?.find(s=>s.name===lot.player.set)?.sold,1);
});
test("FIFO preserves order and drops consumed references across compactions",()=>{
 const q=new AuditQueue<number>();
 for(let i=0;i<3000;i++)q.push(i);
 for(let i=0;i<2500;i++){assert.equal(q.peek(),i);assert.equal(q.shift(),i);}
 for(let i=3000;i<3500;i++)q.push(i);
 for(let i=2500;i<3500;i++)assert.equal(q.shift(),i);
 assert.equal(q.length,0);assert.equal(q.peek(),undefined);assert.equal(q.shift(),undefined);
});
test("sorted pages still match full catalogue reference sorting",()=>{
 const e=new AuctionEngine(seed),s=e.exportRoomSnapshot("STARTER")!,queue=s.queue!;
 for(const sortBy of ["base-desc","base-asc","name","matches"]){
  const expected=[...queue].sort((a,b)=>sortBy==="base-desc"?b.basePrice-a.basePrice||a.auctionIndex-b.auctionIndex:sortBy==="base-asc"?a.basePrice-b.basePrice||a.auctionIndex-b.auctionIndex:sortBy==="name"?a.name.localeCompare(b.name):(b.stats?.matches??0)-(a.stats?.matches??0)||a.auctionIndex-b.auctionIndex);
  const got=queryRoomPool(s.state,queue,s.purchases,s.unsoldIndices,{status:"all",sortBy,offset:24,limit:24});
  assert.deepEqual(got.items.map(p=>p.id),expected.slice(24,48).map(p=>p.id));
 }
});

test("capped/uncapped pool filters and ResourceMonitor Render Free Tier telemetry remain accurate and bounded",()=>{
 const e=new AuctionEngine(seed),queue=e.exportRoomSnapshot("STARTER")!.queue!;
 const capped=e.getPool("STARTER",{status:"all",capped:"capped",origin:"domestic"});
 assert.equal(capped.total,queue.filter(p=>p.isCapped&&!p.isOverseas).length);
 const uncapped=e.getPool("STARTER",{status:"all",capped:"uncapped",category:"bowler"});
 assert.equal(uncapped.total,queue.filter(p=>!p.isCapped&&p.role.toLowerCase().includes("bowl")).length);

 const mon=new ResourceMonitor(()=>({activeRooms:3,activeSockets:25}),false,()=>12000);
 try{
  mon.recordHttpBandwidth(1200,8400);
  mon.recordWsBytes(0,16000);
  for(let i=0;i<70;i++)mon.sample(true);
  const snap=mon.sample(false);
  assert.equal(snap.history.length,60);
  assert.equal(snap.totals.inBytes,1200);
  assert.equal(snap.totals.outBytes,36400);
  assert.equal(snap.totals.supabaseRequestBodyBytes,12000);
  assert.equal(snap.totals.measurement,"logical-payload-estimate");
  assert.equal(snap.totals.wsBroadcastBytes,16000);
  assert.equal(snap.current.activeRooms,3);
  assert.equal(snap.current.activeSockets,25);
  assert.equal(snap.renderFreeTier.limits.ramMb,512);
  assert.equal(snap.renderFreeTier.limits.outboundMonthlyGb,Number(process.env.RENDER_OUTBOUND_MONTHLY_GB)||5);
  assert.ok(snap.cloudflareOffload.some(r=>r.includes("CDN_BASE_URL")));
 }finally{
  mon.stop();
 }
});
