// Fixture-only instrumentation. No production imports or runtime telemetry changes.
// The underlying load-test.mjs is deliberately unchanged for paired comparisons.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { Socket } from "socket.io-client";
import { AuctionEngine } from "../apps/server/src/auction/engine.ts";
import { RoomCoordinator } from "../apps/server/src/infra/roomCoordinator.ts";

const context = new AsyncLocalStorage();
const active = new Map();
const samples = [];
const patchedCaches = new WeakSet();
const now = () => performance.now();
const round = x => Number(x.toFixed(3));
const add = (record, key, duration) => { record.phases[key] = (record.phases[key] || 0) + duration; };

// The fixture runs one outstanding bid per room. Assert that contract so a
// future workload change cannot silently misattribute timings.
const emitWithAck = Socket.prototype.emitWithAck;
Socket.prototype.emitWithAck = function(event, ...args) {
  if (event !== "auction:bid") return emitWithAck.call(this,event,...args);
  const room = args[0]?.roomId;
  assert.ok(room && !active.has(room),"Profiler requires one outstanding bid per room");
  const record = { start: now(), phases: {} };
  active.set(room,record);
  return emitWithAck.call(this,event,...args).then(ack=>{
    record.end = now();
    assert.equal(ack.ok,true,"Profiled bid was rejected");
    assert.ok(Number.isFinite(record.enter) && Number.isFinite(record.leave) && Number.isFinite(record.locked),"Missing coordinator timing");
    samples.push(record);
    return ack;
  }).finally(()=>active.delete(room));
};

// Wrap only the isolated fixture's methods. AsyncLocalStorage keeps interleaved
// room commands separate; background fanout is not treated as awaited storage.
function timed(target, method, phase) {
  const original = target[method];
  if (typeof original !== "function") return;
  target[method] = function(...args) {
    const record = context.getStore();
    if (!record) return original.apply(this,args);
    const start = now();
    try {
      const result = original.apply(this,args);
      if (result && typeof result.then === "function") {
        return result.finally(()=>add(record,phase,now()-start));
      }
      add(record,phase,now()-start);
      return result;
    } catch(error) {
      add(record,phase,now()-start);
      throw error;
    }
  };
}

function instrumentCache(cache) {
  if (patchedCaches.has(cache)) return;
  patchedCaches.add(cache);
  for (const [method,phase] of [
    ["acquireLock","lockIo"],
    ["isRoomDisbanded","sharedRead"],
    ["readRoomForMutation","sharedRead"],
    ["readRoomForMutationChecked","sharedRead"],
    ["getPendingTrade","sharedRead"],
    ["getRoomSnapshotIfNewer","sharedRead"],
    ["getSharedJson","sharedRead"],
    ["getJson","sharedRead"],
    ["commitRoomSnapshot","sharedWrite"],
    ["setJson","sharedWrite"],
    ["releaseLock","unlock"],
  ]) timed(cache,method,phase);
}

const mutation = RoomCoordinator.prototype.withRoomMutation;
RoomCoordinator.prototype.withRoomMutation = function(room,fn,opts) {
  const record = opts?.bid ? active.get(room) : undefined;
  if (!record) return mutation.call(this,room,fn,opts);
  assert.equal(record.enter,undefined,"Duplicate coordinator invocation");
  record.enter = now();
  instrumentCache(this.deps.cache);
  return context.run(record,()=>mutation.call(this,room,fn,{
    ...opts,
    authorize: async()=>{
      const start=now();
      try { await opts.authorize?.(); }
      finally { add(record,"authorize",now()-start); }
    }
  }).finally(()=>{record.leave=now();}));
};

const locked = RoomCoordinator.prototype.runLockedMutation;
RoomCoordinator.prototype.runLockedMutation = function(...args) {
  const record = context.getStore();
  if(record) record.locked=now();
  return locked.apply(this,args);
};

timed(AuctionEngine.prototype,"prepareBidMutation","prepareInclusive");
timed(AuctionEngine.prototype,"exportRoomSnapshot","snapshotClone");
timed(AuctionEngine.prototype,"commitPreparedBid","commitBroadcast");

function split(record) {
  const p=record.phases;
  const result={
    beforeCoordinator: record.enter-record.start,
    queue: record.locked-record.enter,
    lockIo: p.lockIo||0,
    sharedRead: p.sharedRead||0,
    authorize: p.authorize||0,
    prepareOther: (p.prepareInclusive||0)-(p.snapshotClone||0),
    snapshotClone: p.snapshotClone||0,
    sharedWrite: p.sharedWrite||0,
    commitBroadcast: p.commitBroadcast||0,
    unlock: p.unlock||0,
    afterCoordinator: record.end-record.leave,
  };
  const ackMs=record.end-record.start;
  // Residual includes coordinator checks, microtask scheduling, lock backoff
  // (if any) and instrumentation overhead. Never fabricate an exact attribution.
  const remainder=ackMs-Object.values(result).reduce((a,b)=>a+b,0);
  assert.ok(remainder>=-0.05 && Object.values(result).every(x=>x>=-0.05),"Overlapping timing intervals");
  return {ackMs,...result,otherCoordinator:remainder};
}
function percentile(values,q) {
  return [...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*q))];
}
function mean(values) { return values.reduce((a,b)=>a+b,0)/values.length; }
function summarize(rows) {
  return Object.fromEntries(Object.keys(rows[0]).map(key=>{
    const values=rows.map(r=>r[key]);
    return [key,{mean:round(mean(values)),p50:round(percentile(values,.5)),p95:round(percentile(values,.95))}];
  }));
}

// Load the original fixture only after installing the isolated probes.
await import("./load-test.mjs");
assert.equal(active.size,0);
assert.ok(samples.length>0,"No profiled bids");
const rows=samples.map(split);
const tail=[...rows].sort((a,b)=>b.ackMs-a.ackMs).slice(0,Math.max(1,Math.ceil(rows.length*.05)));
console.log(JSON.stringify({
  profile:"bid-ack-local-memory",
  samples:rows.length,
  units:"milliseconds",
  note:"Instrumented wall time, includes scheduling and probe overhead; do not add independent percentiles. Tail means use the same slowest bids.",
  all:summarize(rows),
  slowestFivePercent:{samples:tail.length,mean:Object.fromEntries(Object.keys(rows[0]).map(key=>[key,round(mean(tail.map(r=>r[key])))]))},
}));
