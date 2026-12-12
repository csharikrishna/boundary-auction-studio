import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,copyFileSync,rmSync} from "node:fs";
import {tmpdir,cpus,availableParallelism} from "node:os";
import {resolve,join} from "node:path";
import {Redis} from "ioredis";
const baseline=process.argv[2];assert.match(baseline||"",/^[a-f0-9]{40}$/);
const rounds=Number(process.argv[3]||5);assert.ok(Number.isInteger(rounds)&&rounds>=3&&rounds<=7);
// This workflow owns its Redis service. No local/shared/production Redis is accepted.
assert.equal(process.env.CI,"true");assert.equal(process.env.BOUNDARY_DISPOSABLE_REDIS,"1");
const url=process.env.TEST_REDIS_URL;assert.equal(url,"redis://127.0.0.1:6379/12");
const root=process.cwd(),tmp=mkdtempSync(join(tmpdir(),"boundary-confirm-")),lab=join(tmp,"worktree");
const npm=process.platform==="win32"?"npm.cmd":"npm";
function cmd(c,args,cwd=root,timeout=120000,env=process.env){
 const r=spawnSync(c,args,{cwd,env,encoding:"utf8",timeout,maxBuffer:8*1024*1024,shell:process.platform==="win32"&&c===npm});
 if(r.status!==0)throw Error(c+" "+args.join(" ")+"\n"+r.stdout+"\n"+r.stderr+"\n"+r.error);
 return r.stdout;
}
const ab=["apps/server/src/http/roomRoutes.ts","apps/server/src/auction/engine.ts","apps/server/src/ws/socketGateway.ts"];
const c=["apps/server/src/infra/redisCache.ts","apps/server/src/infra/roomCoordinator.ts"];
const files=[...ab,...c],variants={baseline:[],AB:ab,C:c},names=Object.keys(variants);
const median=a=>[...a].sort((x,y)=>x-y)[Math.floor(a.length/2)];
let redis;let added=false;
try{
 cmd("git",["worktree","add","--detach",lab,baseline]);added=true;
 assert.deepEqual(readFileSync(join(lab,"package-lock.json")),readFileSync(join(root,"package-lock.json")));
 cmd(npm,["ci","--no-audit","--no-fund"],lab,240000);
 copyFileSync(join(root,"scripts/transport-process-load.mjs"),join(lab,"scripts/transport-process-load.mjs"));
 const original=new Map(files.map(p=>[p,readFileSync(resolve(lab,p))]));
 const optimized=new Map(files.map(p=>[p,readFileSync(resolve(root,p))]));
 redis=new Redis(url);
 console.log(JSON.stringify({confirmation:"transport",baseline,head:cmd("git",["rev-parse","HEAD"]).trim(),node:process.version,cpu:cpus()[0]?.model,parallelism:availableParallelism(),rounds}));
 for(const work of [{cache:"memory",seed:0,rooms:5,participants:6},{cache:"memory",seed:12,rooms:10,participants:10},{cache:"redis",seed:0,rooms:5,participants:6},{cache:"redis",seed:12,rooms:10,participants:10}]){
  const samples=Object.fromEntries(names.map(n=>[n,[]]));
  async function run(name){
   for(const p of files)writeFileSync(resolve(lab,p),(variants[name].includes(p)?optimized:original).get(p));
   if(work.cache==="redis")await redis.flushdb();
   const out=cmd(process.execPath,["--import","tsx","scripts/transport-process-load.mjs","--rooms",String(work.rooms),"--participants",String(work.participants),"--seed",String(work.seed)],lab,90000,{...process.env,LAB_REDIS_URL:work.cache==="redis"?url:""});
   const line=out.split(/\r?\n/).find(l=>l.startsWith('{"lab":true'));assert.ok(line,out);
   const s=JSON.parse(line);assert.equal(s.bids,work.rooms*12);assert.equal(s.clients,work.rooms*work.participants);return s;
  }
  for(let i=0;i<rounds;i++){
   const order=names.map((_,j)=>names[(i+j)%names.length]);if(i%2)order.reverse();
   for(const n of order)samples[n].push(await run(n));
   console.log(JSON.stringify({round:i+1,work,order,samples:Object.fromEntries(names.map(n=>[n,samples[n][i]]))}));
  }
  for(const n of names.slice(1)){
   const metrics=Object.fromEntries(["p50","p95","p99","reconnectP95","restP95","creationP95","wall","snapshotBytes","serverRss","serverHeap","serverCpuMs","serverEventLoopP99"].map(k=>{
    const a=samples.baseline.map(s=>s[k]),b=samples[n].map(s=>s[k]);assert.ok(a.concat(b).every(Number.isFinite),k);
    const before=median(a),after=median(b);
    return [k,{before,after,changePct:before?100*(after/before-1):null,pairedWins:b.filter((v,i)=>v<a[i]).length,pairedDelta:median(b.map((v,i)=>v-a[i]))}];
   }));
   console.log(JSON.stringify({confirmed:true,variant:n,work,metrics}));
  }
 }
}finally{
 if(redis)await redis.quit();
 if(added)try{cmd("git",["worktree","remove","--force",lab]);}catch(e){console.error(String(e));}
 rmSync(tmp,{recursive:true,force:true});
}
