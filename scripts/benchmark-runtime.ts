import { performance } from "node:perf_hooks";
import { DataRepository } from "../apps/server/src/data/repository.js";
import { AuctionEngine } from "../apps/server/src/auction/engine.js";
import { queryRoomPool } from "../apps/server/src/auction/poolQuery.js";

async function main() {
  const seed = await new DataRepository().load();
  const engine = new AuctionEngine(seed);
  const snapshot = engine.exportRoomSnapshot("STARTER", { omitDefaultQueue: false });
  if (!snapshot?.queue?.length) throw new Error("Benchmark requires a full STARTER queue.");
  const { state, queue, purchases, unsoldIndices } = snapshot;
  const iterations = 1500;
  const samples = 5;
  for (const sortBy of ["order", "name", "base-desc", "matches"]) {
    function run(count: number) {
      const start = performance.now();
      let rows = 0;
      for (let i = 0; i < count; i++) {
        rows += queryRoomPool(state, queue!, purchases, unsoldIndices, {
          status: "all", sortBy, limit: 24, offset: (i % 10) * 24,
        }).items.length;
      }
      if (!rows) throw new Error("Benchmark produced no rows.");
      return performance.now() - start;
    }
    run(300);
    const ms = Array.from({length:samples}, () => run(iterations)).sort((a,b)=>a-b);
    console.log(JSON.stringify({benchmark:"pool-query",node:process.version,rows:queue.length,sortBy,iterations,samples,medianMs:ms[2],minMs:ms[0],maxMs:ms[4]}));
  }
  const compact = engine.exportRoomSnapshot("STARTER", {omitDefaultQueue:true});
  console.log(JSON.stringify({benchmark:"snapshot-wire-size",fullBytes:Buffer.byteLength(JSON.stringify(snapshot)),compactBytes:Buffer.byteLength(JSON.stringify(compact)),excludingRedisProtocolOverhead:true}));
}
main().catch(error => { console.error(error instanceof Error ? error.message : "Benchmark failed"); process.exitCode=1; });
