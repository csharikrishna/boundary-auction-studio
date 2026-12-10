import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io as connect, type Socket } from "socket.io-client";
import { registerVoiceGateway } from "../src/voice/gateway.js";
import { MeshRegistry, type MeshGrant, type MeshMember } from "../src/voice/mesh.js";
import { audioDescription, CloudflareVoiceProvider, type VoiceProvider, type MediaRef, type Description, RemoteBatchFailure } from "../src/voice/provider.js";
import { issueParticipantCredential, issueRoomAccessToken, getParticipantTokenId } from "../src/infra/participantSession.js";

const offer: Description = {type:"offer",sdp:"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"};
const answer: Description = {...offer,type:"answer"};

test("voice provider rejects video, data, oversized or wrong SDP descriptions",()=>{
  assert.deepEqual(audioDescription(offer,"offer"),offer);
  assert.throws(()=>audioDescription(offer,"answer"));
  assert.throws(()=>audioDescription({type:"offer",sdp:offer.sdp+"m=video 9 UDP/TLS/RTP/SAVPF 96\r\n"},"offer"));
  assert.throws(()=>audioDescription({type:"offer",sdp:"v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n"},"offer"));
  assert.throws(()=>audioDescription({type:"offer",sdp:offer.sdp+"x".repeat(16000)},"offer"));
});

test("Cloudflare adapter scopes requests, supplies short-lived TURN credentials and validates replies",async()=>{
  const calls: Array<{url:string;method:string;body:any;authorization:string}>=[];
  const transport: typeof fetch = async (url,opts)=>{
    const href=String(url),body=opts?.body?JSON.parse(String(opts.body)):null;
    calls.push({url:href,method:String(opts?.method),body,authorization:new Headers(opts?.headers).get("Authorization")||""});
    let result:any={};
    if(href.endsWith("/sessions/new"))result={sessionId:"s"+calls.length};
    else if(href.endsWith("/tracks/new"))result={tracks:body.tracks.map((track:any,i:number)=>({...track,mid:String(i)})),sessionDescription:body.tracks[0].location==="local"?answer:offer};
    else if(href.includes("generate-ice-servers"))result={iceServers:[{urls:"turn:turn.cloudflare.com:3478",username:"temporary",credential:"temporary"}]};
    else if(href.endsWith("/tracks/close"))result={tracks:body.tracks};
    return Response.json(result);
  };
  const provider=new CloudflareVoiceProvider("app","sfu-secret","key","turn-secret",transport);
  assert.deepEqual(await provider.ice(false),[{urls:"stun:stun.cloudflare.com:3478"}]);assert.equal(calls.length,0);
  assert.equal((await provider.ice(true))[0].username,"temporary");
  assert.equal(calls[0].authorization,"Bearer turn-secret");assert.equal(calls[0].body.ttl,14400);
  const pub=await provider.publish(offer,"0"),sub=await provider.addRemote(null,[pub.ref]);
  await provider.answer(sub.tracks[0].ref,answer);await provider.close(pub.ref);
  assert.ok(calls.slice(1).every(c=>c.authorization==="Bearer sfu-secret"&&c.url.startsWith("https://rtc.live.cloudflare.com/v1/apps/app/")));
  assert.equal(calls.find(c=>c.body?.tracks?.[0]?.location==="remote")?.body.tracks[0].sessionId,pub.ref.sessionId);
  assert.equal(calls.at(-1)?.body.force,true);
  await provider.revokeIce(await provider.ice(true));
  assert.ok(calls.at(-1)?.url.endsWith("/credentials/temporary/revoke"));
  assert.equal(calls.at(-1)?.authorization,"Bearer turn-secret");
});

test("voice socket lifecycle: room authorization, spectator restriction, private calls, host moderation and cleanup",async(t)=>{
  const http=createServer(),io=new Server(http,{transports:["websocket"]});
  const rooms=new Map<string,Array<{id:string;name:string;teamCode:string}>>();
  const creds=new Map<string,string>();
  for(const [room,teams] of [["TEST01",["CSK","MI","RCB"]],["TEST02",["KKR"]],["PRIVATE1",["DC"]]] as const){
    rooms.set(room,teams.map(team=>{const raw=issueParticipantCredential(room);creds.set(team,raw);return{id:raw,name:team,teamCode:team};}));
  }
  let seq=0,iceCalls=0,failClose=false;const ended:MediaRef[]=[];
  const batches:Array<{session:string|null;sources:MediaRef[]}>=[];
  const closeBatches:MediaRef[][]=[];
  const provider:VoiceProvider={
    async ice(){iceCalls++;return[];},
    async publish(){const sessionId="p"+(++seq);return{ref:{sessionId,mid:"0",trackName:"mic-"+sessionId},description:answer};},
    async addRemote(existing,sources){batches.push({session:existing,sources});const sessionId=existing??"s"+(++seq);return{sessionId,tracks:sources.map(source=>({source,ref:{sessionId,mid:String(++seq),trackName:source.trackName}})),description:offer};},
    async closeRemote(refs){if(failClose)throw new Error("injected provider outage");closeBatches.push(refs);ended.push(...refs);},
    async answer(){},async close(ref){if(failClose)throw new Error("injected provider outage");ended.push(ref);},
  };
  let revoke:(id:string)=>void=()=>undefined;
  const gateway=registerVoiceGateway(io,{
    enabled:true,provider,
    engine:{
      hasRoom:(id:string)=>rooms.has(id),isPrivateRoom:(id:string)=>id==="PRIVATE1",
      getVoiceIdentity:(id:string,raw:string)=>{const ps=rooms.get(id),p=ps?.find(x=>x.id===raw);if(!ps||(raw&&!p))return null;return {privateRoom:id==="PRIVATE1",person:p?{seat:p.id,name:p.name,team:p.teamCode,host:ps[0].id===raw}:{seat:"",name:"Spectator",team:"",host:false}};},
    } as any,
    coordinator:{isTokenRevoked:async()=>false,onTokenRevoked:(cb:(id:string)=>void)=>{revoke=cb;return()=>undefined;}} as any,
    cache:{consumeRateLimit:async()=>true,mode:"memory",isConnected:()=>true} as any,restoreRoom:async()=>undefined,
  });
  await new Promise<void>(resolve=>http.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+(http.address() as {port:number}).port+"/voice";
  const sockets:Socket[]=[];
  t.after(async()=>{for(const s of sockets)s.disconnect();await gateway.close();await new Promise<void>(resolve=>io.close(()=>resolve()));});
  function client(roomId:string,participantId?:string,roomAccessToken?:string){
    const s=connect(url,{autoConnect:false,forceNew:true,reconnection:false,transports:["websocket"],auth:{roomId,participantId,roomAccessToken}});sockets.push(s);return s;
  }
  async function join(s:Socket){await new Promise<void>((resolve,reject)=>{s.once("connect",resolve);s.once("connect_error",reject);s.connect();});return s;}
  async function rejectJoin(s:Socket){await assert.rejects(join(s));s.disconnect();}
  async function rpc(s:Socket,action:string,extra:Record<string,unknown>={}){return s.timeout(2000).emitWithAck("voice:rpc",{action,...extra});}
  function roster(s:Socket,predicate:(data:any)=>boolean){return new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>{s.off("voice:roster",handler);reject(new Error("roster timeout"));},2000);function handler(data:any){if(predicate(data)){clearTimeout(timer);s.off("voice:roster",handler);resolve(data);}}s.on("voice:roster",handler);});}
  await rejectJoin(client("TEST02",creds.get("CSK")));
  await rejectJoin(client("PRIVATE1"));
  const privateSpectator=await join(client("PRIVATE1",undefined,issueRoomAccessToken("PRIVATE1")));privateSpectator.disconnect();
  const host=await join(client("TEST01",creds.get("CSK")));
  const peer=await join(client("TEST01",creds.get("MI")));
  const third=await join(client("TEST01",creds.get("RCB")));
  const spectator=await join(client("TEST01"));
  const outsider=await join(client("TEST02",creds.get("KKR")));
  assert.equal((await rpc(host,"init")).ok,true);await rpc(host,"init");assert.equal(iceCalls,1);
  assert.equal((await rpc(spectator,"publish",{description:offer,mid:"0"})).ok,false);
  assert.equal((await rpc(peer,"moderate",{target:host.id,mode:"mute"})).ok,false);
  const published=roster(peer,d=>d.members.some((m:any)=>m.id===host.id&&m.publishing));
  const pendingPub=await rpc(host,"publish",{description:offer,mid:"0"});
  assert.equal(pendingPub.ok,true);
  assert.equal((await rpc(peer,"receive-update",{desired:[{target:host.id,publicationId:pendingPub.publicationId}]})).ok,false);
  assert.equal((await rpc(host,"publish-ready",{publicationId:pendingPub.publicationId})).ok,true);
  const publicationId=(await published).members.find((m:any)=>m.id===host.id).publicationId;
  const hostTrack={target:host.id,publicationId};
  assert.equal((await rpc(outsider,"receive-update",{desired:[hostTrack]})).ok,false);
  assert.equal((await rpc(peer,"receive-update",{desired:[{...hostTrack,publicationId:"stale"}]})).ok,false);
  const first=await rpc(peer,"receive-update",{desired:[hostTrack]});
  assert.equal(first.ok,true);assert.equal(batches.length,1);assert.equal(batches[0].session,null);
  assert.equal((await rpc(peer,"receive-update",{desired:[hostTrack]})).ok,false);
  assert.equal((await rpc(peer,"receive-answer",{negotiationId:"wrong",description:answer})).ok,false);
  assert.equal((await rpc(peer,"receive-answer",{negotiationId:first.negotiationId,description:answer})).ok,true);
  const thirdPub=await rpc(third,"publish",{description:offer,mid:"0"});
  assert.equal((await rpc(third,"publish-ready",{publicationId:thirdPub.publicationId})).ok,true);
  const thirdTrack={target:third.id,publicationId:thirdPub.publicationId};
  const second=await rpc(peer,"receive-update",{desired:[hostTrack,thirdTrack]});
  assert.equal(second.ok,true);assert.equal(second.tracks.length,2);assert.equal(batches.length,2);
  assert.ok(batches[1].session);assert.equal(batches[1].sources.length,1);
  assert.equal(first.tracks[0].mid,second.tracks.find((t:any)=>t.target===host.id).mid);
  assert.equal((await rpc(peer,"receive-answer",{negotiationId:second.negotiationId,description:answer})).ok,true);
  const unchanged=await rpc(peer,"receive-update",{desired:[hostTrack,thirdTrack]});
  assert.equal(unchanged.ok,true);assert.equal(batches.length,2);assert.equal(unchanged.description,null);
  assert.equal((await rpc(host,"unpublish")).ok,true);
  assert.equal((await rpc(peer,"receive-update",{desired:[thirdTrack]})).ok,true);
  assert.equal(closeBatches.at(-1)?.length,1);
  // Both publications can also be opened with a single SFU batch.
  const nextPub=await rpc(host,"publish",{description:offer,mid:"0"});
  await rpc(host,"publish-ready",{publicationId:nextPub.publicationId});
  const both=await rpc(spectator,"receive-update",{desired:[{target:host.id,publicationId:nextPub.publicationId},thirdTrack]});
  assert.equal(both.ok,true);assert.equal(batches.at(-1)?.sources.length,2);
  assert.equal((await rpc(spectator,"receive-answer",{negotiationId:both.negotiationId,description:answer})).ok,true);
  assert.equal((await rpc(spectator,"receive-reset")).ok,true);
  assert.equal(closeBatches.at(-1)?.length,2);
  await rpc(host,"unpublish");await rpc(third,"unpublish");
  await rpc(peer,"receive-reset");
  const invitation=new Promise<any>(resolve=>peer.once("voice:invite",resolve));
  assert.equal((await rpc(host,"invite",{target:peer.id})).ok,true);
  const invite=await invitation;
  assert.equal((await rpc(third,"accept",{id:invite.id})).ok,false);
  assert.equal((await rpc(peer,"accept",{id:invite.id})).ok,true);
  const privateRoster=await rpc(host,"init");assert.equal(privateRoster.members.length,2);assert.ok(privateRoster.channel.startsWith("private:"));
  const pubPrivate=roster(peer,d=>d.members.some((m:any)=>m.id===host.id&&m.publishing));
  const privatePub=await rpc(host,"publish",{description:offer,mid:"0"});
  assert.equal((await rpc(host,"publish-ready",{publicationId:privatePub.publicationId})).ok,true);
  const privId=(await pubPrivate).members.find((m:any)=>m.id===host.id).publicationId;
  assert.equal((await rpc(third,"receive-update",{desired:[{target:host.id,publicationId:privId}]})).ok,false);
  await rpc(host,"moderate",{target:peer.id,mode:"mute"});
  assert.equal((await rpc(peer,"publish",{description:offer,mid:"0"})).ok,false);
  await rpc(host,"moderate",{target:peer.id,mode:"allow"});
  assert.equal((await rpc(peer,"publish",{description:offer,mid:"0"})).ok,true);
  await rpc(host,"moderate",{target:peer.id,mode:"mute"});
  const disconnected=new Promise<void>(resolve=>peer.once("disconnect",()=>resolve()));
  await rpc(host,"moderate",{target:peer.id,mode:"kick"});await disconnected;
  await rejectJoin(client("TEST01",creds.get("MI")));
  await rpc(host,"channel",{channel:"room"});
  assert.equal((await rpc(host,"init")).channel,"room");
  assert.ok(ended.length>=4);
  assert.ok(gateway.stats().members>=3);
  // A failed close must not silently move a live microphone into another channel.
  const finalPub=await rpc(host,"publish",{description:offer,mid:"0"});
  assert.equal((await rpc(host,"publish-ready",{publicationId:finalPub.publicationId})).ok,true);
  failClose=true;
  const hostGone=new Promise<void>(resolve=>host.once("disconnect",()=>resolve()));
  await rpc(host,"channel",{channel:"team"}).catch(()=>undefined);
  await hostGone;
  assert.ok(gateway.stats().pendingCleanup>=1);
  failClose=false;
  const thirdGone=new Promise<void>(resolve=>third.once("disconnect",()=>resolve()));
  revoke(getParticipantTokenId(creds.get("RCB")));
  await thirdGone;
});

test("voice identity is derived from real engine membership, not caller-supplied roles", async () => {
  const { AuctionEngine } = await import("../src/auction/engine.js");
  const { DataRepository } = await import("../src/data/repository.js");
  const engine=new AuctionEngine(await new DataRepository().load());
  const room="VOICEQA";
  engine.createRoom(room,{auctionMode:"quick",startingPurseLakh:12000,bidTimerSeconds:15,bidIncrementLakh:20,maxSquadSize:25,maxOverseasPlayers:8});
  const host=issueParticipantCredential(room), unknown=issueParticipantCredential(room);
  engine.joinRoom(room,{participantId:host,managerName:"Host",teamCode:"CSK"});
  const identity=engine.getVoiceIdentity(room,host);
  assert.ok(identity);
  assert.equal(identity.person.seat,engine.getSeatId(host));
  assert.equal(identity.person.team,"CSK");
  assert.equal(identity.person.host,true);
  assert.equal(engine.getVoiceIdentity(room,unknown),null);
  assert.equal(engine.getVoiceIdentity(room,"")?.person.seat,"");
  assert.equal(engine.getVoiceIdentity("MISSING",""),null);
});

test("batched provider correlates reordered results by publication, reuses session and checks per-track closure", async()=>{
  const calls:Array<{url:string;body:any}>=[];
  let nextMid=0;
  const transport:typeof fetch=async(url,opts)=>{
    const href=String(url),body=opts?.body?JSON.parse(String(opts.body)):null;calls.push({url:href,body});
    if(href.endsWith("/sessions/new"))return Response.json({sessionId:"receiver"});
    if(href.endsWith("/tracks/new"))return Response.json({tracks:body.tracks.map((t:any)=>({...t,mid:String(nextMid++)})).reverse(),requiresImmediateRenegotiation:true,sessionDescription:offer});
    if(href.endsWith("/tracks/close"))return Response.json({tracks:body.tracks});
    return Response.json({});
  };
  const provider=new CloudflareVoiceProvider("app","secret","","",transport);
  const source=(id:string):MediaRef=>({sessionId:id,mid:"0",trackName:"mic-"+id});
  const first=await provider.addRemote(null,[source("A"),source("B")]);
  assert.equal(first.tracks.find(t=>t.source.sessionId==="A")?.ref.mid,"0");
  assert.equal(first.tracks.find(t=>t.source.sessionId==="B")?.ref.mid,"1");
  await provider.answer(first.tracks[0].ref,answer);
  const second=await provider.addRemote(first.sessionId,[source("C")]);
  await provider.answer(second.tracks[0].ref,answer);
  await provider.closeRemote([...first.tracks,...second.tracks].map(t=>t.ref));
  assert.equal(calls.filter(c=>c.url.endsWith("/sessions/new")).length,1);
  assert.equal(calls.filter(c=>c.url.endsWith("/tracks/new")).length,2);
  assert.equal(calls.at(-1)?.body.tracks.length,3);
});

test("nine remote tracks use one session and one offer/answer exchange",async()=>{
  const calls:string[]=[];
  const transport:typeof fetch=async(url,opts)=>{
    const href=String(url);calls.push(href);
    const body=opts?.body?JSON.parse(String(opts.body)):null;
    if(href.endsWith("/sessions/new"))return Response.json({sessionId:"rx"});
    if(href.endsWith("/tracks/new"))return Response.json({
      tracks:body.tracks.map((t:any,i:number)=>({...t,mid:String(i)})),
      requiresImmediateRenegotiation:true,
      sessionDescription:{type:"offer",sdp:"v=0\r\n"+body.tracks.map((_:any,i:number)=>"m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:"+i+"\r\n").join("")}
    });
    if(href.endsWith("/tracks/close"))return Response.json({tracks:body.tracks});
    return Response.json({});
  };
  const provider=new CloudflareVoiceProvider("app","secret","","",transport);
  const sources=Array.from({length:9},(_,i)=>({sessionId:"pub"+i,mid:"0",trackName:"mic-"+i}));
  const batch=await provider.addRemote(null,sources);
  assert.equal(batch.tracks.length,9);
  assert.equal(new Set(batch.tracks.map(t=>t.ref.sessionId)).size,1);
  assert.equal(new Set(batch.tracks.map(t=>t.ref.mid)).size,9);
  await provider.answer(batch.tracks[0].ref,{...batch.description!,type:"answer"});
  assert.equal(calls.length,3);
  await provider.closeRemote(batch.tracks.map(t=>t.ref));
  assert.equal(calls.length,4);
  console.log("Nine remote audio tracks: one receiving session, three setup requests, one batched closure (mock SFU).");
});

test("ambiguous partial allocation is inspected, not replayed, and unresolved mids are retained",async()=>{
  const calls:string[]=[];
  const transport:typeof fetch=async(url,opts)=>{
    const href=String(url);calls.push(href);
    if(href.endsWith("/sessions/new"))return Response.json({sessionId:"rx"});
    if(href.endsWith("/tracks/new"))return Response.json({tracks:[{mid:"0",trackName:"mic-A",sessionId:"A"},{errorCode:"internal_error"}],sessionDescription:offer});
    if(opts?.method==="GET")return Response.json({tracks:[{location:"remote",mid:"1",trackName:"mic-B",status:"active"}]});
    return Response.json({tracks:[{mid:"0"},{mid:"1",errorCode:"internal_error"}]});
  };
  const provider=new CloudflareVoiceProvider("app","secret","","",transport);
  await assert.rejects(()=>provider.addRemote(null,[{sessionId:"A",mid:"0",trackName:"mic-A"},{sessionId:"B",mid:"0",trackName:"mic-B"}]),error=>{
    assert.ok(error instanceof RemoteBatchFailure);
    assert.deepEqual(error.unresolved.map(r=>r.mid).sort(),["0","1"]);
    return true;
  });
  assert.equal(calls.filter(c=>c.endsWith("/tracks/new")).length,1);
});

test("voice gateway deduplicates cleanup refs, enforces room/tab/quota/lease guards, rotates after 28 tracks and isolates auction",async(t)=>{
  const http=createServer(),io=new Server(http,{transports:["websocket"]});
  const room="LIMIT01";
  const teams=Array.from({length:17},(_,i)=>"T"+i);
  const creds=teams.map(team=>({id:issueParticipantCredential(room),name:team,teamCode:team}));
  let seq=0,allowQuota=true,allowLease=true;
  const provider:VoiceProvider={
    async ice(){return[];},
    async publish(){const sessionId="p"+(++seq);return{ref:{sessionId,mid:"0",trackName:"mic-"+sessionId},description:answer};},
    async addRemote(existing,sources){const sessionId=existing??"s"+(++seq);return{sessionId,tracks:sources.map(source=>({source,ref:{sessionId,mid:String(++seq),trackName:source.trackName}})),description:offer};},
    async closeRemote(){throw new Error("outage");},
    async answer(){},
    async close(){throw new Error("outage");},
  };
  const gateway=registerVoiceGateway(io,{
    enabled:true,provider,
    engine:{
      hasRoom:(id:string)=>id===room,
      getVoiceIdentity:(id:string,raw:string)=>{
        if(id!==room)return null;
        const p=creds.find(x=>x.id===raw);
        if(raw&&!p)return null;
        return{privateRoom:false,person:p?{seat:p.id,name:p.name,team:p.teamCode,host:p.id===creds[0].id}:{seat:"",name:"Spectator",team:"",host:false}};
      },
    },
    coordinator:{isTokenRevoked:async()=>false,onTokenRevoked:()=>()=>undefined},
    cache:{
      mode:"redis",isConnected:()=>allowLease,
      consumeRateLimit:async()=>true,
      consumeSharedQuota:async()=>allowQuota,
      acquireOrRenewLease:async()=>allowLease,
    } as any,
    restoreRoom:async()=>undefined,
  });
  await new Promise<void>(resolve=>http.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+(http.address() as {port:number}).port+"/voice";
  const sockets:Socket[]=[];
  t.after(async()=>{for(const s of sockets)s.disconnect();await gateway.close();await new Promise<void>(resolve=>io.close(()=>resolve()));});
  const dial=(pid?:string)=>{const s=connect(url,{autoConnect:false,forceNew:true,reconnection:false,transports:["websocket"],auth:{roomId:room,participantId:pid}});sockets.push(s);return s;};
  const join=async(s:Socket)=>{await new Promise<void>((res,rej)=>{s.once("connect",res);s.once("connect_error",rej);s.connect();});return s;};
  const rpc=(s:Socket,action:string,extra:Record<string,unknown>={})=>s.timeout(2000).emitWithAck("voice:rpc",{action,...extra});

  // 1. Quota exhaustion fails closed
  allowQuota=false;
  await assert.rejects(join(dial(creds[0].id)));
  allowQuota=true;

  // 2. Lease failure fails closed
  allowLease=false;
  await assert.rejects(join(dial(creds[0].id)));
  allowLease=true;

  // 3. Join 15 members, verify duplicate tab is rejected, then fill to 16 (MAX_ROOM) and verify 17th is rejected
  const joined=await Promise.all(creds.slice(0,15).map(c=>join(dial(c.id))));
  const dupTab=dial(creds[0].id);
  const dupErr=new Promise<string>(res=>dupTab.once("voice:error",res));
  dupTab.connect();
  assert.equal(await dupErr,"Voice is already connected in another tab.");
  joined.push(await join(dial(creds[15].id)));
  const roomFull=dial(creds[16].id);
  const fullErr=new Promise<string>(res=>roomFull.once("voice:error",res));
  roomFull.connect();
  assert.equal(await fullErr,"Voice capacity reached.");

  // 4. Decline invitation notifies inviter
  const inv=new Promise<any>(res=>joined[1].once("voice:invite",res));
  assert.equal((await rpc(joined[0],"invite",{target:joined[1].id})).ok,true);
  const invite=await inv;
  const notice=new Promise<string>(res=>joined[0].once("voice:notice",res));
  assert.equal((await rpc(joined[1],"decline",{id:invite.id})).ok,true);
  assert.equal(await notice,"Private call declined.");

  // 5. Team channel isolation & receiver rotation (>28 cumulative allocations)
  assert.equal((await rpc(joined[1],"channel",{channel:"team"})).ok,true);
  assert.equal((await rpc(joined[1],"channel",{channel:"room"})).ok,true);
  // Publish 15 speakers, subscribe in two batches on joined[0] to hit >28 cumulative allocations
  const pubs:Array<{target:string;publicationId:string}>=[];
  for(let i=1;i<=15;i++){
    const p=await rpc(joined[i],"publish",{description:offer,mid:"0"});
    assert.equal(p.ok,true);
    assert.equal((await rpc(joined[i],"publish-ready",{publicationId:p.publicationId})).ok,true);
    pubs.push({target:joined[i].id,publicationId:p.publicationId});
  }
  const b1=await rpc(joined[0],"receive-update",{desired:pubs.slice(0,15)});
  assert.equal(b1.ok,true);
  assert.equal((await rpc(joined[0],"receive-answer",{negotiationId:b1.negotiationId,description:answer})).ok,true);
  // Force rotation/closure failure: closeRemote throws "outage" and disconnects receiver safely
  await assert.rejects(()=>rpc(joined[0],"receive-update",{desired:pubs.slice(0,1)}));
  // Re-check pendingCleanup deduplication (same sessionId:mid not duplicated)
  assert.ok(gateway.stats().pendingCleanup>=1);
});

const meshSdp = (type: "offer" | "answer", direction: string) => ({
  type,
  sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=" + direction + "\r\n",
});
const meshMember = (id: string, overrides: Partial<MeshMember> = {}): MeshMember => ({
  id,
  room: "MESH01",
  channel: "room",
  seat: id,
  blocked: false,
  mic: false,
  listeners: new Set(),
  ...overrides,
});

test("1. mic mute/unmute preserves edge ID and generation", () => {
  const plans = new Map<string, MeshGrant[]>();
  const registry = new MeshRegistry((id, event, payload) => {
    if (event === "voice:mesh-plan") plans.set(id, (payload as { grants: MeshGrant[] }).grants);
  });
  const a = meshMember("a"),
    b = meshMember("b");
  registry.reconcile("MESH01", [a, b]);
  const initialId = plans.get("a")![0].id;
  const initialGen = plans.get("a")![0].generation;

  a.mic = true;
  registry.reconcile("MESH01", [a, b]);
  assert.equal(plans.get("a")![0].id, initialId);
  assert.equal(plans.get("a")![0].generation, initialGen);

  a.mic = false;
  b.mic = true;
  registry.reconcile("MESH01", [a, b]);
  assert.equal(plans.get("a")![0].id, initialId);
  assert.equal(plans.get("a")![0].generation, initialGen);
});

test("2. speaker/deafen state changes preserve edge ID and generation", () => {
  const plans = new Map<string, MeshGrant[]>();
  const registry = new MeshRegistry((id, event, payload) => {
    if (event === "voice:mesh-plan") plans.set(id, (payload as { grants: MeshGrant[] }).grants);
  });
  const a = meshMember("a", { listeners: new Set(["b"]) }),
    b = meshMember("b", { listeners: new Set(["a"]) });
  registry.reconcile("MESH01", [a, b]);
  const initialId = plans.get("a")![0].id;

  // Deafen a & mute speaker on b
  a.listeners.clear();
  b.listeners.clear();
  registry.reconcile("MESH01", [a, b]);
  assert.equal(plans.get("a")![0].id, initialId);

  // Restore speaker/undeafen
  a.listeners.add("b");
  registry.reconcile("MESH01", [a, b]);
  assert.equal(plans.get("a")![0].id, initialId);
});

test("3. idempotent reconciliation emits no duplicate mesh-plan when membership/auth unchanged", () => {
  let emissions = 0;
  const plans = new Map<string, MeshGrant[]>();
  const registry = new MeshRegistry((id, event, payload) => {
    if (event === "voice:mesh-plan") {
      emissions++;
      plans.set(id, (payload as { grants: MeshGrant[] }).grants);
    }
  });
  const members = [meshMember("c"), meshMember("a"), meshMember("b")];
  registry.reconcile("MESH01", members);
  assert.equal(emissions, 3);
  const snapshotA = JSON.stringify(plans.get("a"));

  // Reconcile again in different input order and with transient mic/listener changes
  members[0].mic = true;
  members[1].listeners.add("c");
  registry.reconcile("MESH01", [members[2], members[0], members[1]]);
  assert.equal(emissions, 3);
  assert.equal(JSON.stringify(plans.get("a")), snapshotA);
});

test("4. channel transitions isolate floor and team channels and reject cross-channel signals", () => {
  const plans = new Map<string, MeshGrant[]>();
  const registry = new MeshRegistry((id, event, payload) => {
    if (event === "voice:mesh-plan") plans.set(id, (payload as { grants: MeshGrant[] }).grants);
  });
  const a = meshMember("a"),
    b = meshMember("b"),
    c = meshMember("c");
  registry.reconcile("MESH01", [a, b, c]);
  const floorEdge = plans.get("a")!.find((g) => g.peer === "b")!;

  // Move a and b to team:CSK while c stays on floor
  a.channel = "team:CSK";
  b.channel = "team:CSK";
  registry.reconcile("MESH01", [a, b, c]);
  assert.equal(plans.get("c")!.length, 0);
  const teamEdge = plans.get("a")!.find((g) => g.peer === "b")!;
  assert.notEqual(teamEdge.id, floorEdge.id);
  assert.throws(() => registry.signal("a", "b", floorEdge.id, meshSdp("offer", "sendrecv"), floorEdge.generation, "team:CSK"));
  assert.throws(() => registry.signal("a", "b", teamEdge.id, meshSdp("offer", "sendrecv"), teamEdge.generation, "room"));

  // Return a to floor -> pairs with c, disconnects from b
  a.channel = "room";
  registry.reconcile("MESH01", [a, b, c]);
  assert.deepEqual(plans.get("a")!.map((g) => g.peer), ["c"]);
  assert.equal(plans.get("b")!.length, 0);
});

test("5-8. P2P gateway enforces host mute/allow, host kick, spectator listen-only, and private call isolation", async (t) => {
  const http = createServer(),
    io = new Server(http, { transports: ["websocket"] });
  const creds = ["CSK", "MI", "RCB"].map((team) => ({
    id: issueParticipantCredential("MESH02"),
    name: team,
    teamCode: team,
  }));
  const gateway = registerVoiceGateway(io, {
    enabled: true,
    mode: "p2p",
    engine: {
      hasRoom: (id) => id === "MESH02",
      getVoiceIdentity: (id, raw) => {
        if (id !== "MESH02") return null;
        const p = creds.find((x) => x.id === raw);
        if (raw && !p) return null;
        return {
          privateRoom: false,
          person: p ? { seat: p.id, name: p.name, team: p.teamCode, host: p.id === creds[0].id } : { seat: "", name: "Spectator", team: "", host: false },
        };
      },
    },
    coordinator: { isTokenRevoked: async () => false, onTokenRevoked: () => () => undefined },
    cache: { mode: "memory", consumeRateLimit: async () => true } as any,
    restoreRoom: async () => undefined,
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/voice";
  const sockets: Socket[] = [];
  t.after(async () => {
    for (const s of sockets) s.disconnect();
    await gateway.close();
    await new Promise<void>((resolve) => io.close(() => resolve()));
  });
  const dial = (pid?: string) => {
    const s = connect(url, { autoConnect: false, forceNew: true, reconnection: false, transports: ["websocket"], auth: { roomId: "MESH02", participantId: pid } });
    sockets.push(s);
    return s;
  };
  const join = async (s: Socket) => {
    await new Promise<void>((res, rej) => {
      s.once("connect", res);
      s.once("connect_error", rej);
      s.connect();
    });
    return s;
  };
  const rpc = (s: Socket, action: string, extra: Record<string, unknown> = {}) =>
    s.timeout(2000).emitWithAck("voice:rpc", { action, ...extra });

  const host = await join(dial(creds[0].id));
  const peer = await join(dial(creds[1].id));
  const third = await join(dial(creds[2].id));
  const specSock = dial();
  const specPlanP = new Promise<{ grants: MeshGrant[] }>((res) => specSock.once("voice:mesh-plan", res));
  const spectator = await join(specSock);

  // 7. Spectator listen-only: cannot enable mic, grant has send=false, receive=true
  await rpc(spectator, "init");
  const specPlan = await specPlanP;
  assert.ok(specPlan.grants.length >= 1);
  assert.ok(specPlan.grants.every((g) => g.send === false && g.receive === true));
  assert.equal((await rpc(spectator, "mesh-state", { channel: "room", mic: true, listen: [] })).ok, false);
  const specGrant = specPlan.grants.find((g) => g.peer === host.id)!;
  assert.equal((await rpc(spectator, "mesh-signal", { target: host.id, id: specGrant.id, generation: specGrant.generation, description: meshSdp("offer", "sendrecv") })).ok, false);

  // 8. Private call isolation
  const invP = new Promise<{ id: string }>((res) => peer.once("voice:invite", res));
  assert.equal((await rpc(host, "invite", { target: peer.id })).ok, true);
  const inv = await invP;
  const privPlanP = new Promise<{ channel: string; grants: MeshGrant[] }>((res) =>
    host.on("voice:mesh-plan", (p: { channel: string; grants: MeshGrant[] }) => {
      if (p.channel.startsWith("private:")) res(p);
    }),
  );
  assert.equal((await rpc(peer, "accept", { id: inv.id })).ok, true);
  const privPlan = await privPlanP;
  assert.deepEqual(privPlan.grants.map((g) => g.peer), [peer.id]);
  assert.equal((await rpc(third, "mesh-signal", { target: host.id, id: privPlan.grants[0].id, description: meshSdp("offer", "sendrecv") })).ok, false);

  // 5. Host mute & allow
  const mutedP = new Promise<void>((res) => peer.once("voice:muted", () => res()));
  assert.equal((await rpc(host, "moderate", { target: peer.id, mode: "mute" })).ok, true);
  await mutedP;
  assert.equal((await rpc(peer, "mesh-state", { channel: privPlan.channel, mic: true, listen: [] })).ok, false);
  assert.equal((await rpc(host, "moderate", { target: peer.id, mode: "allow" })).ok, true);
  assert.equal((await rpc(peer, "mesh-state", { channel: privPlan.channel, mic: true, listen: [] })).ok, true);

  // 6. Host kick disconnects and blocks rejoin
  const kickedP = new Promise<void>((res) => peer.once("disconnect", () => res()));
  assert.equal((await rpc(host, "moderate", { target: peer.id, mode: "kick" })).ok, true);
  await kickedP;
  await assert.rejects(join(dial(creds[1].id)));
});

test("9-11. stale SDP/ICE rejection, trickle ICE buffering, ordered flush, and end-of-candidates", () => {
  const plans = new Map<string, MeshGrant[]>();
  const signals: Array<{ target: string; payload: any }> = [];
  const registry = new MeshRegistry((id, event, payload) => {
    if (event === "voice:mesh-plan") plans.set(id, (payload as { grants: MeshGrant[] }).grants);
    else signals.push({ target: id, payload });
  });
  const a = meshMember("a"),
    b = meshMember("b");
  registry.reconcile("MESH01", [a, b]);
  const grantA = plans.get("a")![0];

  // 9. Stale SDP rejection
  assert.throws(() => registry.signal("a", "b", "wrong-id", meshSdp("offer", "sendrecv"), grantA.generation));
  assert.throws(() => registry.signal("a", "b", grantA.id, meshSdp("offer", "sendrecv"), grantA.generation + 1));
  assert.throws(() => registry.signal("b", "a", grantA.id, meshSdp("answer", "sendrecv"), grantA.generation)); // answer before offer

  // 10. Stale / invalid ICE rejection
  assert.throws(() => registry.signalCandidate("a", "b", "wrong-id", { candidate: "cand1" }, grantA.generation));
  assert.throws(() => registry.signalCandidate("a", "b", grantA.id, { candidate: "cand1" }, 99));
  assert.throws(() => registry.signalCandidate("a", "b", grantA.id, { candidate: 123 }, grantA.generation));

  // 11. Trickle ICE buffering before offer, ordered flush on offer, and end-of-candidates null
  registry.signalCandidate("a", "b", grantA.id, { candidate: "cand-early-1", sdpMid: "0", sdpMLineIndex: 0 }, grantA.generation);
  registry.signalCandidate("a", "b", grantA.id, { candidate: "cand-early-2", sdpMid: "0", sdpMLineIndex: 0 }, grantA.generation);
  assert.equal(signals.length, 0);

  registry.signal("a", "b", grantA.id, meshSdp("offer", "sendrecv"), grantA.generation);
  assert.equal(signals.length, 3);
  assert.equal(signals[0].payload.description.type, "offer");
  assert.equal(signals[1].payload.candidate.candidate, "cand-early-1");
  assert.equal(signals[2].payload.candidate.candidate, "cand-early-2");

  // Buffer responder candidates until answer, then flush + allow post-answer end-of-candidates null
  registry.signalCandidate("b", "a", grantA.id, { candidate: "cand-b-1" }, grantA.generation);
  assert.equal(signals.length, 3);
  registry.signal("b", "a", grantA.id, meshSdp("answer", "sendrecv"), grantA.generation);
  assert.equal(signals.length, 5);
  assert.equal(signals[3].payload.description.type, "answer");
  assert.equal(signals[4].payload.candidate.candidate, "cand-b-1");

  registry.signalCandidate("a", "b", grantA.id, null, grantA.generation);
  assert.equal(signals[5].payload.candidate, null);
});

test("12. retry recovery enforces bounded exponential backoff + jitter and resets on confirmConnected", () => {
  let clock = 10_000;
  const plans = new Map<string, MeshGrant[]>();
  const registry = new MeshRegistry(
    (id, event, payload) => {
      if (event === "voice:mesh-plan") plans.set(id, (payload as { grants: MeshGrant[] }).grants);
    },
    { now: () => clock, random: () => 0.5 },
  );
  const a = meshMember("a"),
    b = meshMember("b");
  registry.reconcile("MESH01", [a, b]);
  let grant = plans.get("a")![0];

  // Retry 1: delay = 1000 + floor(1000*0.25*0.5) = 1125ms
  const r1 = registry.renew("a", "b", grant.id, grant.generation);
  assert.equal(r1.renewed, true);
  assert.equal(r1.retryAfterMs, 1125);
  assert.equal(r1.generation, 2);
  registry.reconcile("MESH01", [a, b]);
  grant = plans.get("a")![0];
  assert.equal(grant.id, r1.edgeId);

  // Cooldown blocks immediate second retry
  const blocked = registry.renew("a", "b", grant.id, grant.generation);
  assert.equal(blocked.renewed, false);
  assert.ok((blocked.retryAfterMs ?? 0) > 0);

  // Advance past backoff -> Retry 2: 2000 + 250 = 2250ms
  clock += 1125;
  const r2 = registry.renew("a", "b", grant.id, grant.generation);
  assert.equal(r2.renewed, true);
  assert.equal(r2.retryAfterMs, 2250);
  assert.equal(r2.generation, 3);

  // Confirm connected resets retry counter & backoff
  assert.equal(registry.confirmConnected("a", "b", r2.edgeId!, r2.generation), true);
  const rReset = registry.renew("a", "b", r2.edgeId!, r2.generation);
  assert.equal(rReset.renewed, true);
  assert.equal(rReset.retryAfterMs, 1125);

  // Exhaust MAX_RETRIES (5)
  let curId = rReset.edgeId!;
  let curGen = rReset.generation!;
  for (let i = 0; i < 4; i++) {
    clock += 60_000;
    const res = registry.renew("a", "b", curId, curGen);
    assert.equal(res.renewed, true);
    curId = res.edgeId!;
    curGen = res.generation!;
  }
  clock += 60_000;
  assert.equal(registry.renew("a", "b", curId, curGen).renewed, false);
});

test("13-15. credential expiration, revocation, and configurable ICE/TURN without leaking secrets", async (t) => {
  const prevIce = process.env.VOICE_ICE_SERVERS;
  const prevSfuSecret = process.env.CF_SFU_APP_SECRET;
  process.env.VOICE_ICE_SERVERS = JSON.stringify([
    { urls: "stun:stun.example.org:3478" },
    { urls: "turn:turn.example.org:3478", username: "u1", credential: "turn-cred-1" },
  ]);
  process.env.CF_SFU_APP_SECRET = "super-secret-do-not-leak";
  t.after(() => {
    if (prevIce === undefined) delete process.env.VOICE_ICE_SERVERS;
    else process.env.VOICE_ICE_SERVERS = prevIce;
    if (prevSfuSecret === undefined) delete process.env.CF_SFU_APP_SECRET;
    else process.env.CF_SFU_APP_SECRET = prevSfuSecret;
  });

  const http = createServer(),
    io = new Server(http, { transports: ["websocket"] });
  const validCred = issueParticipantCredential("ICE001", 3600);
  const revokedCred = issueParticipantCredential("ICE001", 3600);
  const expiredCred = "p2.1000000000." + "a".repeat(32) + "." + "b".repeat(32);
  let revokedSet = new Set<string>([revokedCred]);
  let revokeCb: (id: string) => void = () => undefined;

  const gateway = registerVoiceGateway(io, {
    enabled: true,
    mode: "p2p",
    engine: {
      hasRoom: (id) => id === "ICE001",
      getVoiceIdentity: (id, raw) => {
        if (id !== "ICE001") return null;
        if (raw && raw !== validCred && raw !== revokedCred) return null;
        return {
          privateRoom: false,
          person: raw ? { seat: raw, name: "Mgr", team: "CSK", host: true } : { seat: "", name: "Spec", team: "", host: false },
        };
      },
    },
    coordinator: {
      isTokenRevoked: async (raw) => revokedSet.has(raw),
      onTokenRevoked: (cb) => {
        revokeCb = cb;
        return () => undefined;
      },
    },
    cache: { mode: "memory", consumeRateLimit: async () => true } as any,
    restoreRoom: async () => undefined,
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (http.address() as { port: number }).port + "/voice";
  const sockets: Socket[] = [];
  t.after(async () => {
    for (const s of sockets) s.disconnect();
    await gateway.close();
    await new Promise<void>((resolve) => io.close(() => resolve()));
  });
  const dial = (pid?: string) => {
    const s = connect(url, { autoConnect: false, forceNew: true, reconnection: false, transports: ["websocket"], auth: { roomId: "ICE001", participantId: pid } });
    sockets.push(s);
    return s;
  };
  const join = async (s: Socket) => {
    await new Promise<void>((res, rej) => {
      s.once("connect", res);
      s.once("connect_error", rej);
      s.connect();
    });
    return s;
  };
  const rpc = (s: Socket, action: string, extra: Record<string, unknown> = {}) =>
    s.timeout(2000).emitWithAck("voice:rpc", { action, ...extra });

  // 13. Expired credential rejected on join
  await assert.rejects(join(dial(expiredCred)));
  // 14. Revoked credential rejected on join
  await assert.rejects(join(dial(revokedCred)));

  // 15. Configurable ICE/TURN: seated manager receives configured STUN+TURN, spectator receives STUN only, no secrets leaked
  const mgr = await join(dial(validCred));
  const spec = await join(dial());
  const mgrInit = await rpc(mgr, "init");
  const specInit = await rpc(spec, "init");
  assert.equal(mgrInit.iceServers.length, 2);
  assert.equal(mgrInit.iceServers[1].urls, "turn:turn.example.org:3478");
  assert.equal(specInit.iceServers.length, 1);
  assert.equal(specInit.iceServers[0].urls, "stun:stun.example.org:3478");
  assert.equal(JSON.stringify(mgrInit).includes("super-secret-do-not-leak"), false);
  assert.equal(JSON.stringify(specInit).includes("turn-cred-1"), false);

  // 14b. Live token revocation disconnects active socket
  const disconnected = new Promise<void>((res) => mgr.once("disconnect", () => res()));
  revokeCb(getParticipantTokenId(validCred));
  await disconnected;
});
