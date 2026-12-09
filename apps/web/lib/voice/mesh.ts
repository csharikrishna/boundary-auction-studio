"use client";

export type MeshGrant = {id:string;peer:string;initiator:boolean;send:boolean;receive:boolean};
export type MeshSignal = {id:string;peer:string;description:RTCSessionDescriptionInit};
type Link = {grant:MeshGrant;pc:RTCPeerConnection;audio:HTMLAudioElement|null;timer?:ReturnType<typeof setTimeout>;work:Promise<void>;failed:boolean};
type Callbacks = {
  signal:(grant:MeshGrant,description:RTCSessionDescriptionInit)=>Promise<unknown>;
  retry:(grant:MeshGrant)=>Promise<unknown>;
  track:()=>MediaStreamTrack|null;
  audible:(peer:string)=>boolean;
  volume:(peer:string)=>number;
  output:()=>string;
  blocked:()=>void;
  changed:()=>void;
};
function gather(pc:RTCPeerConnection){
  if(pc.iceGatheringState==="complete")return Promise.resolve();
  return new Promise<void>(resolve=>{
    const finish=()=>{clearTimeout(timer);pc.removeEventListener("icegatheringstatechange",check);resolve();};
    const check=()=>{if(pc.iceGatheringState==="complete"||pc.signalingState==="closed")finish();};
    const timer=setTimeout(finish,7000);
    pc.addEventListener("icegatheringstatechange",check);check();
  });
}
const direction=(g:MeshGrant):RTCRtpTransceiverDirection=>g.send?(g.receive?"sendrecv":"sendonly"):"recvonly";
export class MeshClient {
  private links=new Map<string,Link>();
  constructor(private config:RTCConfiguration,private cb:Callbacks){}
  private current(link:Link){return this.links.get(link.grant.peer)===link&&!link.failed;}
  private async local(link:Link){
    await gather(link.pc);
    if(!this.current(link)||!link.pc.localDescription)return;
    await this.cb.signal(link.grant,{type:link.pc.localDescription.type,sdp:link.pc.localDescription.sdp});
  }
  private configure(t:RTCRtpTransceiver){
    const codecs=RTCRtpSender.getCapabilities?.("audio")?.codecs;
    if(codecs&&t.setCodecPreferences){const opus=codecs.filter(c=>c.mimeType.toLowerCase()==="audio/opus");if(opus.length)t.setCodecPreferences([...opus,...codecs.filter(c=>c.mimeType.toLowerCase()!=="audio/opus")]);}
  }
  private fail(link:Link){
    if(!this.current(link))return;
    link.failed=true;link.pc.close();if(link.audio){link.audio.pause();link.audio.srcObject=null;link.audio.remove();link.audio=null;}
    if(link.timer)clearTimeout(link.timer);
    // A bounded, server-authorized new pair ID is required for any retry.
    link.timer=setTimeout(()=>{if(this.links.get(link.grant.peer)===link)void this.cb.retry(link.grant).catch(()=>undefined);},15000);
    this.cb.changed();
  }
  private close(link:Link){
    if(link.timer)clearTimeout(link.timer);
    link.failed=true;link.pc.close();
    if(link.audio){link.audio.pause();link.audio.srcObject=null;link.audio.remove();}
    this.links.delete(link.grant.peer);
  }
  reset(){for(const link of [...this.links.values()])this.close(link);}
  reconcile(grants:MeshGrant[]){
    const wanted=new Map(grants.map(g=>[g.peer,g]));
    for(const link of this.links.values())if(wanted.get(link.grant.peer)?.id!==link.grant.id)this.close(link);
    for(const grant of grants){
      if(this.links.has(grant.peer))continue;
      const pc=new RTCPeerConnection(this.config);
      const link:Link={grant,pc,audio:null,work:Promise.resolve(),failed:false};
      this.links.set(grant.peer,link);
      pc.ontrack=event=>{
        if(!this.current(link)||!grant.receive||event.track.kind!=="audio")return;
        const audio=link.audio??document.createElement("audio");link.audio=audio;
        audio.autoplay=true;audio.style.display="none";audio.muted=!this.cb.audible(grant.peer);audio.volume=this.cb.volume(grant.peer);
        audio.srcObject=new MediaStream([event.track]);if(!audio.isConnected)document.body.appendChild(audio);
        const output=this.cb.output();if(output)void (audio as HTMLAudioElement&{setSinkId?:(id:string)=>Promise<void>}).setSinkId?.(output)?.catch(()=>undefined);
        void audio.play().catch(()=>{if(this.current(link))this.cb.blocked();});
      };
      pc.onconnectionstatechange=()=>{
        if(!this.current(link))return;
        if(pc.connectionState==="connected"){if(link.timer)clearTimeout(link.timer);link.timer=undefined;this.cb.changed();}
        if(pc.connectionState==="failed")this.fail(link);
        if(pc.connectionState==="disconnected"&&!link.timer)link.timer=setTimeout(()=>{link.timer=undefined;if(pc.connectionState!=="connected")this.fail(link);},10000);
      };
      link.timer=setTimeout(()=>this.fail(link),30000);
      if(grant.initiator)link.work=link.work.then(async()=>{
        const track=grant.send?this.cb.track():null;
        if(grant.send&&!track)throw Error("Microphone no longer available.");
        const t=pc.addTransceiver(track??"audio",{direction:direction(grant),sendEncodings:grant.send?[{maxBitrate:32000}]:undefined});
        this.configure(t);
        await pc.setLocalDescription(await pc.createOffer());
        await this.local(link);
      }).catch(()=>this.fail(link));
    }
    this.refresh();
  }
  receive(message:MeshSignal){
    const link=this.links.get(message.peer);
    if(!link||link.grant.id!==message.id||!this.current(link))return;
    const {pc,grant}=link;
    link.work=link.work.then(async()=>{
      if(!this.current(link))return;
      if(grant.initiator){
        if(message.description.type!=="answer"||pc.signalingState!=="have-local-offer")return;
        await pc.setRemoteDescription(message.description);
      }else{
        if(message.description.type!=="offer"||pc.signalingState!=="stable")return;
        await pc.setRemoteDescription(message.description);
        const t=pc.getTransceivers()[0];
        if(!t||pc.getTransceivers().length!==1)throw Error("Invalid audio connection.");
        t.direction=direction(grant);this.configure(t);
        if(grant.send){
          const track=this.cb.track();if(!track)throw Error("Microphone no longer available.");
          await t.sender.replaceTrack(track);
          const params=t.sender.getParameters();if(params.encodings.length){params.encodings[0].maxBitrate=32000;await t.sender.setParameters(params).catch(()=>undefined);}
        }
        await pc.setLocalDescription(await pc.createAnswer());await this.local(link);
      }
    }).catch(()=>this.fail(link));
  }
  refresh(){for(const link of this.links.values())if(link.audio){link.audio.muted=!this.cb.audible(link.grant.peer);link.audio.volume=this.cb.volume(link.grant.peer);}}
  audios(){return [...this.links.values()].flatMap(l=>l.audio?[l.audio]:[]);}
  async stats(){
    let rtt=0,connected=0,failed=0;const speaking:string[]=[];
    for(const link of this.links.values()){
      if(link.failed){failed++;continue;}
      if(link.pc.connectionState!=="connected")continue;
      connected++;
      const reports=await link.pc.getStats().catch(()=>null);
      reports?.forEach(report=>{
        if(link.grant.receive&&this.cb.audible(link.grant.peer)&&report.type==="inbound-rtp"&&report.kind==="audio"&&Number(report.audioLevel)>.025)speaking.push(link.grant.peer);
        if(report.type==="candidate-pair"&&report.state==="succeeded"&&Number.isFinite(report.currentRoundTripTime))rtt=Math.max(rtt,report.currentRoundTripTime*1000);
        if(link.grant.send&&report.type==="media-source"&&report.kind==="audio"&&Number(report.audioLevel)>.025)speaking.push("self");
      });
    }
    return{speaking:[...new Set(speaking)],rtt,connected,failed,total:this.links.size};
  }
}
