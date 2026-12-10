import type {Express,Request} from "express";
import type {AuctionEngine,PersistedRoomSnapshot} from "../auction/engine.js";
import type {CacheClient} from "../infra/redisCache.js";
import type {SupabaseStore} from "../infra/supabaseStore.js";
import type {RoomCoordinator} from "../infra/roomCoordinator.js";
import {verifyParticipantCredential,verifyRoomAccessToken,getParticipantTokenId} from "../infra/participantSession.js";
import {projectArchive} from "../exports/projection.js";
import {renderArchiveFile} from "../exports/exportService.js";
import {asyncRoute} from "./utils.js";
export function registerArchiveRoutes(app:Express,deps:{engine:AuctionEngine;cache:CacheClient;supabase:SupabaseStore;coordinator?:RoomCoordinator;flushRoom?:(roomId:string)=>Promise<void>}){
 let active=0;
 const route=(format?:"pdf"|"xlsx")=>asyncRoute(async(req:Request,res)=>{
 res.setHeader("Cache-Control","private, no-store");res.setHeader("CDN-Cache-Control","no-store");
 const id=String(req.params.roomId).trim().toUpperCase(),ip=req.ip||req.socket.remoteAddress||"unknown";
 if(!/^[A-Z0-9-]{4,16}$/.test(id))return res.status(404).json({error:"Archive not found."});
 const scope=format?"export":"read";
 if(!await deps.cache.consumeRateLimit("archive-"+scope+"-ip:"+ip,format?10:60,60000))return res.status(429).json({error:"Too many archive requests."});
 let stored:{snapshot_json:PersistedRoomSnapshot;completed_at:string|null;expires_at:string|null}|null=null;
 if(deps.supabase.enabled){if(!deps.supabase.loadArchive)return res.status(503).json({error:"Archive storage unavailable."});if(deps.engine.hasRoom(id)&&deps.engine.getState(id).status==="complete")await deps.flushRoom?.(id);stored=await deps.supabase.loadArchive<PersistedRoomSnapshot>(id);}
 if(!stored){const snapshot=deps.engine.exportRoomSnapshot(id);if(snapshot?.state.status==="complete"&&(!deps.supabase.enabled||snapshot.state.settings.isTestRoom||id==="TEST"||id==="STARTER"))stored={snapshot_json:snapshot,completed_at:null,expires_at:null};}
 if(!stored)return res.status(404).json({error:"Final results unavailable or expired."});
 const s=stored.snapshot_json.state;
 if(s.status!=="complete")return res.status(409).json({error:"Auction is not complete."});
 const raw=verifyParticipantCredential(id,req.headers["x-participant-id"]);
 const member=Boolean(raw&&s.teams.some(t=>t.ownerParticipantId===raw)&&!(await deps.coordinator?.isTokenRevoked(raw))&&!(deps.supabase.enabled&&await deps.supabase.isSessionRevoked(getParticipantTokenId(raw))));
 const viewer=verifyRoomAccessToken(id,req.headers["x-room-access"]);
 if(s.settings.isPrivate&&!member&&!viewer)return res.status(403).json({error:"Private archive requires room access.",requiresPasscode:true});
 if(format&&!member&&!viewer)return res.status(403).json({error:"Only participants or authorized viewers may export."});
 if(!await deps.cache.consumeRateLimit("archive-"+scope+"-room:"+id,format?5:60,60000))return res.status(429).json({error:"Too many archive requests."});
 const archive=projectArchive(s,stored.completed_at,stored.expires_at,stored.snapshot_json);
 if(!format)return res.json({...archive,canExport:Boolean(member||viewer)});
 if(archive.teams.length>15||archive.teams.reduce((n,t)=>n+t.squad.length,0)>1000||archive.trades.length>4000)return res.status(413).json({error:"Archive exceeds export limits."});
 if(active>=2)return res.status(503).json({error:"Export capacity reached; retry shortly."});
 active++;
 let file:Buffer;try{file=await renderArchiveFile(archive,format);}finally{active--;}
 if(file.length>10*1024*1024)return res.status(413).json({error:"Export exceeds size limit."});
 res.setHeader("Content-Type",format==="pdf"?"application/pdf":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
 res.setHeader("Content-Disposition",`attachment; filename="Boundary-${id}.${format}"`);return res.send(file);
 });
 app.get("/api/rooms/:roomId/archive",route());
 app.get("/api/rooms/:roomId/archive/exports/pdf",route("pdf"));
 app.get("/api/rooms/:roomId/archive/exports/xlsx",route("xlsx"));
}
