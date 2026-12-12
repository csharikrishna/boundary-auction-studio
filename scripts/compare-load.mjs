import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { availableParallelism, cpus } from "node:os";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function median(values) {
  assert.ok(values.length > 0 && values.every(Number.isFinite), "Missing performance samples");
  const ordered = [...values].sort((a,b)=>a-b);
  const mid = Math.floor(ordered.length/2);
  return ordered.length % 2 ? ordered[mid] : (ordered[mid-1]+ordered[mid])/2;
}

export function parseLoad(output, clients, expectedBids) {
  const match = output.match(/Load test passed: rooms=(\d+), clients=(\d+), bids=(\d+), accepted=(\d+), rejected=(\d+), wall=(\d+)ms, p50=([\d.]+)ms, p95=([\d.]+)ms, p99=([\d.]+)ms/);
  assert.ok(match, "Missing load-test summary");
  const [rooms, count, bids, accepted, rejected, wall, p50, p95, p99] = match.slice(1).map(Number);
  assert.equal(count, clients);
  assert.equal(bids, expectedBids);
  assert.equal(accepted, expectedBids);
  assert.equal(rejected, 0);
  assert.ok(p50 >= 0 && p95 >= p50 && p99 >= p95);
  return { rooms, clients:count, bids, wall, p50, p95, p99 };
}

export function evaluate(base, head, { allowance, ceiling }) {
  assert.equal(base.length, head.length);
  const baseline = median(base);
  const current = median(head);
  const ratio = median(head.map((value,index)=>value/Math.max(0.1,base[index])));
  // A noisy tiny absolute difference is not a release-blocking regression.
  // Evaluate paired median ratio AND absolute median delta.
  const delta = median(head.map((value,index)=>value-base[index]));
  return { baseline, current, ratio, delta, pass: current <= ceiling && !(ratio > 1.35 && delta > allowance) };
}

function run(directory, script, clients, bids) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npm, ["run",script], {
    cwd:directory, encoding:"utf8", timeout:120000,
    maxBuffer:4*1024*1024, shell:process.platform==="win32",
  });
  if(result.error || result.status !== 0) {
    throw new Error("Load test failed in "+directory+": "+(result.error?.message || result.stderr || result.stdout));
  }
  const sample=parseLoad(result.stdout, clients,bids);
  const metrics=result.stdout.split(/\r?\n/).find(line=>line.startsWith('{"workload":"local-memory",'));
  return {...sample, ...(metrics?{resources:JSON.parse(metrics)}:{})};
}

export function compareLoad(baseDir, currentDir, rounds=3) {
  assert.ok(Number.isInteger(rounds)&&rounds>=3&&rounds<=9);
  const base=resolve(baseDir), current=resolve(currentDir);
  assert.notEqual(base,current,"Use separate checkouts");
  for(const file of ["package-lock.json","scripts/load-test.mjs"]) {
    assert.equal(readFileSync(resolve(base,file),"utf8"),readFileSync(resolve(current,file),"utf8"),"Comparison requires identical "+file);
  }
  console.log(JSON.stringify({node:process.version,cpu:cpus()[0]?.model,parallelism:availableParallelism(),rounds,base,current}));
  let failed=false;
  for(const work of [
    {script:"test:load",clients:30,bids:60,allowance:2,ceiling:50,target:4},
    {script:"test:load:100",clients:100,bids:120,allowance:3,ceiling:75,target:8},
  ]) {
    const a=[],b=[];
    // Alternate order to reduce warm-up, runner contention and drift bias.
    for(let i=0;i<rounds;i++) {
      let first,second;
      if(i%2===0) { first=run(base,work.script,work.clients,work.bids); second=run(current,work.script,work.clients,work.bids); }
      else { second=run(current,work.script,work.clients,work.bids); first=run(base,work.script,work.clients,work.bids); }
      a.push(first);b.push(second);
      console.log(JSON.stringify({workload:work.clients,pair:i+1,baseline:first,head:second}));
    }
    const gate=evaluate(a.map(x=>x.p95),b.map(x=>x.p95),work);
    console.log(JSON.stringify({workload:work.clients,metric:"p95-ms",target:work.target,...gate}));
    if(!gate.pass) failed=true;
  }
  assert.ok(!failed,"Paired latency regression gate failed; investigate runner telemetry and runtime changes");
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  assert.ok(process.argv[2],"Usage: node scripts/compare-load.mjs <installed-baseline-checkout> [rounds]");
  compareLoad(process.argv[2],process.cwd(),Number(process.argv[3]||3));
}
