"use client";
import { io, type Socket } from "socket.io-client";
import { resolveSocketUrl } from "../api";
import { MeshClient, type MeshGrant, type MeshSignal } from "./mesh";

export type VoiceMember = { id: string; seat: string; name: string; team: string; host: boolean; publishing: boolean; publicationId: string; blocked: boolean };
type Invite = { id: string; name: string; team: string };
export type VoiceState = { status: "off"|"connecting"|"connected"|"reconnecting"; channel: string; members: VoiceMember[]; self: string; mode: "p2p"|"sfu"|null;
  mic: boolean; speaker: boolean; deafened: boolean; ptt: boolean; muted: string[]; volumes: Record<string, number>; speaking: string[];
  invite: Invite|null; error: string; playbackBlocked: boolean; diagnostics: string; busy: boolean };
type Peer = { audio: HTMLAudioElement; publicationId: string; mid: string };
type VoicePrefs = { input?: string; output?: string; ptt?: boolean; muted?: string[]; volumes?: Record<string, number> };
const PREFS_KEY = "boundary-voice-prefs-v1";
function loadPrefs(): VoicePrefs {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as VoicePrefs;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}
function savePrefs(prefs: VoicePrefs) {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore storage restrictions */ }
}
function friendlyVoiceError(error: unknown): string {
  if (error && typeof error === "object" && "name" in error) {
    const name = String((error as { name?: unknown }).name || "");
    if (name === "NotAllowedError" || name === "PermissionDeniedError") return "Microphone permission denied. Allow microphone access in browser settings and try again.";
    if (name === "NotFoundError" || name === "DevicesNotFoundError") return "No microphone detected. Connect a microphone and try again.";
    if (name === "NotReadableError" || name === "TrackStartError") return "Microphone is busy or unavailable in another application.";
  }
  return error instanceof Error ? error.message : "Voice is unavailable.";
}
const initial = (): VoiceState => {
  const prefs = loadPrefs();
  return {status:"off",channel:"room",members:[],self:"",mode:null,mic:false,speaker:true,deafened:false,ptt:Boolean(prefs.ptt),muted:Array.isArray(prefs.muted)?prefs.muted.slice(-64):[],volumes:prefs.volumes&&typeof prefs.volumes==="object"?prefs.volumes:{},speaking:[],invite:null,error:"",playbackBlocked:false,diagnostics:"",busy:false};
};
const description = (pc: RTCPeerConnection) => ({ type: pc.localDescription!.type, sdp: pc.localDescription!.sdp });
async function gather(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>(resolve => {
    const finish = () => { clearTimeout(timer); pc.removeEventListener("icegatheringstatechange", check); resolve(); };
    const check = () => { if (pc.iceGatheringState === "complete") finish(); };
    const timer = setTimeout(finish, 4000);
    pc.addEventListener("icegatheringstatechange", check);
    check();
  });
}

async function waitConnected(pc: RTCPeerConnection) {
  if (pc.connectionState === "connected") return;
  await new Promise<void>((resolve,reject)=>{
    const finish=(error?:Error)=>{clearTimeout(timer);pc.removeEventListener("connectionstatechange",check);error?reject(error):resolve();};
    const check=()=>{if(pc.connectionState==="connected")finish();else if(["failed","closed"].includes(pc.connectionState))finish(new Error("Media connection failed."));};
    const timer=setTimeout(()=>finish(new Error("Audio connection timed out.")),12000);
    pc.addEventListener("connectionstatechange",check);check();
  });
}

export class VoiceClient {
  private state = initial();
  private socket: Socket|null = null;
  private config: RTCConfiguration = {};
  private peers = new Map<string, Peer>();
  private receiver: RTCPeerConnection|null = null;
  private mesh: MeshClient|null = null;
  private lastMeshState = "";
  private pendingPlan: {channel:string;grants:MeshGrant[]}|null=null;
  private receiverAttempt = 0;
  private micAttempt = 0;
  private retryReceiverAt = 0;
  private syncTimer: ReturnType<typeof setTimeout>|null = null;
  private pub: RTCPeerConnection|null = null;
  private capture: MediaStream|null = null;
  private generation = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pendingOperations = 0;
  private syncPending = false;
  private timer: ReturnType<typeof setInterval>|null = null;
  private output = loadPrefs().output || "";
  private input = loadPrefs().input || "";
  private holding = false;
  private statsRunning = false;
  private hostMuted = false;

  constructor(private room: string, private credential: string, private changed: (state: VoiceState)=>void) {}
  getInput() { return this.input; }
  getOutput() { return this.output; }
  getCaptureStream() { return this.capture; }
  private persistPrefs() {
    savePrefs({ input: this.input, output: this.output, ptt: this.state.ptt, muted: this.state.muted, volumes: this.state.volumes });
  }
  private update(patch: Partial<VoiceState>) { this.state = {...this.state,...patch}; this.changed(this.state); }
  private run<T>(fn: ()=>Promise<T>): Promise<T> {
    if(this.pendingOperations>=16)return Promise.reject(new Error("Voice is busy. Try again."));
    this.pendingOperations++;
    const generation = this.generation;
    const work = this.queue.catch(()=>undefined).then(()=> {
      if (generation !== this.generation) throw new Error("Voice connection changed.");
      return fn();
    });
    const tracked=work.finally(()=>{this.pendingOperations--;});
    this.queue=tracked;
    return tracked;
  }
  private async rpc(action: string, fields: Record<string,unknown> = {}) {
    const socket = this.socket;
    if (!socket?.connected) throw new Error("Voice is disconnected.");
    const result = await socket.timeout(22000).emitWithAck("voice:rpc", {action,...fields});
    if (!result?.ok) throw new Error(result?.error || "Voice request failed.");
    return result;
  }
  private error(error: unknown) { this.update({error: friendlyVoiceError(error)}); }
  join() {
    if (this.socket) return;
    if (typeof RTCPeerConnection === "undefined" || !window.isSecureContext) { this.error(new Error("Voice requires a secure browser connection.")); return; }
    this.hostMuted=false;
    this.update({status:"connecting",error:""});
    const socket = io(resolveSocketUrl() + "/voice", {
      autoConnect:false, forceNew:true, transports:["websocket","polling"],tryAllTransports:true,
      reconnectionAttempts:5,reconnectionDelay:1500,reconnectionDelayMax:15000,randomizationFactor:.5,
      auth: {roomId:this.room,participantId:this.credential,roomAccessToken:sessionStorage.getItem("boundary-access-"+this.room)||""},
    });
    this.socket=socket;
    socket.on("connect",()=> {
      void this.run(async()=> {
        const generation=this.generation;
        const res=await this.rpc("init");
        if(generation!==this.generation) return;
        this.config={iceServers:res.iceServers};
        if(res.mode==="p2p")this.mesh=new MeshClient(this.config,{
          signal:(grant,description)=>this.run(()=>this.rpc("mesh-signal",{target:grant.peer,id:grant.id,description})),
          retry:grant=>this.run(()=>this.rpc("mesh-retry",{target:grant.peer,id:grant.id})),
          track:()=>this.capture?.getAudioTracks()[0]??null,
          audible:peer=>this.desiredTracks().has(peer),volume:peer=>this.getVolume(peer),output:()=>this.output,
          blocked:()=>this.update({playbackBlocked:true}),changed:()=>{if(!document.hidden)void this.sampleStats();},
        });
        this.update({status:"connected",mode:res.mode==="p2p"?"p2p":"sfu",self:res.self,channel:res.channel,members:res.members,error:""});
        const pending=this.pendingPlan;
        if(this.mesh&&pending&&pending.channel===res.channel)this.mesh.reconcile(pending.grants);
        this.pendingPlan=null;
        this.scheduleSync();
      }).catch(e=>{if(this.socket===socket){this.error(e);this.leave(false);}});
    });
    socket.on("connect_error",(e)=>{if(this.socket===socket){this.error(e);if(!socket.active)this.leave(false);}});
    socket.on("disconnect",(reason)=>{
      if(this.socket!==socket)return;
      this.resetMedia(); this.update({status:reason==="io server disconnect"?"off":"reconnecting",members:[],self:"",invite:null});
      if(reason==="io server disconnect")this.leave(false);
    });
    socket.io.on("reconnect_failed",()=>{if(this.socket===socket)this.leave(false);});
    socket.on("voice:mesh-plan",(plan:{channel:string;grants:MeshGrant[]})=>{
      if(this.socket!==socket||!Array.isArray(plan.grants)||plan.grants.length>15)return;
      if(this.mesh&&this.state.channel===plan.channel){try{this.mesh.reconcile(plan.grants);}catch(e){this.error(e);this.leave(false);}}
      else if(this.state.status!=="connected")this.pendingPlan=plan;
    });
    socket.on("voice:mesh-signal",(message:MeshSignal)=>{if(this.socket===socket)this.mesh?.receive(message);});
    socket.on("voice:roster",(data:{channel:string;members:VoiceMember[]})=>{
      if(this.socket!==socket||!Array.isArray(data.members))return;
      this.update({channel:data.channel,members:data.members});
      for(const [id,peer] of this.peers){const member=data.members.find(m=>m.id===id);if(!member?.publishing||member.publicationId!==peer.publicationId)peer.audio.muted=true;}
      this.mesh?.refresh();this.scheduleSync();
    });
    socket.on("voice:channel",(channel:string)=>{
      if(this.socket!==socket)return;
      this.resetMedia(true);this.update({channel,members:[],invite:null});this.scheduleSync();
    });
    socket.on("voice:muted",()=>{this.hostMuted=true;this.stopMic();this.update({error:"Your microphone was muted by the host."});this.scheduleSync();});
    socket.on("voice:error",(message:string)=>{this.error(new Error(message));});
    socket.on("voice:notice",(message:string)=>{this.update({error:message});});
    socket.on("voice:invite",(invite:Invite)=>{this.update({invite});});
    socket.connect();
    this.timer=setInterval(()=>{if(this.retryReceiverAt && Date.now()>=this.retryReceiverAt){this.retryReceiverAt=0;this.scheduleSync();}if(!document.hidden)void this.sampleStats();},2000);
  }
  private stopMic() {
    this.micAttempt++;
    if(this.mesh)this.lastMeshState="";
    this.holding=false; this.capture?.getTracks().forEach(track=>track.stop()); this.capture=null;
    this.pub?.close();this.pub=null;this.update({mic:false});
  }
  private closePeer(id:string) {
    const peer=this.peers.get(id); if(!peer)return;
    this.peers.delete(id);peer.audio.pause();peer.audio.srcObject=null;peer.audio.remove();
  }
  private closeReceiver() {
    this.receiverAttempt++;
    for(const id of [...this.peers.keys()])this.closePeer(id);
    const pc=this.receiver;this.receiver=null;pc?.close();
  }
  private resetMedia(keepMesh=false) {
    this.generation++;this.stopMic();this.closeReceiver();this.mesh?.reset();if(!keepMesh)this.mesh=null;
    this.pendingPlan=null;this.lastMeshState="";
    if(this.syncTimer)clearTimeout(this.syncTimer);this.syncTimer=null;
    this.retryReceiverAt=0;this.update({speaking:[],playbackBlocked:false});
  }
  dispose() { this.changed=()=>undefined; this.leave(); }
  leave(clearError=true) {
    this.hostMuted=false;
    const socket=this.socket;this.socket=null;socket?.disconnect();
    if(this.timer)clearInterval(this.timer);this.timer=null;this.resetMedia();
    this.update({...initial(),error:clearError?"":this.state.error});
  }
  async toggleMic() {
    if(this.state.busy||this.state.deafened||this.state.status!=="connected")return;
    this.hostMuted=false;
    this.update({busy:true,error:""});
    let publishStarted=false;
    try{
      if(this.state.mic){this.stopMic();await this.run(()=>this.rpc("unpublish"));this.scheduleSync();return;}
      if(!navigator.mediaDevices?.getUserMedia)throw new Error("Microphone is not supported.");
      const generation=this.generation;
      const attempt=++this.micAttempt;
      const audioBase={channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true};
      let capture:MediaStream;
      try{
        capture=await navigator.mediaDevices.getUserMedia({audio:{...audioBase,...(this.input?{deviceId:{exact:this.input}}:{})},video:false});
      }catch(err){
        if(this.input&&err&&typeof err==="object"&&"name" in err&&(err as {name?:unknown}).name==="OverconstrainedError"){
          this.input="";this.persistPrefs();
          capture=await navigator.mediaDevices.getUserMedia({audio:audioBase,video:false});
        }else throw err;
      }
      if(generation!==this.generation||attempt!==this.micAttempt||this.state.deafened){capture.getTracks().forEach(t=>t.stop());return;}
      this.capture=capture;
      const track=capture.getAudioTracks()[0]; if(!track)throw new Error("Microphone unavailable.");
      track.enabled=false;
      if(this.mesh){
        // Authorize transmission before enabling any microphone samples.
        await this.run(async()=>{publishStarted=true;await this.sendMeshState(true);});
        if(generation!==this.generation||attempt!==this.micAttempt||this.hostMuted||this.state.deafened)throw new Error("Voice channel changed.");
        this.update({mic:true});track.enabled=!this.state.ptt||this.holding;
        track.onended=()=>{if(this.capture===capture){this.stopMic();void this.run(()=>this.rpc("unpublish")).catch(()=>this.leave(false));this.scheduleSync();}};
        return;
      }
      const pc=new RTCPeerConnection(this.config);this.pub=pc;
      const transceiver=pc.addTransceiver(track,{direction:"sendonly",sendEncodings:[{maxBitrate:32000}]});
      const codecs=RTCRtpSender.getCapabilities?.("audio")?.codecs;
      if(codecs && transceiver.setCodecPreferences){const opus=codecs.filter(c=>c.mimeType.toLowerCase()==="audio/opus");if(opus.length)transceiver.setCodecPreferences([...opus,...codecs.filter(c=>c.mimeType.toLowerCase()!=="audio/opus")]);}
      await pc.setLocalDescription(await pc.createOffer());await gather(pc);
      if(generation!==this.generation||attempt!==this.micAttempt||this.pub!==pc)throw new Error("Voice channel changed.");
      await this.run(async()=>{
        publishStarted=true;
        const result=await this.rpc("publish",{description:description(pc),mid:transceiver.mid});
        if(generation!==this.generation||attempt!==this.micAttempt||this.pub!==pc)throw new Error("Voice channel changed.");
        await pc.setRemoteDescription(result.description);
        await waitConnected(pc);
        if(generation!==this.generation||attempt!==this.micAttempt||this.pub!==pc)throw new Error("Voice channel changed.");
        await this.rpc("publish-ready",{publicationId:result.publicationId});
      });
      if(generation!==this.generation||attempt!==this.micAttempt||this.pub!==pc)throw new Error("Voice channel changed.");
      if(this.state.deafened)throw new Error("Voice is deafened.");
      track.enabled=!this.state.ptt||this.holding;this.update({mic:true});
      track.onended=()=>{if(this.capture===capture){this.stopMic();void this.run(()=>this.rpc("unpublish")).catch(()=>undefined);}};
      pc.onconnectionstatechange=()=>{if(pc.connectionState==="failed"&&this.pub===pc){this.stopMic();void this.run(()=>this.rpc("unpublish")).catch(()=>undefined);this.error(new Error("Microphone connection lost. Enable it again."));}};
    }catch(e){
      this.stopMic();
      if(publishStarted&&!this.hostMuted&&!this.state.deafened)void this.run(()=>this.rpc("unpublish")).catch(()=>{if(this.mesh)this.leave(false);});
      if(!this.hostMuted&&!this.state.deafened)this.error(e);
    }
    finally{this.update({busy:false});this.scheduleSync();}
  }
  setPtt(value:boolean){this.holding=false;this.update({ptt:value});this.persistPrefs();this.capture?.getAudioTracks().forEach(t=>{t.enabled=this.state.mic&&!this.state.deafened&&!value;});}
  hold(value:boolean){this.holding=value;if(this.state.ptt)this.capture?.getAudioTracks().forEach(t=>{t.enabled=this.state.mic&&!this.state.deafened&&value;});}
  async setDeafen(value:boolean){
    this.update({deafened:value});
    if(value){this.stopMic();this.setSpeaker(false);await this.run(()=>this.rpc("unpublish")).catch(e=>this.error(e));}
    else this.setSpeaker(true); // Never reactivate microphone automatically.
  }
  setSpeaker(value:boolean){if(value&&this.state.deafened)return;this.update({speaker:value});for(const [id,p] of this.peers)p.audio.muted=this.desiredTracks().get(id)!==p.publicationId;this.mesh?.refresh();this.scheduleSync();}
  private muteKey(id:string){return this.state.members.find(m=>m.id===id)?.seat||id;}
  isMuted(id:string){return this.state.muted.includes(this.muteKey(id));}
  toggleMute(id:string){
    const key=this.muteKey(id);
    const muted=this.state.muted.includes(key)?this.state.muted.filter(x=>x!==key):[...this.state.muted,key].slice(-64);
    this.update({muted});this.persistPrefs();const p=this.peers.get(id);if(p)p.audio.muted=this.desiredTracks().get(id)!==p.publicationId;this.mesh?.refresh();this.scheduleSync();
  }
  getVolume(id:string){const key=this.muteKey(id);return this.state.volumes[key]??this.state.volumes[id]??1;}
  volume(id:string,value:number){const volume=Math.min(1,Math.max(0,value));const key=this.muteKey(id);this.update({volumes:{...this.state.volumes,[key]:volume}});this.persistPrefs();const p=this.peers.get(id);if(p)p.audio.volume=volume;this.mesh?.refresh();}
  setInput(id:string){this.input=id;this.persistPrefs();}
  async setOutput(id:string){this.output=id;this.persistPrefs();try{for(const audio of this.allAudio())await (audio as HTMLAudioElement & {setSinkId?: (id:string)=>Promise<void>}).setSinkId?.(id);}catch(e){this.error(e);}}
  async unlockAudio(){let failed=false;for(const audio of this.allAudio())try{await audio.play();}catch{failed=true;}this.update({playbackBlocked:failed});}
  command(action:string,fields:Record<string,unknown>={}){return this.run(()=>this.rpc(action,fields)).catch(e=>this.error(e));}
  dismissInvite(decline=false){const invite=this.state.invite;this.update({invite:null});if(decline&&invite)void this.command("decline",{id:invite.id});}
  private allAudio(){return [...this.peers.values()].map(p=>p.audio).concat(this.mesh?.audios()??[]);}
  private meshState(mic=this.state.mic){
    return {channel:this.state.channel,mic:mic&&!this.hostMuted&&!this.state.deafened,listen:this.state.speaker?this.state.members.filter(m=>m.id!==this.state.self&&m.seat&&!this.isMuted(m.id)).map(m=>m.id).sort():[]};
  }
  private async sendMeshState(mic=this.state.mic){
    const body=this.meshState(mic),key=JSON.stringify(body),generation=this.generation;
    if(key===this.lastMeshState)return;
    await this.rpc("mesh-state",body);
    if(generation===this.generation)this.lastMeshState=key;
  }
  private desiredTracks(){
    return new Map(this.state.speaker?this.state.members.filter(m=>m.id!==this.state.self&&m.publishing&&m.publicationId&&!this.isMuted(m.id)).map(m=>[m.id,m.publicationId] as const):[]);
  }
  private needsSync(){
    if(this.mesh)return JSON.stringify(this.meshState())!==this.lastMeshState;
    const desired=this.desiredTracks();
    return desired.size!==this.peers.size || [...desired].some(([id,pub])=>this.peers.get(id)?.publicationId!==pub);
  }
  private scheduleSync(){
    if(this.syncTimer||this.syncPending||this.state.status!=="connected"||!this.needsSync()||(this.mesh&&this.state.busy))return;
    const delay=Math.max(100,this.retryReceiverAt-Date.now());
    this.syncTimer=setTimeout(()=>{this.syncTimer=null;this.syncReceiver();},delay);
  }
  private async recoverReceiver(generation:number, attempt:number, error:unknown){
    if(generation!==this.generation||attempt!==this.receiverAttempt)return;
    this.closeReceiver();this.retryReceiverAt=Date.now()+5000;this.error(error);
    try{await this.rpc("receive-reset");}
    catch{if(generation===this.generation)this.leave(false);}
  }
  private syncReceiver(){
    if(this.syncPending||this.state.status!=="connected"||!this.needsSync())return;
    this.syncPending=true;
    const generation=this.generation;
    if(this.mesh){
      void this.run(()=>this.sendMeshState()).catch(e=>{if(generation===this.generation){this.error(e);this.leave(false);}}).finally(()=>{this.syncPending=false;this.scheduleSync();});return;
    }
    void this.run(async()=>{
      const desired=this.desiredTracks();
      if(!this.needsSync())return;
      this.retryReceiverAt=0;
      // Stop playback immediately; the server closes removed mids in a batch.
      for(const [id,peer] of this.peers)if(desired.get(id)!==peer.publicationId)peer.audio.muted=true;
      if(!desired.size){
        this.closeReceiver();
        try{await this.rpc("receive-reset");}catch(e){this.error(e);this.leave(false);}
        return;
      }
      if(!this.receiver){
        const pc=new RTCPeerConnection(this.config);this.receiver=pc;
        const attempt=++this.receiverAttempt;
        pc.ontrack=event=>{
          if(this.receiver!==pc||attempt!==this.receiverAttempt)return;
          const peer=[...this.peers.values()].find(p=>p.mid===event.transceiver.mid);
          if(!peer)return; // Unknown tracks never play.
          peer.audio.srcObject=new MediaStream([event.track]);
          void peer.audio.play().catch(()=>this.update({playbackBlocked:true}));
        };
        pc.onconnectionstatechange=()=>{
          if(pc.connectionState==="failed"&&this.receiver===pc){
            for(const p of this.peers.values())p.audio.muted=true;
            void this.run(()=>this.recoverReceiver(generation,attempt,new Error("Audio connection lost."))).catch(()=>undefined).finally(()=>this.scheduleSync());
          }
        };
      }
      const pc=this.receiver,attempt=this.receiverAttempt;
      try{
        const result=await this.rpc("receive-update",{desired:[...desired].map(([target,publicationId])=>({target,publicationId}))});
        if(generation!==this.generation||attempt!==this.receiverAttempt)return;
        if(result.resetRequired){
          this.closeReceiver();try{await this.rpc("receive-reset");}catch(e){this.error(e);this.leave(false);}return;
        }
        const tracks=result.tracks as Array<{target:string;mid:string;publicationId:string}>;
        if(!Array.isArray(tracks)||tracks.length!==desired.size||new Set(tracks.map(t=>t.mid)).size!==tracks.length||new Set(tracks.map(t=>t.target)).size!==tracks.length||tracks.some(t=>desired.get(t.target)!==t.publicationId))throw new Error("Invalid audio allocation.");
        for(const [id,peer] of this.peers)if(!tracks.some(t=>t.target===id&&t.mid===peer.mid&&t.publicationId===peer.publicationId))this.closePeer(id);
        for(const t of tracks){
          if(this.peers.has(t.target))continue;
          const audio=document.createElement("audio");audio.autoplay=true;audio.muted=true;audio.volume=this.getVolume(t.target);audio.style.display="none";document.body.appendChild(audio);
          this.peers.set(t.target,{audio,mid:t.mid,publicationId:t.publicationId});
          if(this.output)void (audio as HTMLAudioElement & {setSinkId?: (id:string)=>Promise<void>}).setSinkId?.(this.output)?.catch(e=>this.error(e));
        }
        if(result.description){
          if(!result.negotiationId)throw new Error("Missing negotiation identifier.");
          await pc.setRemoteDescription(result.description);
          await pc.setLocalDescription(await pc.createAnswer());await gather(pc);
          if(generation!==this.generation||attempt!==this.receiverAttempt)return;
          await this.rpc("receive-answer",{negotiationId:result.negotiationId,description:description(pc)});
        }
        if(generation!==this.generation||attempt!==this.receiverAttempt)return;
        // Reuse inactive transceivers when the SFU does not need another offer.
        const wanted=this.desiredTracks(),transceivers=new Map(pc.getTransceivers().map(t=>[t.mid,t]));
        for(const [id,peer] of this.peers){
          const transceiver=transceivers.get(peer.mid);
          if(transceiver?.receiver.track&&!peer.audio.srcObject){peer.audio.srcObject=new MediaStream([transceiver.receiver.track]);void peer.audio.play().catch(()=>this.update({playbackBlocked:true}));}
          peer.audio.muted=wanted.get(id)!==peer.publicationId;
        }
        void waitConnected(pc).catch(e=>{
          if(generation!==this.generation||attempt!==this.receiverAttempt)return;
          void this.run(()=>this.recoverReceiver(generation,attempt,e)).catch(()=>undefined).finally(()=>this.scheduleSync());
        });
      }catch(e){await this.recoverReceiver(generation,attempt,e);}
    }).catch(()=>undefined).finally(()=>{this.syncPending=false;this.scheduleSync();});
  }
  private async sampleStats(){
    if(this.statsRunning||this.state.status!=="connected")return;
    if(this.mesh){
      const mesh=this.mesh,generation=this.generation;this.statsRunning=true;
      try{const stats=await mesh.stats();if(this.mesh!==mesh||generation!==this.generation)return;
        const speaking=stats.speaking.map(id=>id==="self"?this.state.self:id).sort();
        const diagnostics=stats.failed?("Direct voice: "+stats.failed+" peer(s) unreachable. Try another network or rejoin."):"Direct voice · "+stats.connected+"/"+stats.total+" links"+(stats.rtt?" · "+Math.round(stats.rtt)+" ms":"");
        if(diagnostics!==this.state.diagnostics||speaking.join(",")!==this.state.speaking.join(","))this.update({speaking,diagnostics});
      }catch{/* browser stats vary */}finally{this.statsRunning=false;}return;
    }
    const hasRx=Boolean(this.receiver&&this.peers.size>0),hasTx=Boolean(this.pub&&this.state.mic);
    if(!hasRx&&!hasTx){if(this.state.speaking.length||this.state.diagnostics!=="Media connection")this.update({speaking:[],diagnostics:"Media connection"});return;}
    this.statsRunning=true;const speaking:string[]=[];let rtt=0;
    try{
      if(hasRx&&this.receiver){
        const stats=await this.receiver.getStats();
        const byMid=new Map([...this.peers].map(([id,peer])=>[peer.mid,id]));
        stats.forEach(report=>{
          if(report.type==="inbound-rtp"&&report.kind==="audio"&&Number(report.audioLevel)>.025){const id=byMid.get(String(report.mid));if(id)speaking.push(id);}
          if(report.type==="candidate-pair"&&report.state==="succeeded"&&Number.isFinite(report.currentRoundTripTime))rtt=Math.max(rtt,report.currentRoundTripTime*1000);
        });
      }
      if(hasTx&&this.pub){
        const stats=await this.pub.getStats();stats.forEach(report=>{if(report.type==="media-source"&&report.kind==="audio"&&Number(report.audioLevel)>.025)speaking.push(this.state.self);});
      }
      if(this.state.status==="connected"){const diagnostics=rtt?"Media RTT "+Math.round(rtt)+" ms":"Media connection";speaking.sort();if(diagnostics!==this.state.diagnostics||speaking.join(",")!==this.state.speaking.join(","))this.update({speaking,diagnostics});}
    }catch{/* Browser stats availability varies. */}finally{this.statsRunning=false;}
  }
}
