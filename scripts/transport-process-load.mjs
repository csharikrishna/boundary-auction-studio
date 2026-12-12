import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { SYSTEM_ACTOR } from "../apps/server/src/auction/actor.ts";
import { parseArgs } from "node:util";
import { monitorEventLoopDelay } from "node:perf_hooks";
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
import { socketCompressionOptions } from "../apps/server/src/ws/socketCompression.ts";

const { values } = parseArgs({options:{rooms:{type:"string",default:"5"},participants:{type:"string",default:"6"},bids:{type:"string",default:"12"},seed:{type:"string",default:"0"},server:{type:"boolean",default:false}}});
function bounded(value,min,max,label) {
  const n=Number(value);
  assert.ok(Number.isSafeInteger(n)&&n>=min&&n<=max,label+" must be between "+min+" and "+max);
  return n;
}
const ROOM_COUNT = bounded(values.rooms,1,10,"rooms");
const PARTICIPANTS = bounded(values.participants,2,10,"participants");
const TEAMS = ["CSK","MI","RCB","KKR","DC","PBKS","RR","SRH","GT","LSG"].slice(0,PARTICIPANTS);
const BIDS_PER_ROOM = bounded(values.bids,2,16,"bids");
const distributedSources=ROOM_COUNT>8||ROOM_COUNT*(PARTICIPANTS-1)>60;

if(values.server){await serve();}else{await client();}
async function serve(){
const repo = new DataRepository();
const snapshot = await repo.load();
const cache = await createCacheClient(process.env.LAB_REDIS_URL || "");
assert.equal(cache.mode,process.env.LAB_REDIS_URL?"redis":"memory");
assert.ok(cache.isConnected());
const supabase = createSupabaseStore("", "");
const engine = new AuctionEngine(snapshot);
const coordinator = new RoomCoordinator({ engine, cache, supabase, instanceId: "load-test" });

const env = {
  port: 0,
  nodeEnv: "development",
  frontendOrigins: [],
  corsAllowVercelPreviews: false,
  importAdminKey: "load-test-admin",
  redisUrl: process.env.LAB_REDIS_URL || "",
  supabaseUrl: "",
  supabaseServiceKey: "",
  cdnBaseUrl: "",
};

const app = express();
// This fixture binds only to loopback and uses in-memory storage. Larger
// workloads simulate independent room source IPs without disabling rate limits.
if (distributedSources) app.set("trust proxy","loopback");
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
const profile=process.env.LAB_COMPRESSION||"default";
const profiles={default:{threshold:2048,serverNoContextTakeover:true,clientNoContextTakeover:true,concurrencyLimit:4},fast:{threshold:2048,serverNoContextTakeover:true,clientNoContextTakeover:true,concurrencyLimit:4,zlibDeflateOptions:{level:1}},threshold:{threshold:8192,serverNoContextTakeover:true,clientNoContextTakeover:true,concurrencyLimit:4},off:false};
for(const threshold of [3072,4096,5120,6144,7168]) profiles["t"+threshold]={...profiles.default,threshold};
for(const concurrencyLimit of [8,16,32]) profiles["q"+concurrencyLimit]={...profiles.default,concurrencyLimit};
profiles.selected=socketCompressionOptions(process.env.LAB_SELECTED_CONCURRENCY);
assert.ok(Object.hasOwn(profiles,profile));
const io = new Server(server, { transports: ["websocket"], perMessageDeflate:profiles[profile],httpCompression:{threshold:2048} });
// Fixture-only TCP egress accounting, includes WS upgrade and framing, excludes TLS.
let closedWsBytes=0;const wsSockets=new Set();
server.on("upgrade",(_req,socket)=>{wsSockets.add(socket);socket.once("close",()=>{closedWsBytes+=socket.bytesWritten;wsSockets.delete(socket);});});
await coordinator.init(io);
registerSocketGateway(io, engine, undefined, coordinator);

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const serverDelay=monitorEventLoopDelay({resolution:10});serverDelay.enable();
const cpuStart=process.cpuUsage();
process.on("disconnect",()=>process.exit(1));
process.send({ready:base});
process.on("message",async ({id,roomId,op})=>{
  try{
    if(op==="stop"){serverDelay.disable();await coordinator.close();await io.close();await cache.close();process.removeAllListeners("disconnect");process.disconnect();return;}
    if(op==="metrics"){const cpu=process.cpuUsage(cpuStart);process.send({id,state:{serverRss:process.memoryUsage().rss/1048576,serverHeap:process.memoryUsage().heapUsed/1048576,serverCpuMs:(cpu.user+cpu.system)/1000,serverEventLoopP99:serverDelay.percentile(99)/1e6,wsBytes:closedWsBytes+[...wsSockets].reduce((n,s)=>n+s.bytesWritten,0)}});return;}
    if(op==="seed"){
      for(let i=0;i<Number(values.seed);i++){
        await coordinator.withRoomMutation(roomId,()=>{
          const state=engine.getState(roomId), lot=state.currentAuction;
          assert.ok(lot && state.status==="active");
          const team=state.teams.find(t=>t.code===TEAMS[i%TEAMS.length]);
          assert.ok(team);
          engine.bid(roomId,team.code,SYSTEM_ACTOR,{playerId:lot.player.id,amountLakh:lot.nextBidLakh});
          engine.tickRoom(roomId,engine.getState(roomId).currentAuction.deadlineAt+1);
          if(engine.getState(roomId).status==="ready")engine.next(roomId,SYSTEM_ACTOR);
        });
      }
    }
    const state=engine.getState(roomId);
    process.send({id,state:{version:state.version,teams:state.teams.map(t=>({code:t.code,purseLakh:t.purseLakh,squad:t.squad.length})),snapshotBytes:Buffer.byteLength(JSON.stringify(engine.exportRoomSnapshot(roomId,{omitDefaultQueue:true})))}});
  }catch(e){process.send({id,error:String(e)});}
});

}
async function client(){
const child=fork(fileURLToPath(import.meta.url),[...process.argv.slice(2),"--server"],{execArgv:["--import","tsx"],stdio:["ignore","inherit","inherit","ipc"]});
let ready;try{[ready]=await once(child,"message",{signal:AbortSignal.timeout(10000)});}catch(e){child.kill();throw e;}const base=ready.ready;assert.ok(base);
let sequence=0;const pending=new Map();child.on("message",m=>{const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.state);}});
function rpc(op,roomId){return new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error("IPC timeout: "+op));},15000);pending.set(id,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}});child.send({id,op,roomId});});}
const clients = [];
const delay = monitorEventLoopDelay({resolution:10});
delay.enable();
const memoryBefore=process.memoryUsage();

try {
  const latencies = [];
  const creationLatencies = [], reconnectLatencies=[], snapshotSizes=[], restLatencies=[];
  let acceptedBids=0, rejectedBids=0;
  const startedAt = Date.now();

  await Promise.all(
    Array.from({ length: ROOM_COUNT }, async (_, roomIdx) => {
      const roomId = `LOAD${roomIdx + 1}`;
      const fetchRoom=(url,init={})=>fetch(url,{signal:AbortSignal.timeout(10000),...init,headers:{...init.headers,...(distributedSources?{"X-Forwarded-For":`192.0.2.${roomIdx+1}`}:{})}});
      const createStarted = performance.now();
      const createRes = await fetchRoom(`${base}/api/rooms`, {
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
          const jRes = await fetchRoom(`${base}/api/rooms/${roomId}/join`, {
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
        assert.ok(ack.viewerSeatId);roomClients.push({ teamCode: TEAMS[tIdx], token, socket, seat:ack.viewerSeatId });
      }

      // Host starts room via WS
      const startAck = await roomClients[0].socket.timeout(3000).emitWithAck("room:start", { roomId });
      assert.equal(startAck.ok, true);

      if(Number(values.seed)) await rpc("seed",roomId);
      // Sustained concurrent bid/chat/pool bursts
      for (let step = 0; step < BIDS_PER_ROOM; step += 1) {
        const actor = roomClients[step % roomClients.length];
        const restStart=performance.now();
        const stateRes = await fetchRoom(`${base}/api/rooms/${roomId}`, { headers: { "x-participant-id": actor.token } });
        assert.equal(stateRes.status,200,"Room state read failed");
        const st = await stateRes.json();restLatencies.push(performance.now()-restStart);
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
        if(bidAck.ok) acceptedBids++; else rejectedBids++;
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
          const poolRes = await fetchRoom(`${base}/api/rooms/${roomId}/pool?limit=24&offset=0`);
          assert.equal(poolRes.status, 200);
          const poolJson = await poolRes.json();
          assert.ok(poolJson.items.length <= 24);
        }
      }

      await Promise.all(roomClients.map(async actor=>{
        actor.socket.disconnect();
        const start=performance.now();
        const socket=connect(base,{transports:["websocket"],forceNew:true,reconnection:false});
        const idx=clients.indexOf(actor.socket);clients[idx]=socket;
        await once(socket,"connect",{signal:AbortSignal.timeout(5000)});
        const ack=await socket.timeout(3000).emitWithAck("room:join",{roomId,participantId:actor.token});
        assert.equal(ack.ok,true);assert.equal(ack.viewerSeatId,actor.seat);
        reconnectLatencies.push(performance.now()-start);
      }));
      const finalState=await rpc("state",roomId);snapshotSizes.push(finalState.snapshotBytes);
      if(Number(values.seed)) assert.equal(finalState.teams.reduce((n,t)=>n+t.squad,0),Number(values.seed));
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
  const p99 = latencies[Math.min(latencies.length-1,Math.floor(latencies.length*0.99))] || 0;
  assert.equal(latencies.length,ROOM_COUNT*BIDS_PER_ROOM,"Incomplete bid workload");
  assert.equal(acceptedBids,ROOM_COUNT*BIDS_PER_ROOM,"Expected every sequential fixture bid to succeed");
  assert.equal(rejectedBids,0,"Unexpected rejected fixture bids");
  assert.equal(clients.length,ROOM_COUNT*PARTICIPANTS);
  // Keep the original threshold as an explicit outcome, not an early abort that hides other variants.
  const latencyGatePassed=p95<500;
  console.log(
    `Load test passed: rooms=${ROOM_COUNT}, clients=${clients.length}, bids=${latencies.length}, accepted=${acceptedBids}, rejected=${rejectedBids}, wall=${Date.now() - startedAt}ms, p50=${p50.toFixed(1)}ms, p95=${p95.toFixed(1)}ms, p99=${p99.toFixed(1)}ms`,
  );
  const after=process.memoryUsage();
  reconnectLatencies.sort((a,b)=>a-b);assert.equal(reconnectLatencies.length,ROOM_COUNT*PARTICIPANTS);
  const serverMetrics=await rpc("metrics");restLatencies.sort((a,b)=>a-b);assert.equal(restLatencies.length,ROOM_COUNT*BIDS_PER_ROOM);
  console.log(JSON.stringify({lab:true,latencyGatePassed,compression:process.env.LAB_COMPRESSION||"default",...serverMetrics,restP95:restLatencies[Math.floor(restLatencies.length*.95)],creationP95:creationLatencies[Math.floor(creationLatencies.length*.95)],cache:process.env.LAB_REDIS_URL?"redis":"memory",seed:Number(values.seed),clients:clients.length,bids:acceptedBids,p50,p95,p99,reconnectP95:reconnectLatencies[Math.floor(reconnectLatencies.length*.95)],snapshotBytes:Math.max(...snapshotSizes),wall:Date.now()-startedAt}));
  console.log(JSON.stringify({workload:"local-memory",distributedSources,heapBeforeMb:memoryBefore.heapUsed/1048576,heapAfterMb:after.heapUsed/1048576,rssMb:after.rss/1048576,eventLoopP99Ms:delay.percentile(99)/1e6}));
} finally {
  delay.disable();
  for (const c of clients) c.disconnect();
  if(child.connected){child.send({op:"stop"});}
  if(child.exitCode===null&&child.signalCode===null){try{await once(child,"exit",{signal:AbortSignal.timeout(4000)});}catch{child.kill();}}
}

}
