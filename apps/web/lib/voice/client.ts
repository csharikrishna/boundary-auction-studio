"use client";
import { io, type Socket } from "socket.io-client";
import { resolveSocketUrl } from "../api";

export type VoiceMember = { id: string; seat: string; name: string; team: string; host: boolean; publishing: boolean; publicationId: string; blocked: boolean };
type Invite = { id: string; name: string; team: string };
export type VoiceState = { status: "off"|"connecting"|"connected"|"reconnecting"; channel: string; members: VoiceMember[]; self: string;
  mic: boolean; speaker: boolean; deafened: boolean; ptt: boolean; muted: string[]; volumes: Record<string, number>; speaking: string[];
  invite: Invite|null; error: string; playbackBlocked: boolean; diagnostics: string; busy: boolean };
type Peer = { pc: RTCPeerConnection; audio: HTMLAudioElement; publicationId: string };
const initial = (): VoiceState => ({status:"off",channel:"room",members:[],self:"",mic:false,speaker:true,deafened:false,ptt:false,muted:[],volumes:{},speaking:[],invite:null,error:"",playbackBlocked:false,diagnostics:"",busy:false});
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
  private pub: RTCPeerConnection|null = null;
  private capture: MediaStream|null = null;
  private generation = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pendingOperations = 0;
  private syncPending = false;
  private timer: ReturnType<typeof setInterval>|null = null;
  private output = "";
  private input = "";
  private holding = false;
  private statsRunning = false;
  private retryAt = new Map<string, number>();
  constructor(private room: string, private credential: string, private changed: (state: VoiceState)=>void) {}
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
  private error(error: unknown) { this.update({error: error instanceof Error ? error.message : "Voice is unavailable."}); }
  join() {
    if (this.socket) return;
    if (typeof RTCPeerConnection === "undefined" || !window.isSecureContext) { this.error(new Error("Voice requires a secure browser connection.")); return; }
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
        this.update({status:"connected",self:res.self,channel:res.channel,members:res.members,error:""});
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
    socket.on("voice:roster",(data:{channel:string;members:VoiceMember[]})=>{
      if(this.socket!==socket||!Array.isArray(data.members))return;
      this.update({channel:data.channel,members:data.members});this.scheduleSync();
    });
    socket.on("voice:channel",(channel:string)=>{
      if(this.socket!==socket)return;
      this.resetMedia();this.update({channel,members:[],invite:null});this.scheduleSync();
    });
    socket.on("voice:muted",()=>{this.stopMic();this.update({error:"Your microphone was muted by the host."});});
    socket.on("voice:error",(message:string)=>{this.error(new Error(message));});
    socket.on("voice:notice",(message:string)=>{this.update({error:message});});
    socket.on("voice:invite",(invite:Invite)=>{this.update({invite});});
    socket.connect();
    this.timer=setInterval(()=>{this.scheduleSync();void this.sampleStats();},2000);
  }
  private stopMic() {
    this.holding=false; this.capture?.getTracks().forEach(track=>track.stop()); this.capture=null;
    this.pub?.close();this.pub=null;this.update({mic:false});
  }
  private closePeer(id:string) {
    const peer=this.peers.get(id); if(!peer)return;
    this.peers.delete(id);peer.audio.pause();peer.audio.srcObject=null;peer.audio.remove();peer.pc.close();
  }
  private resetMedia() {
    this.generation++;this.stopMic();for(const id of [...this.peers.keys()])this.closePeer(id);
    this.retryAt.clear();this.update({speaking:[],playbackBlocked:false});
  }
  dispose() { this.changed=()=>undefined; this.leave(); }
  leave(clearError=true) {
    const socket=this.socket;this.socket=null;socket?.disconnect();
    if(this.timer)clearInterval(this.timer);this.timer=null;this.resetMedia();
    this.update({...initial(),error:clearError?"":this.state.error});
  }
  async toggleMic() {
    if(this.state.busy||this.state.deafened||this.state.status!=="connected")return;
    this.update({busy:true,error:""});
    try{
      if(this.state.mic){this.stopMic();await this.run(()=>this.rpc("unpublish"));return;}
      if(!navigator.mediaDevices?.getUserMedia)throw new Error("Microphone is not supported.");
      const generation=this.generation;
      const capture=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true,...(this.input?{deviceId:{exact:this.input}}:{})},video:false});
      if(generation!==this.generation||this.state.deafened){capture.getTracks().forEach(t=>t.stop());return;}
      this.capture=capture;
      const track=capture.getAudioTracks()[0]; if(!track)throw new Error("Microphone unavailable.");
      track.enabled=false;
      const pc=new RTCPeerConnection(this.config);this.pub=pc;
      const transceiver=pc.addTransceiver(track,{direction:"sendonly",sendEncodings:[{maxBitrate:32000}]});
      const codecs=RTCRtpSender.getCapabilities?.("audio")?.codecs;
      if(codecs && transceiver.setCodecPreferences){const opus=codecs.filter(c=>c.mimeType.toLowerCase()==="audio/opus");if(opus.length)transceiver.setCodecPreferences([...opus,...codecs.filter(c=>c.mimeType.toLowerCase()!=="audio/opus")]);}
      await pc.setLocalDescription(await pc.createOffer());await gather(pc);
      await this.run(async()=>{
        const result=await this.rpc("publish",{description:description(pc),mid:transceiver.mid});
        if(generation!==this.generation||this.pub!==pc)throw new Error("Voice channel changed.");
        await pc.setRemoteDescription(result.description);
        await waitConnected(pc);
        if(generation!==this.generation||this.pub!==pc)throw new Error("Voice channel changed.");
        await this.rpc("publish-ready",{publicationId:result.publicationId});
      });
      if(generation!==this.generation||this.pub!==pc)throw new Error("Voice channel changed.");
      if(this.state.deafened)throw new Error("Voice is deafened.");
      track.enabled=!this.state.ptt||this.holding;this.update({mic:true});
      track.onended=()=>{if(this.capture===capture){this.stopMic();void this.run(()=>this.rpc("unpublish")).catch(()=>undefined);}};
      pc.onconnectionstatechange=()=>{if(pc.connectionState==="failed"&&this.pub===pc){this.stopMic();void this.run(()=>this.rpc("unpublish")).catch(()=>undefined);this.error(new Error("Microphone connection lost. Enable it again."));}};
    }catch(e){this.stopMic();void this.run(()=>this.rpc("unpublish")).catch(()=>undefined);this.error(e);}
    finally{this.update({busy:false});}
  }
  setPtt(value:boolean){this.holding=false;this.update({ptt:value});this.capture?.getAudioTracks().forEach(t=>{t.enabled=this.state.mic&&!this.state.deafened&&!value;});}
  hold(value:boolean){this.holding=value;if(this.state.ptt)this.capture?.getAudioTracks().forEach(t=>{t.enabled=this.state.mic&&!this.state.deafened&&value;});}
  async setDeafen(value:boolean){
    this.update({deafened:value});
    if(value){this.stopMic();this.setSpeaker(false);await this.run(()=>this.rpc("unpublish")).catch(e=>this.error(e));}
    else this.setSpeaker(true); // Never reactivate microphone automatically.
  }
  setSpeaker(value:boolean){if(value&&this.state.deafened)return;this.update({speaker:value});for(const [id,p] of this.peers)p.audio.muted=!value||this.isMuted(id);this.scheduleSync();}
  private muteKey(id:string){return this.state.members.find(m=>m.id===id)?.seat||id;}
  isMuted(id:string){return this.state.muted.includes(this.muteKey(id));}
  toggleMute(id:string){
    const key=this.muteKey(id);
    const muted=this.state.muted.includes(key)?this.state.muted.filter(x=>x!==key):[...this.state.muted,key].slice(-64);
    this.update({muted});const p=this.peers.get(id);if(p)p.audio.muted=!this.state.speaker||muted.includes(key);this.scheduleSync();
  }
  volume(id:string,value:number){const volume=Math.min(1,Math.max(0,value));this.update({volumes:{...this.state.volumes,[id]:volume}});const p=this.peers.get(id);if(p)p.audio.volume=volume;}
  setInput(id:string){this.input=id;}
  async setOutput(id:string){this.output=id;try{for(const {audio} of this.peers.values())await (audio as HTMLAudioElement & {setSinkId?: (id:string)=>Promise<void>}).setSinkId?.(id);}catch(e){this.error(e);}}
  async unlockAudio(){let failed=false;for(const p of this.peers.values())try{await p.audio.play();}catch{failed=true;}this.update({playbackBlocked:failed});}
  command(action:string,fields:Record<string,unknown>={}){return this.run(()=>this.rpc(action,fields)).catch(e=>this.error(e));}
  dismissInvite(decline=false){const invite=this.state.invite;this.update({invite:null});if(decline&&invite)void this.command("decline",{id:invite.id});}
  private scheduleSync(){
    if(this.syncPending||this.state.status!=="connected")return;
    this.syncPending=true;
    void this.run(async()=>{
      const liveIds=new Set(this.state.members.map(m=>m.id));
      if(Object.keys(this.state.volumes).some(id=>!liveIds.has(id)))this.update({volumes:Object.fromEntries(Object.entries(this.state.volumes).filter(([id])=>liveIds.has(id)))});
      for(const id of this.retryAt.keys())if(!liveIds.has(id))this.retryAt.delete(id);
      const desired=new Map(this.state.speaker?this.state.members.filter(m=>m.id!==this.state.self&&m.publishing&&m.publicationId&&!this.isMuted(m.id)).map(m=>[m.id,m.publicationId] as const):[]);
      for(const id of [...this.peers.keys()])if(!desired.has(id)||desired.get(id)!==this.peers.get(id)?.publicationId){
        this.closePeer(id);await this.rpc("unsubscribe",{target:id});
        return; // Yield to user commands between media mutations.
      }
      for(const [id,publicationId] of desired){
        if(this.peers.has(id)||!this.state.speaker||this.isMuted(id)||(this.retryAt.get(id)||0)>Date.now())continue;
        const generation=this.generation;
        const pc=new RTCPeerConnection(this.config),audio=document.createElement("audio");
        audio.autoplay=true;audio.muted=!this.state.speaker||this.isMuted(id);audio.volume=this.state.volumes[id]??1;audio.style.display="none";document.body.appendChild(audio);
        const peer={pc,audio,publicationId};this.peers.set(id,peer);
        pc.ontrack=event=>{audio.srcObject=new MediaStream([event.track]);void audio.play().catch(()=>this.update({playbackBlocked:true}));};
        try{
          const result=await this.rpc("subscribe",{target:id,publicationId});
          if(result.publicationId!==publicationId||generation!==this.generation)throw new Error("Voice channel changed.");
          await pc.setRemoteDescription(result.description);await pc.setLocalDescription(await pc.createAnswer());await gather(pc);
          if(generation!==this.generation)throw new Error("Voice channel changed.");
          await this.rpc("answer",{target:id,description:description(pc)});
          this.retryAt.delete(id);
          // Connection checks are per peer. Do not block the shared signaling queue
          // while ICE/DTLS is establishing an independent receiving session.
          void waitConnected(pc).catch(e=>{
            if(generation!==this.generation||this.peers.get(id)!==peer)return;
            this.closePeer(id);this.retryAt.set(id,Date.now()+15000);this.error(e);
            void this.run(()=>this.rpc("unsubscribe",{target:id})).catch(()=>undefined);
          });
          if(this.output)await (audio as HTMLAudioElement & {setSinkId?: (id:string)=>Promise<void>}).setSinkId?.(this.output);
          pc.onconnectionstatechange=()=>{if(pc.connectionState==="failed"&&this.peers.get(id)===peer){this.closePeer(id);this.retryAt.set(id,Date.now()+15000);void this.run(()=>this.rpc("unsubscribe",{target:id})).catch(()=>undefined);}};
        }catch(e){if(this.peers.get(id)===peer)this.closePeer(id);if(generation===this.generation){this.retryAt.set(id,Date.now()+15000);await this.rpc("unsubscribe",{target:id}).catch(()=>undefined);this.error(e);}}
        return; // At most one subscription operation per queue turn.
      }
    }).catch(()=>undefined).finally(()=>{this.syncPending=false;
      if(this.state.status==="connected"){
        const desired=this.state.speaker?this.state.members.filter(m=>m.id!==this.state.self&&m.publishing&&!this.isMuted(m.id)):[];
        const needed=desired.some(m=>!this.peers.has(m.id)&&(this.retryAt.get(m.id)||0)<=Date.now());
        const obsolete=[...this.peers].some(([id,peer])=>!desired.some(m=>m.id===id&&m.publicationId===peer.publicationId));
        if(needed||obsolete)window.setTimeout(()=>this.scheduleSync(),150);
      }
    });
  }
  private async sampleStats(){
    if(this.statsRunning||this.state.status!=="connected")return;
    this.statsRunning=true;const speaking:string[]=[];let rtt=0;
    try{
      for(const [id,{pc}] of this.peers){
        const stats=await pc.getStats();stats.forEach(report=>{
          if(report.type==="inbound-rtp"&&report.kind==="audio"&&Number(report.audioLevel)>.025)speaking.push(id);
          if(report.type==="candidate-pair"&&report.state==="succeeded"&&Number.isFinite(report.currentRoundTripTime))rtt=Math.max(rtt,report.currentRoundTripTime*1000);
        });
      }
      if(this.pub&&this.state.mic){
        const stats=await this.pub.getStats();stats.forEach(report=>{if(report.type==="media-source"&&report.kind==="audio"&&Number(report.audioLevel)>.025)speaking.push(this.state.self);});
      }
      if(this.state.status==="connected")this.update({speaking,diagnostics:rtt?"Media RTT "+Math.round(rtt)+" ms":"Media connection"});
    }catch{/* Browser stats availability varies. */}finally{this.statsRunning=false;}
  }
}
