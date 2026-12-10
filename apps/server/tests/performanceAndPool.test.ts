import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { AuctionEngine } from "../src/auction/engine.js";
import { queryRoomPool } from "../src/auction/poolQuery.js";
import { DataRepository } from "../src/data/repository.js";
import { registerRoomRoutes } from "../src/http/roomRoutes.js";
import { loadServerEnv } from "../src/infra/env.js";
import { createCacheClient } from "../src/infra/redisCache.js";
import { createSupabaseStore } from "../src/infra/supabaseStore.js";

test("poolVersion stays stable across chat/pause and updates when lot settles", async () => {
  const repo = new DataRepository();
  const snapshot = await repo.load();
  const engine = new AuctionEngine(snapshot);

  engine.createRoom("POOL1", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
  });
  engine.joinRoom("POOL1", { participantId: "host-p1", managerName: "Host", teamCode: "CSK" });
  const initialPoolVer = engine.getState("POOL1").poolVersion || 1;

  engine.postChat("POOL1", "host-p1", "Hello room");
  assert.equal(engine.getState("POOL1").poolVersion, initialPoolVer);

  engine.start("POOL1", "host-p1");
  const afterStartPoolVer = engine.getState("POOL1").poolVersion || 1;
  assert.ok(afterStartPoolVer > initialPoolVer);

  engine.pause("POOL1", "host-p1");
  assert.equal(engine.getState("POOL1").poolVersion, afterStartPoolVer);
  engine.resume("POOL1", "host-p1");
  assert.equal(engine.getState("POOL1").poolVersion, afterStartPoolVer);
});

test("single-pass queryRoomPool supports sorting and keeps counts consistent", async () => {
  const repo = new DataRepository();
  const snapshot = await repo.load();
  const engine = new AuctionEngine(snapshot);

  engine.createRoom("SORT1", {
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
  });

  const baseDesc = engine.getPool("SORT1", { status: "all", sortBy: "base-desc", limit: 12 });
  assert.equal(baseDesc.counts.all, snapshot.players.length);
  assert.equal(baseDesc.counts.pending + baseDesc.counts.sold + baseDesc.counts.unsold, snapshot.players.length);
  for (let i = 1; i < baseDesc.items.length; i += 1) {
    assert.ok(baseDesc.items[i - 1].basePrice >= baseDesc.items[i].basePrice);
  }

  const byName = engine.getPool("SORT1", { status: "all", sortBy: "name", limit: 10 });
  for (let i = 1; i < byName.items.length; i += 1) {
    assert.ok(byName.items[i - 1].name.localeCompare(byName.items[i].name) <= 0);
  }
});

test("POST /api/rooms idempotency-key prevents duplicate room creation on retry", async () => {
  const repo = new DataRepository();
  const snapshot = await repo.load();
  const engine = new AuctionEngine(snapshot);
  const cache = await createCacheClient("");
  const supabase = createSupabaseStore("", "");
  const env = loadServerEnv();

  const app = express();
  app.use(express.json());
  registerRoomRoutes(app, {
    env,
    repository: repo,
    engine,
    cache,
    supabase,
    resolvePrimary: () => null,
    restoreRoom: async () => {},
  });

  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  try {
    const body = {
      creator: { managerName: "HostOne", teamCode: "CSK" },
      bidTimerSeconds: 10,
      startingPurseLakh: 12000,
      bidIncrementLakh: 20,
      maxSquadSize: 25,
      maxOverseasPlayers: 8,
      auctionMode: "quick",
      bidIncrementMode: "ipl",
      autoAdvanceSeconds: 3,
      aiBotsEnabled: false,
    };
    const headers = {
      "Content-Type": "application/json",
      "x-idempotency-key": "test-idem-key-123456",
    };

    const beforeRooms = engine.listRoomIds().length;
    const res1 = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal(res1.status, 201);
    const json1 = (await res1.json()) as { roomId: string };

    const res2 = await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal(res2.status, 201);
    assert.equal(res2.headers.get("x-idempotent-replay"), "true");
    const json2 = (await res2.json()) as { roomId: string };

    assert.equal(json1.roomId, json2.roomId);
    assert.equal(engine.listRoomIds().length, beforeRooms + 1);
  } finally {
    server.close();
  }
});

test("name rank cache preserves stable legacy ordering across pages, filters, rename and queue replacement", async () => {
  const engine = new AuctionEngine(await new DataRepository().load());
  const {state,queue,purchases,unsoldIndices} = engine.exportRoomSnapshot("STARTER",{omitDefaultQueue:false})!;
  assert.ok(queue);
  const players=queue!.slice(0,50).map(p=>({...p}));
  players[0].name="Éclair";
  players[1].name="Eclair";
  players[2].name=players[3].name="Equal name";
  function verify() {
    for (const ids of [undefined,players.filter((_,i)=>i%3===0).map(p=>p.id)]) {
      const expected=players.filter(p=>!ids||ids.includes(p.id)).slice().sort((a,b)=>a.name.localeCompare(b.name)).map(p=>p.id);
      const actual=[];
      for(let offset=0;offset<expected.length;offset+=7) {
        const result=queryRoomPool(state,players,purchases,unsoldIndices,{status:"all",sortBy:"name",ids,offset,limit:7});
        assert.equal(result.total,expected.length);
        actual.push(...result.items.map(p=>p.id));
      }
      assert.deepEqual(actual,expected);
    }
  }
  verify();verify();
  players[0]={...players[0],name:"ZZZ renamed"};
  players.reverse();
  verify();
  players.pop();
  verify();
});
