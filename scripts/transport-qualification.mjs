import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,copyFileSync,rmSync} from "node:fs";
import {tmpdir,cpus,availableParallelism} from "node:os";
import {resolve,join} from "node:path";
import {Redis} from "ioredis";
const base=process.argv[2],experiment=process.argv[3],storage=process.argv[4],seed=Number(process.argv[5]),rounds=Number(process.argv[6]||3);
for(const sha of [base,experiment])assert.match(sha||"",/^[a-f0-9]{40}$/);
assert.ok(["memory","redis"].includes(storage)&&[0,12].includes(seed));
assert.ok(Number.isInteger(rounds)&&rounds>=3&&rounds<=7);
assert.equal(process.env.CI,"true");assert.equal(process.env.BOUNDARY_DISPOSABLE_REDIS,"1");
const url=process.env.TEST_REDIS_URL;assert.equal(url,"redis://127.0.0.1:6379/12");
const root=process.cwd(),tmp=mkdtempSync(join(tmpdir(),"boundary-transport-")),lab=join(tmp,"worktree");
const npm=process.platform==="win32"?"npm.cmd":"npm";
function cmd(c,args,cwd=root,timeout=120000,env=process.env){
 const r=spawnSync(c,args,{cwd,env,encoding:"utf8",timeout,maxBuffer:8*1024*1024,shell:process.platform==="win32"&&c===npm});
 if(r.status!==0)throw Error(c+" "+args.join(" ")+"\n"+r.stdout+"\n"+r.stderr+"\n"+r.error);
 return r.stdout;
}
const ab=["apps/server/src/http/roomRoutes.ts","apps/server/src/auction/engine.ts","apps/server/src/ws/socketGateway.ts"];
const c=["apps/server/src/infra/redisCache.ts","apps/server/src/infra/roomCoordinator.ts"];
const files=[...ab,...c];
const variants={baseline:{files:[],compression:"default"},AB:{files:ab,compression:"default"},C:{files:c,compression:"default"},D:{files:[],compression:"fast"},CD:{files:c,compression:"fast"},ABD:{files:ab,compression:"fast"},T:{files:[],compression:"threshold"},off:{files:[],compression:"off"}};
const sweep={baseline:variants.baseline,t3072:{files:[],compression:"t3072"},t4096:{files:[],compression:"t4096"},t5120:{files:[],compression:"t5120"},t6144:{files:[],compression:"t6144"},t7168:{files:[],compression:"t7168"},q8:{files:[],compression:"q8"},q16:{files:[],compression:"q16"},q32:{files:[],compression:"q32"}};
const selected={baseline:variants.baseline,selected:{files:[],compression:"selected"}};
const activeVariants=process.env.LAB_SELECTED==="1"?selected:process.env.LAB_SWEEP==="1"?sweep:variants;
const names=Object.keys(activeVariants),median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
const work={cache:storage,seed,rooms:seed?10:5,participants:seed?10:6};
let redis,added=false;
try{
 cmd("git",["worktree","add","--detach",lab,base]);added=true;
 assert.deepEqual(readFileSync(join(lab,"package-lock.json")),readFileSync(join(root,"package-lock.json")));
 cmd(npm,["ci","--no-audit","--no-fund"],lab,240000);
 copyFileSync(join(root,"scripts/transport-process-load.mjs"),join(lab,"scripts/transport-process-load.mjs"));
 copyFileSync(join(root,"apps/server/src/ws/socketCompression.ts"),join(lab,"apps/server/src/ws/socketCompression.ts"));
 const original=new Map(files.map(p=>[p,readFileSync(resolve(lab,p))]));
 const optimized=new Map(files.map(p=>[p,cmd("git",["show",experiment+":"+p])]));
 if(storage==="redis")redis=new Redis(url);
 console.log(JSON.stringify({experiment:process.env.LAB_SELECTED==="1"?"selected-compression":process.env.LAB_SWEEP==="1"?"compression-sweep":"compression-factorial",base,experimentRef:experiment,head:cmd("git",["rev-parse","HEAD"]).trim(),node:process.version,cpu:cpus()[0]?.model,parallelism:availableParallelism(),rounds,work}));
 const samples=Object.fromEntries(names.map(n=>[n,[]]));
 async function run(name){
  const v=activeVariants[name];for(const p of files)writeFileSync(resolve(lab,p),(v.files.includes(p)?optimized:original).get(p));
  if(redis)await redis.flushdb();
  // Selected variant must run the exact PR source, not the baseline plus a helper.
  const runDir=process.env.LAB_SELECTED==="1"&&name==="selected"?root:lab;
  const out=cmd(process.execPath,["--import","tsx","scripts/transport-process-load.mjs","--rooms",String(work.rooms),"--participants",String(work.participants),"--seed",String(work.seed)],runDir,90000,{...process.env,LAB_REDIS_URL:redis?url:"",LAB_COMPRESSION:v.compression,LAB_SELECTED_CONCURRENCY:storage==="redis"?"32":"4"});
  const line=out.split(/\r?\n/).find(l=>l.startsWith('{"lab":true'));assert.ok(line,out);
  const s=JSON.parse(line);assert.equal(s.bids,work.rooms*12);assert.equal(s.clients,work.rooms*work.participants);return s;
 }
 for(let i=0;i<rounds;i++){
  const order=names.map((_,j)=>names[(i*3+j)%names.length]);if(i%2)order.reverse();
  for(const n of order)samples[n].push(await run(n));
  console.log(JSON.stringify({round:i+1,work,order,samples:Object.fromEntries(names.map(n=>[n,samples[n][i]]))}));
 }
 for(const n of names){
  const metrics=Object.fromEntries(["p50","p95","p99","reconnectP95","restP95","creationP95","wall","snapshotBytes","serverRss","serverHeap","serverCpuMs","serverEventLoopP99","wsBytes"].map(k=>{
   const a=samples.baseline.map(s=>s[k]),b=samples[n].map(s=>s[k]);assert.ok(a.concat(b).every(Number.isFinite),k);
   const before=median(a),after=median(b);
   return [k,{before,after,changePct:before?100*(after/before-1):null,pairedWins:b.filter((v,i)=>v<a[i]).length}];
  }));
  console.log(JSON.stringify({compressionResult:true,variant:n,work,latencyFailures:samples[n].filter(s=>!s.latencyGatePassed).length,metrics}));
 }
 if(process.env.LAB_SELECTED==="1"){
  // The default stays unchanged. Opt-in must not be described as universally faster.
  // Report actual violations; correctness/ack counts remain hard failures in the fixture.
  const base=samples.baseline,head=samples.selected;
  const regressions=[];
  for(const [key,relative,absolute] of [["p95",.15,2],["p99",.15,2],["restP95",.15,2],["reconnectP95",.15,10],["wall",.10,10],["serverRss",.10,5],["serverCpuMs",.10,10],["serverEventLoopP99",.20,5],["wsBytes",.05,10000]]){
   const a=median(base.map(s=>s[key])),b=median(head.map(s=>s[key]));
   if(b>a*(1+relative)&&b-a>absolute)regressions.push({key,before:a,after:b});
  }
  const passed=head.every(s=>s.latencyGatePassed)&&!regressions.length;
  console.log(JSON.stringify({selectedAcceptance:true,work,passed,regressions,latencyFailures:head.filter(s=>!s.latencyGatePassed).length}));
  // No production enablement on a failing diagnostic. Keep CI reporting measurements rather than masking them.
 }
 // Diagnostic workflow reports all results; a candidate must pass every latency gate
 // in a subsequent exact-head qualification before merge. No threshold is waived.
}finally{
 if(redis)await redis.quit();
 if(added)try{cmd("git",["worktree","remove","--force",lab]);}catch(e){console.error(String(e));}
 rmSync(tmp,{recursive:true,force:true});
}
