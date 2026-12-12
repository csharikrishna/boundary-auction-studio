import assert from "node:assert/strict";
import test from "node:test";
import { canAutoUpdate,newRelease,RELEASE_CHECK_MS,recentAutoReload,RELOAD_COOLDOWN_MS } from "../../web/lib/pwaUpdate.js";
const a="12345678-1234-1234-1234-123456789012",b="87654321-1234-1234-1234-123456789012";
test("release checks reject malformed payloads and unchanged builds",()=>{
  assert.equal(newRelease(a,{version:b}),b);
  for(const x of [null,{}, {version:a},{version:"<script>"},{version:1}])assert.equal(newRelease(a,x),"");
  assert.equal(newRelease("development",{version:b}),"");
  assert.equal(RELEASE_CHECK_MS,300000);
});
test("only a pristine visible connected homepage can automatically refresh",()=>{
  assert.equal(canAutoUpdate("/",true,true,false,false),true);
  for(const path of ["/room/ABCD","/archive","/open-rooms","/images"])assert.equal(canAutoUpdate(path,true,true,false,false),false);
  assert.equal(canAutoUpdate("/",false,true,false,false),false);
  assert.equal(canAutoUpdate("/",true,false,false,false),false);
  assert.equal(canAutoUpdate("/",true,true,true,false),false);
  assert.equal(canAutoUpdate("/",true,true,false,true),false);
});
test("cooldown also guards alternating deployment IDs and clock rollback",()=>{
  const now=1_000_000;
  assert.equal(recentAutoReload(null,now),false);
  assert.equal(recentAutoReload("garbage",now),false);
  assert.equal(recentAutoReload(String(now-100),now),true);
  assert.equal(recentAutoReload(String(now+100),now),true);
  assert.equal(recentAutoReload(String(now-RELOAD_COOLDOWN_MS),now),false);
});
