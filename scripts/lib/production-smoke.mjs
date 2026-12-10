import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

function requireCheck(condition, label) {
  if (!condition) throw new Error(label);
}
export function smokeOrigin(value, confirmation, local = false) {
  const u = new URL(value);
  requireCheck(!u.username && !u.password && u.pathname === "/" && !u.search && !u.hash, "Use a bare API origin");
  requireCheck(u.protocol === "https:" || (local && u.protocol === "http:" && ["127.0.0.1","localhost"].includes(u.hostname)), "HTTPS required outside local fixture");
  requireCheck(u.origin === confirmation, "Explicit origin confirmation must match");
  return u.origin;
}
async function boundedBody(response, maxBytes) {
  const reader=response.body?.getReader();
  requireCheck(reader,"Missing response body");
  let size=0;
  const chunks=[];
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      requireCheck(size<=maxBytes,"Response exceeds smoke size limit");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(()=>{}); }
  return Buffer.concat(chunks);
}

// One private, non-durable room. Never target existing rooms, retry ambiguous
// mutations, run a load test, or send operator/admin credentials.
export class SmokeFailure extends Error {}
export async function runSmoke(origin,{fetcher=fetch,connect,roomId="QA"+randomBytes(6).toString("hex").toUpperCase()}={}) {
  requireCheck(/^QA[A-F0-9]{12}$/.test(roomId),"Invalid generated smoke room ID");
  const steps=[], sockets=[];
  let activeStep="initialization";
  let completed=false, host="", access="", peer="";
  const roomPath="/api/rooms/"+roomId;
  async function request(path, method="GET", body, credentials={}, expected=200, binary=false) {
    const response=await fetcher(origin+path,{method,redirect:"error",signal:AbortSignal.timeout(20000),
      headers:{...(body?{"Content-Type":"application/json"}:{}),...credentials},
      ...(body?{body:JSON.stringify(body)}:{})});
    if(response.status!==expected) {
      await response.body?.cancel();
      throw new Error(method+" "+path+" expected "+expected+", got "+response.status);
    }
    const raw=await boundedBody(response,binary?10*1024*1024:2*1024*1024);
    return binary?raw:JSON.parse(raw.toString("utf8"));
  }
  const headers=()=>({"x-participant-id":host,"x-room-access":access});
  const peerHeaders=()=>({"x-participant-id":peer,"x-room-access":access});
  async function step(label,fn) { activeStep=label; await fn(); steps.push({label,status:"pass"}); }
  async function joined(token) {
    const socket=connect(origin,{transports:["websocket"],forceNew:true,reconnection:false,autoConnect:false,timeout:8000});
    sockets.push(socket);
    await new Promise((resolve,reject)=>{
      socket.once("connect",resolve);
      socket.once("connect_error",()=>reject(new Error("Socket connection failed")));
      socket.connect();
    });
    let snapshot=null;
    socket.on("room:state",state=>{if(state?.roomId===roomId)snapshot=state;});
    const ack=await socket.timeout(8000).emitWithAck("room:join",{roomId,participantId:token,roomAccessToken:access});
    requireCheck(ack?.ok && ack.roomId===roomId && snapshot && snapshot.version>=ack.version,"Socket join snapshot mismatch");
    return {socket, snapshot:()=>snapshot};
  }
  try {
    await step("Private test room creation",async()=>{
      const state=await request("/api/rooms","POST",{
        roomId,bidTimerSeconds:60,startingPurseLakh:12000,bidIncrementLakh:20,
        maxSquadSize:25,maxOverseasPlayers:8,auctionMode:"quick",bidIncrementMode:"ipl",
        autoAdvanceSeconds:2,aiBotsEnabled:false,isPrivate:true,isTestRoom:true,
        roomPasscode:randomBytes(16).toString("hex"),creator:{managerName:"Smoke Host",teamCode:"CSK"},
      },{},201);
      requireCheck(state.roomId===roomId && state.settings?.isTestRoom===true && state.settings?.isPrivate===true,"Room isolation not confirmed");
      requireCheck(typeof state.participantCredential==="string" && typeof state.roomAccessToken==="string","Missing room credentials");
      host=state.participantCredential;access=state.roomAccessToken;
    });
    await step("Anonymous private access denied",async()=>{await request(roomPath,"GET",undefined,{},403);});
    await step("Second participant",async()=>{
      const state=await request(roomPath+"/join","POST",{managerName:"Smoke Peer",teamCode:"MI"},{"x-room-access":access});
      requireCheck(state.roomId===roomId && typeof state.participantCredential==="string","Peer join failed");
      peer=state.participantCredential;
    });
    let a,b,lot,winningAmount;
    await step("Socket joins and authoritative start",async()=>{
      a=await joined(host);b=await joined(peer);
      requireCheck((await a.socket.timeout(8000).emitWithAck("room:start",{roomId})).ok,"Start rejected");
      const state=await request(roomPath,"GET",undefined,headers());
      requireCheck(state.currentAuction?.status==="active","No active lot");
      lot=state.currentAuction;
    });
    await step("Bid, reconnect and state convergence",async()=>{
      const amount=lot.nextBidLakh??lot.player.basePrice;
      winningAmount=amount;
      const ack=await b.socket.timeout(8000).emitWithAck("auction:bid",{roomId,teamCode:"MI",playerId:lot.player.id,amountLakh:amount});
      requireCheck(ack?.ok,"Bid rejected");
      b.socket.disconnect();
      b=await joined(peer);
      const state=await request(roomPath,"GET",undefined,peerHeaders());
      requireCheck(state.currentAuction?.highestTeamCode==="MI" && state.currentAuction.currentBidLakh===amount,"Bid state not authoritative");
      const snapshot=b.snapshot();
      requireCheck(snapshot?.currentAuction?.highestTeamCode==="MI" && snapshot.version<=state.version,"Reconnect did not restore accepted bid");
    });
    let finalResult;
    await step("Finalize isolated auction",async()=>{
      const state=await request(roomPath+"/end","POST",{},headers());
      requireCheck(state.status==="complete","Finalization failed");
      requireCheck(state.result?.policy==="championship-v1"&&state.result.outcome==="no_contest"&&state.result.leaderCodes.length===0,"Single-squad smoke must not declare a champion");
      finalResult=state.result;
      completed=true;
    });
    await step("Authorized exports and private archive",async()=>{
      await request(roomPath+"/archive","GET",undefined,{},403);
      const archive=await request(roomPath+"/archive","GET",undefined,headers());
      requireCheck(isDeepStrictEqual(archive.result,finalResult),"Archive championship result differs from finalized state");
      requireCheck(archive.teams?.some(team=>team.code==="MI"&&team.squad?.some(p=>p.id===lot.player.id && p.priceLakh===winningAmount)),"Final archive missing purchased player");
      const pdf=await request(roomPath+"/archive/exports/pdf","GET",undefined,headers(),200,true);
      requireCheck(pdf.subarray(0,5).toString()==="%PDF-","Invalid PDF signature");
      const xlsx=await request(roomPath+"/archive/exports/xlsx","GET",undefined,headers(),200,true);
      requireCheck(xlsx.length>=4&&xlsx.readUInt32LE(0)===0x04034b50,"Invalid XLSX signature");
    });
    return {roomId,steps,completed,cleanup:"Sockets disconnected; private test room expires under existing TTL; no durable archive expected"};
  } catch(error) {
    // No retries after ambiguous mutations; never finalize an unconfirmed room.
    // The isolated test room expires under existing cleanup policy.
    const safe=new SmokeFailure("Smoke failed at "+activeStep+" after "+steps.length+" completed checks; room "+roomId);
    throw safe;
  } finally {
    for(const socket of sockets)socket.disconnect();
    // On failed/ambiguous operations, do not perform another mutation.
    // Do not claim immediate deletion: no public delete route exists.
  }
}
