// Full 2^3 experiment; the existing load fixture and production environment are unchanged.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {resolve,join} from "node:path";
import {createHash} from "node:crypto";
import {cpus,availableParallelism} from "node:os";
import {parseLoad,median} from "./compare-load.mjs";
const baseline=process.argv[2], historical=process.argv[3];
assert.match(baseline||"",/^[a-f0-9]{40}$/);
assert.match(historical||"",/^[a-f0-9]{40}$/);
const rounds=Number(process.argv[4]||3); assert.ok(Number.isInteger(rounds)&&rounds>=3&&rounds<=7);
const root=process.cwd(), temp=mkdtempSync(join(tmpdir(),"boundary-factorial-"));
const groups=[
 ["apps/server/src/http/roomRoutes.ts"],
 ["apps/server/src/auction/engine.ts","apps/server/src/ws/socketGateway.ts"],
 ["apps/server/src/infra/redisCache.ts","apps/server/src/infra/roomCoordinator.ts"],
];
const files=groups.flat();
const npm=process.platform==="win32"?"npm.cmd":"npm";
function command(cmd,args,cwd=root,timeout=120000){
 const r=spawnSync(cmd,args,{cwd,encoding:"utf8",timeout,maxBuffer:8*1024*1024,shell:process.platform==="win32"&&cmd===npm});
 if(r.status!==0)throw Error(cmd+" "+args.join(" ")+"\n"+r.stdout+"\n"+r.stderr+"\n"+r.error);
 return r.stdout;
}
const dirs=[];
function checkout(sha,name){
 const dir=join(temp,name); command("git",["worktree","add","--detach",dir,sha]);dirs.push(dir);
 command(npm,["ci","--no-audit","--no-fund"],dir,240000);return dir;
}
const hash=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const current=command("git",["rev-parse","HEAD"]).trim();
console.log(JSON.stringify({experiment:"transport-factorial",baseline,historical,current,node:process.version,cpu:cpus()[0]?.model,parallelism:availableParallelism(),rounds}));
try{
 const lab=checkout(baseline,"lab"),old=checkout(historical,"historical");
 for(const name of ["package-lock.json","scripts/load-test.mjs"]){
  assert.equal(hash(join(lab,name)),hash(join(old,name)),"Historical fixture/dependency mismatch "+name);
  assert.equal(hash(join(lab,name)),hash(join(root,name)),"Current fixture/dependency mismatch "+name);
 }
 const before=new Map(files.map(p=>[p,readFileSync(resolve(lab,p))]));
 const after=new Map(files.map(p=>[p,readFileSync(resolve(root,p))]));
 const variants=Array.from({length:8},(_,mask)=>mask);
 const label=m=>m===8?"historical":(m===0?"baseline":groups.map((_,i)=>m&(1<<i)?"ABC"[i]:"").join(""));
 function select(mask){for(let i=0;i<groups.length;i++)for(const p of groups[i])writeFileSync(resolve(lab,p),(mask&(1<<i)?after:before).get(p));}
 function run(mask,clients){
  const dir=mask===8?old:lab;if(mask!==8)select(mask);
  const out=command(npm,["run",clients===30?"test:load":"test:load:100"],dir);
  const sample=parseLoad(out,clients,clients===30?60:120);
  const line=out.split(/\r?\n/).find(l=>l.startsWith('{"workload":"local-memory",'));
  assert.ok(line,"Missing resource sample");
  const resource=JSON.parse(line);
  return {...sample,eventLoopP99:resource.eventLoopP99Ms,rss:resource.rssMb,heap:resource.heapAfterMb};
 }
 for(const clients of [30,100]){
  const samples=Array.from({length:9},()=>[]);
  for(let i=0;i<rounds;i++){
   // Shift the starting variant and reverse order in alternate blocks.
   const order=[...variants,8].map((_,j)=>(j+i*4)%9);if(i%2)order.reverse();
   for(const m of order)samples[m].push(run(m,clients));
   console.log(JSON.stringify({round:i+1,clients,order:order.map(label),samples:Object.fromEntries(order.map(m=>[label(m),samples[m][i]]))}));
  }
  for(let m=1;m<=8;m++){
   const metrics=Object.fromEntries(["p50","p95","p99","wall","eventLoopP99","rss","heap"].map(k=>{
    const a=samples[0].map(s=>s[k]),b=samples[m].map(s=>s[k]);
    const before=median(a),after=median(b);
    return [k,{before,after,changePct:before?100*(after/before-1):null,pairedWins:b.filter((v,i)=>v<a[i]).length,pairedDelta:median(b.map((v,i)=>v-a[i]))}];
   }));
   console.log(JSON.stringify({factorial:true,clients,variant:label(m),metrics}));
  }
 }
}finally{
 for(const d of dirs.reverse()){try{command("git",["worktree","remove","--force",d]);}catch(e){console.error(String(e));}}
 rmSync(temp,{recursive:true,force:true});
}
