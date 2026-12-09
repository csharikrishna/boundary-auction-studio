import test from "node:test";
import assert from "node:assert/strict";
import { hapticPattern } from "../../web/lib/interactionFeedback.js";
test("haptics are reserved for confirmed meaningful events",()=>{
  assert.equal(hapticPattern("myBid"),12);
  assert.deepEqual(hapticPattern("sold"),[20,30,25]);
  assert.ok(hapticPattern("trade"));
  assert.ok(hapticPattern("swapCompleted"));
  for(const cue of ["bid","tick","welcome","outbid","tradeAlert"] as const)assert.equal(hapticPattern(cue),null);
});
