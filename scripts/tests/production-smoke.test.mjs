import test from "node:test";
import assert from "node:assert/strict";
import {smokeOrigin,runSmoke} from "../lib/production-smoke.mjs";
test("smoke requires explicit target confirmation and HTTPS except explicit loopback",()=>{
  assert.equal(smokeOrigin("https://api.invalid","https://api.invalid"),"https://api.invalid");
  assert.throws(()=>smokeOrigin("https://api.invalid","https://other.invalid"));
  assert.throws(()=>smokeOrigin("https://u:p@api.invalid","https://api.invalid"));
  assert.throws(()=>smokeOrigin("http://api.invalid","http://api.invalid",true));
  assert.throws(()=>smokeOrigin("http://localhost:4000","http://localhost:4000"));
  assert.equal(smokeOrigin("http://localhost:4000","http://localhost:4000",true),"http://localhost:4000");
});
test("ambiguous creation never triggers further mutation or retry",async()=>{
  const calls=[];
  await assert.rejects(runSmoke("https://api.invalid",{roomId:"QA123456789ABC",connect:()=>{throw new Error("unexpected socket")},fetcher:async(url,init)=>{calls.push({url,init});throw new Error("lost reply");}}),/Smoke failed/);
  assert.equal(calls.length,1);
  assert.equal(calls[0].init.method,"POST");
  assert.equal(calls[0].init.redirect,"error");
  assert.equal(JSON.parse(calls[0].init.body).isTestRoom,true);
  assert.equal(JSON.parse(calls[0].init.body).isPrivate,true);
});
