import test from "node:test";
import assert from "node:assert/strict";
import { median, parseLoad, evaluate } from "../compare-load.mjs";
test("paired medians tolerate a single noisy measurement",()=>{
  assert.equal(median([3,100,4]),4);
  assert.equal(evaluate([4,4,4],[4,20,4],{allowance:2,ceiling:50}).pass,true);
});
test("paired gate rejects sustained material regressions and absolute ceiling",()=>{
  assert.equal(evaluate([4,4,4],[7,7,7],{allowance:2,ceiling:50}).pass,false);
  assert.equal(evaluate([70,70,70],[70,70,70],{allowance:2,ceiling:50}).pass,false);
  assert.equal(evaluate([2,2,2],[3,3,3],{allowance:2,ceiling:50}).pass,true);
});
test("load output must prove full bid acceptance",()=>{
  const sample="Load test passed: rooms=5, clients=30, bids=60, accepted=60, rejected=0, wall=285ms, p50=2.6ms, p95=3.8ms, p99=4.6ms";
  assert.equal(parseLoad(sample,30,60).p95,3.8);
  assert.throws(()=>parseLoad(sample.replace("accepted=60","accepted=59"),30,60));
  assert.throws(()=>parseLoad("no results",30,60));
});
