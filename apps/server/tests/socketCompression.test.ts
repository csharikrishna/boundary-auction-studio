import assert from "node:assert/strict";
import test from "node:test";
import { socketCompressionOptions } from "../src/ws/socketCompression.js";

test("WebSocket compression remains backward compatible and opt-in concurrency is bounded",()=>{
  const defaults={threshold:2048,serverNoContextTakeover:true,clientNoContextTakeover:true,concurrencyLimit:4};
  for(const raw of [undefined,"","0","-1","33","99999","Infinity","4.5","off","32oops"]) assert.deepEqual(socketCompressionOptions(raw),defaults);
  for(const value of [4,8,16,32]) assert.deepEqual(socketCompressionOptions(String(value)),{...defaults,concurrencyLimit:value});
  assert.deepEqual(socketCompressionOptions(" 32 "),{...defaults,concurrencyLimit:32});
  assert.deepEqual(socketCompressionOptions(),defaults,"configuration calls do not mutate defaults");
});
