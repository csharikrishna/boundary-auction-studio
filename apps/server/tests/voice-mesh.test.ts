import test from "node:test";
import assert from "node:assert/strict";
import { MeshRegistry, type MeshGrant, type MeshMember } from "../src/voice/mesh.js";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io as connect, type Socket } from "socket.io-client";
import { registerVoiceGateway } from "../src/voice/gateway.js";
import { issueParticipantCredential } from "../src/infra/participantSession.js";

const sdp=(type:"offer"|"answer",direction:string)=>({type,sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na="+direction+"\r\n"});
const member=(id:string,seat=id):MeshMember=>({id,room:"ROOM1",channel:"room",seat,blocked:false,mic:false,listeners:new Set()});

test("direct voice allocates only useful pairs, fences direction, and revokes grants",()=>{
  const plans=new Map<string,MeshGrant[]>(),signals:unknown[]=[];
  const registry=new MeshRegistry((id,event,payload)=>{if(event==="voice:mesh-plan")plans.set(id,(payload as {grants:MeshGrant[]}).grants);else signals.push(payload);});
  const a=member("a"),b=member("b"),c=member("c",""),others=[a,b,c];
  registry.reconcile(a.room,others);assert.equal(registry.size,0);
  a.mic=true;b.listeners.add("a");c.listeners.add("a");
  registry.reconcile(a.room,others);assert.equal(registry.size,2);
  const grant=plans.get("a")!.find(g=>g.peer==="b")!;
  assert.equal(grant.send,true);assert.equal(grant.receive,false);
  assert.throws(()=>registry.signal("a","b",grant.id,sdp("offer","sendrecv")));
  assert.throws(()=>registry.signal("b","a",grant.id,sdp("answer","recvonly")));
  registry.signal("a","b",grant.id,sdp("offer","sendonly"));
  registry.signal("b","a",grant.id,sdp("answer","recvonly"));
  assert.equal(signals.length,2);assert.throws(()=>registry.signal("a","b",grant.id,sdp("offer","sendonly")));
  b.listeners.clear();registry.reconcile(a.room,others);assert.equal(registry.size,1);
  assert.throws(()=>registry.signal("a","b",grant.id,sdp("offer","sendonly")));
  c.mic=true;a.listeners.add("c");registry.reconcile(a.room,others);assert.equal(registry.size,1);
  a.blocked=true;registry.reconcile(a.room,others);assert.equal(registry.size,0);
  a.blocked=false;c.channel="private:other";registry.reconcile(a.room,others);assert.equal(registry.size,0);
});

test("ten managers allocate at most 45 bidirectional pair connections, no idle pairs",()=>{
  const registry=new MeshRegistry(()=>undefined),ms=Array.from({length:10},(_,i)=>member("p"+i));
  registry.reconcile("ROOM1",ms);assert.equal(registry.size,0);
  for(const m of ms)m.listeners=new Set(ms.filter(p=>p!==m).map(p=>p.id));
  ms[0].mic=true;registry.reconcile("ROOM1",ms);assert.equal(registry.size,9);
  for(const m of ms)m.mic=true;
  registry.reconcile("ROOM1",ms);assert.equal(registry.size,45);
  for(const m of ms)m.mic=false;
  registry.reconcile("ROOM1",ms);assert.equal(registry.size,0);
});

test("real Socket.IO direct mode needs no SFU or quota and isolates rooms",async(t)=>{
  const http=createServer(),io=new Server(http,{transports:["websocket"]});
  const ids=[issueParticipantCredential("ROOM1"),issueParticipantCredential("ROOM1"),issueParticipantCredential("ROOM2")];
  const gateway=registerVoiceGateway(io,{
    enabled:true,mode:"p2p",
    engine:{hasRoom:()=>true,getVoiceIdentity:(room,raw)=>raw?{privateRoom:false,person:{seat:raw,name:"Manager",team:"CSK",host:raw===ids[0]}}:{privateRoom:false,person:{seat:"",name:"Spectator",team:"",host:false}}},
    coordinator:{isTokenRevoked:async()=>false,onTokenRevoked:()=>()=>undefined},
    cache:{mode:"memory",consumeRateLimit:async()=>true,consumeSharedQuota:async()=>{throw Error("P2P must not consume SFU quota");}} as any,
    restoreRoom:async()=>undefined,
  });
  await new Promise<void>(resolve=>http.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+(http.address() as {port:number}).port+"/voice";
  const sockets:Socket[]=[];
  t.after(async()=>{for(const s of sockets)s.disconnect();await gateway.close();await new Promise<void>(resolve=>io.close(()=>resolve()));});
  async function join(roomId:string,participantId?:string){
    const s=connect(url,{autoConnect:false,forceNew:true,reconnection:false,transports:["websocket"],auth:{roomId,participantId}});sockets.push(s);
    await new Promise<void>((resolve,reject)=>{s.once("connect",resolve);s.once("connect_error",reject);s.connect();});return s;
  }
  const rpc=(s:Socket,action:string,extra:Record<string,unknown>={})=>s.timeout(2000).emitWithAck("voice:rpc",{action,...extra});
  const a=await join("ROOM1",ids[0]),b=await join("ROOM1",ids[1]),c=await join("ROOM2",ids[2]),spectator=await join("ROOM1");
  const init=await rpc(a,"init");assert.equal(init.mode,"p2p");assert.equal(init.iceServers[0].urls,"stun:stun.cloudflare.com:3478");
  assert.equal((await rpc(spectator,"mesh-state",{channel:"room",mic:true,listen:[]})).ok,false);
  assert.equal((await rpc(a,"publish",{})).ok,false);
  assert.equal((await rpc(b,"mesh-state",{channel:"room",mic:false,listen:[a.id]})).ok,true);
  const plan=new Promise<any>(resolve=>a.once("voice:mesh-plan",resolve));
  assert.equal((await rpc(a,"mesh-state",{channel:"room",mic:true,listen:[]})).ok,true);
  const grant=(await plan).grants[0] as MeshGrant;assert.equal(grant.peer,b.id);assert.equal(gateway.stats().meshPairs,1);
  assert.equal((await rpc(c,"mesh-signal",{target:a.id,id:grant.id,description:sdp("offer","recvonly")})).ok,false);
  const initiator=grant.initiator?a:b,answerer=grant.initiator?b:a;
  const offerDirection=grant.initiator?"sendonly":"recvonly",answerDirection=grant.initiator?"recvonly":"sendonly";
  const delivered=new Promise<any>(resolve=>answerer.once("voice:mesh-signal",resolve));
  assert.equal((await rpc(initiator,"mesh-signal",{target:answerer.id,id:grant.id,description:sdp("offer",offerDirection)})).ok,true);
  assert.equal((await delivered).id,grant.id);
  assert.equal((await rpc(answerer,"mesh-signal",{target:initiator.id,id:grant.id,description:sdp("answer",answerDirection)})).ok,true);
  assert.equal((await rpc(b,"mesh-state",{channel:"room",mic:false,listen:[]})).ok,true);
  assert.equal(gateway.stats().meshPairs,0);
});
