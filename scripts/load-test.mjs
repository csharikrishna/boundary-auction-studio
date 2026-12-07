import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { Server } from "socket.io";
import { io as connect } from "socket.io-client";
import { AuctionEngine } from "../apps/server/src/auction/engine.ts";
import { DataRepository } from "../apps/server/src/data/repository.ts";
import { registerRoomRoutes } from "../apps/server/src/http/roomRoutes.ts";
import { createCacheClient } from "../apps/server/src/infra/redisCache.ts";
import { RoomCoordinator } from "../apps/server/src/infra/roomCoordinator.ts";
import { createSupabaseStore } from "../apps/server/src/infra/supabaseStore.ts";
import { registerSocketGateway } from "../apps/server/src/ws/socketGateway.ts";

const ROOM_COUNT = 5;
const TEAMS = ["CSK", "MI", "RCB", "KKR", "DC", "PBKS"];
const BIDS_PER_ROOM = 12;

const repo = new DataRepository();
const snapshot = await repo.load();
const cache = await createCacheClient("");
const supabase = createSupabaseStore("", "");
const engine = new AuctionEngine(snapshot);
const coordinator = new RoomCoordinator({ engine, cache, supabase, instanceId: "load-test" });

const env = {
  port: 0,
  nodeEnv: "development",
  frontendOrigins: [],
  corsAllowVercelPreviews: false,
  importAdminKey: "load-test-admin",
  redisUrl: "",
  supabaseUrl: "",
  supabaseServiceKey: "",
  cdnBaseUrl: "",
};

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
  coordinator,
});
const server = createServer(app);
const io = new Server(server, { transports: ["websocket"] });
await coordinator.init(io);
registerSocketGateway(io, engine, undefined, coordinator);

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const clients = [];

try {
  const latencies = [];
  const creationLatencies = [];
  const startedAt = Date.now();

  await Promise.all(
    Array.from({ length: ROOM_COUNT }, async (_, roomIdx) => {
      const roomId = `LOAD${roomIdx + 1}`;
      const createStarted = performance.now();
      const createRes = await fetch(`${base}/api/rooms`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId,
          bidTimerSeconds: 15,
          startingPurseLakh: 12000,
          bidIncrementLakh: 20,
          maxSquadSize: 25,
          maxOverseasPlayers: 8,
          auctionMode: ["quick", "mini", "mega"][roomIdx % 3],
          bidIncrementMode: "ipl",
          autoAdvanceSeconds: 2,
          aiBotsEnabled: false,
          creator: { managerName: `Mgr-${roomIdx}-0`, teamCode: TEAMS[0] },
        }),
      });
      assert.equal(createRes.status, 201);
      const hostData = await createRes.json();
      creationLatencies.push(performance.now() - createStarted);
      assert.ok(createRes.headers.get('server-timing')?.includes('recovery;dur='));

      const roomClients = [];
      for (let tIdx = 0; tIdx < TEAMS.length; tIdx += 1) {
        let token = hostData.participantCredential;
        if (tIdx > 0) {
          const jRes = await fetch(`${base}/api/rooms/${roomId}/join`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ managerName: `Mgr-${roomIdx}-${tIdx}`, teamCode: TEAMS[tIdx] }),
          });
          assert.equal(jRes.status, 200);
          token = (await jRes.json()).participantCredential;
        }
        const socket = connect(base, { transports: ["websocket"], forceNew: true, reconnection: false });
        clients.push(socket);
        await new Promise((res, rej) => { socket.once("connect", res); socket.once("connect_error", rej); });
        const ack = await socket.timeout(3000).emitWithAck("room:join", { roomId, participantId: token });
        assert.equal(ack.ok, true);
        roomClients.push({ teamCode: TEAMS[tIdx], token, socket });
      }

      // Host starts room via WS
      const startAck = await roomClients[0].socket.timeout(3000).emitWithAck("room:start", { roomId });
      assert.equal(startAck.ok, true);

      // Sustained concurrent bid/chat/pool bursts
      for (let step = 0; step < BIDS_PER_ROOM; step += 1) {
        const actor = roomClients[step % roomClients.length];
        const stateRes = await fetch(`${base}/api/rooms/${roomId}`, { headers: { "x-participant-id": actor.token } });
        const st = await stateRes.json();
        const lot = st.currentAuction;
        if (!lot || lot.status !== "active" || lot.highestTeamCode === actor.teamCode) continue;

        const t0 = performance.now();
        const bidAck = await actor.socket.timeout(3000).emitWithAck("auction:bid", {
          roomId,
          teamCode: actor.teamCode,
          playerId: lot.player.id,
          amountLakh: lot.nextBidLakh ?? lot.player.basePrice,
        });
        latencies.push(performance.now() - t0);
        if (!bidAck.ok && !String(bidAck.error || "").includes("changed")) {
          throw new Error(`Unexpected bid rejection: ${bidAck.error}`);
        }
        if (step % 3 === 0) {
          const chatAck = await actor.socket.timeout(3000).emitWithAck("room:chat", {
            roomId,
            message: `Burst ${step} from ${actor.teamCode}`,
          });
          assert.equal(chatAck.ok, true);
        }
        if (step % 4 === 0) {
          const poolRes = await fetch(`${base}/api/rooms/${roomId}/pool?limit=24&offset=0`);
          assert.equal(poolRes.status, 200);
          const poolJson = await poolRes.json();
          assert.ok(poolJson.items.length <= 24);
        }
      }

      const finalState = engine.getState(roomId);
      assert.ok(finalState.version > BIDS_PER_ROOM);
      for (const team of finalState.teams) {
        assert.ok(team.purseLakh >= 0, `${roomId} ${team.code} purse non-negative`);
      }
    }),
  );

  creationLatencies.sort((a,b)=>a-b);
  console.log(`Local room creation (memory-only, mixed formats): n=${creationLatencies.length}, p50=${creationLatencies[Math.floor(creationLatencies.length*0.5)].toFixed(1)}ms, p95=${creationLatencies[Math.floor(creationLatencies.length*0.95)].toFixed(1)}ms`);
  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)] || 0;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
  assert.ok(p95 < 500, `p95 WS bid latency too high: ${p95.toFixed(1)}ms`);
  console.log(
    `Load test passed: rooms=${ROOM_COUNT}, clients=${clients.length}, bids=${latencies.length}, wall=${Date.now() - startedAt}ms, p50=${p50.toFixed(1)}ms, p95=${p95.toFixed(1)}ms`,
  );
} finally {
  for (const c of clients) c.disconnect();
  await coordinator.close();
  await io.close();
  await cache.close();
}
