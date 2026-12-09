"use client";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Mic, MicOff, Volume2, VolumeX, PhoneOff, Headphones, X, AudioLines } from "lucide-react";
import type { VoiceClient, VoiceState } from "../../lib/voice/client";
import "./voice.css";

const EMPTY_TEAMS = new Set<string>();
const VoiceSpeakingContext = createContext<Set<string>>(EMPTY_TEAMS);
export function useVoiceSpeakingTeams(): Set<string> { return useContext(VoiceSpeakingContext); }

const VoiceContext = createContext<{client:VoiceClient;state:VoiceState|null;manager:boolean;host:boolean}|null>(null);
export function VoiceRoomProvider({roomId,participantId,manager,host,children}:{roomId:string;participantId:string;manager:boolean;host:boolean;children:ReactNode}){
  const [state,setState]=useState<VoiceState|null>(null);
  const [client,setClient]=useState<VoiceClient|null>(null);
  useEffect(()=>{
    if(process.env.NEXT_PUBLIC_ENABLE_BOUNDARY_VOICE!=="true")return;
    let active=true;
    let instance:VoiceClient|null=null;
    void import("../../lib/voice/client").then(({VoiceClient:Client})=>{
      if(!active)return;
      instance=new Client(roomId,participantId,setState);
      setClient(instance);setState(null);
    });
    return()=>{active=false;instance?.dispose();};
  },[roomId,participantId]);
  const speakingKey=useMemo(()=>{
    if(!state?.speaking.length)return "";
    return [...new Set(state.speaking.map(id=>state.members.find(m=>m.id===id)?.team||"").filter(Boolean))].sort().join(",");
  },[state?.speaking,state?.members]);
  const speakingTeams=useMemo(()=>speakingKey?new Set(speakingKey.split(",")):EMPTY_TEAMS,[speakingKey]);
  const value=useMemo(()=>client?{client,state,manager,host}:null,[client,state,manager,host]);
  return <VoiceSpeakingContext.Provider value={speakingTeams}><VoiceContext.Provider value={value}>{children}</VoiceContext.Provider></VoiceSpeakingContext.Provider>;
}

function rttQuality(diagnostics: string): string {
  const m = diagnostics.match(/(\d+)\s*ms/);
  if (!m) return "";
  const ms = Number(m[1]);
  if (ms <= 90) return " · Good";
  if (ms <= 180) return " · Fair";
  return " · Poor";
}

function MicWave({ stream }: { stream: MediaStream | null }) {
  const bars = useRef<Array<HTMLSpanElement | null>>([]);
  useEffect(() => {
    if (!stream || typeof AudioContext === "undefined") return;
    let raf = 0, closed = false;
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioContext();
      void ctx.resume().catch(() => undefined);
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.55;
      const silence = ctx.createGain();
      silence.gain.value = 0;
      source.connect(analyser);
      analyser.connect(silence);
      silence.connect(ctx.destination);
      const freq = new Uint8Array(analyser.frequencyBinCount);
      const bins = [2, 4, 7, 11];
      let last = 0;
      const tick = (now: number) => {
        if (closed) return;
        raf = requestAnimationFrame(tick);
        if (now - last < 55 || document.hidden) return;
        last = now;
        analyser.getByteFrequencyData(freq);
        bars.current.forEach((el, idx) => {
          if (!el) return;
          const raw = (freq[bins[idx]] || 0) / 255;
          const level = Math.min(1, raw * 1.8);
          const h = Math.max(3, Math.round(3 + level * 14));
          el.style.height = h + "px";
          el.style.opacity = level > 0.06 ? "1" : "0.45";
        });
      };
      raf = requestAnimationFrame(tick);
    } catch { /* ignore unsupported audio context */ }
    return () => {
      closed = true;
      cancelAnimationFrame(raf);
      void ctx?.close().catch(() => undefined);
    };
  }, [stream]);
  return (
    <span className="boundary-voice-wave" aria-hidden="true">
      {[0, 1, 2, 3].map(i => <span key={i} ref={el => { bars.current[i] = el; }} />)}
    </span>
  );
}

export function VoiceControls(){
  const voice=useContext(VoiceContext);
  const [open,setOpen]=useState(false);
  const [devices,setDevices]=useState<MediaDeviceInfo[]>([]);
  const [settings,setSettings]=useState(false);
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!open)return;
    const onKey=(e:KeyboardEvent)=>{if(e.key==="Escape")setOpen(false);};
    const onClick=(e:PointerEvent)=>{if(root.current&&!root.current.contains(e.target as Node))setOpen(false);};
    document.addEventListener("keydown",onKey);document.addEventListener("pointerdown",onClick);
    return()=>{document.removeEventListener("keydown",onKey);document.removeEventListener("pointerdown",onClick);};
  },[open]);
  useEffect(()=>{
    if(!settings||!navigator.mediaDevices?.enumerateDevices)return;
    const refresh=()=>{void navigator.mediaDevices.enumerateDevices().then(setDevices).catch(()=>undefined);};
    refresh();
    navigator.mediaDevices.addEventListener?.("devicechange",refresh);
    return()=>{navigator.mediaDevices.removeEventListener?.("devicechange",refresh);};
  },[settings]);
  useEffect(()=>{
    if(!voice?.state?.ptt)return;
    const release=()=>voice.client.hold(false);
    window.addEventListener("blur",release);document.addEventListener("visibilitychange",release);
    return()=>{release();window.removeEventListener("blur",release);document.removeEventListener("visibilitychange",release);};
  },[voice?.client,voice?.state?.ptt]);
  if(!voice)return null;
  const {client,state,manager,host}=voice;
  const connected=state?.status==="connected";
  const active=Boolean(state&&state.status!=="off");
  const self=state?.members.find(m=>m.id===state.self);
  const channel=state?.channel.startsWith("private:")?"Private call":state?.channel.startsWith("team:")?"Team channel":"Auction floor";
  const closeMenu=(e:React.MouseEvent<HTMLButtonElement>)=>{const d=e.currentTarget.closest("details");if(d)d.open=false;};
  return <div className="boundary-voice" ref={root}>
    <button type="button" className="boundary-voice-trigger" aria-label="Voice chat" aria-expanded={open} title="Voice chat (separate from game sound)" onClick={()=>setOpen(v=>!v)}>
      <Headphones size={15}/>{connected&&<span className="boundary-voice-dot"/>}<span className="boundary-voice-label">Voice</span>
    </button>
    {connected&&<div className="boundary-voice-quick">
      {manager&&<button type="button" className="boundary-voice-trigger" disabled={self?.blocked||state?.busy||state?.deafened} aria-label={state?.mic?"Turn microphone off":"Turn microphone on"} aria-pressed={Boolean(state?.mic)} title={state?.mic?"Mute microphone":"Enable microphone"} onClick={()=>void client.toggleMic()}>{state?.mic?<Mic size={15}/>:<MicOff size={15}/>}</button>}
      <button type="button" className="boundary-voice-trigger" aria-label={state?.speaker?"Turn voice speaker off":"Turn voice speaker on"} aria-pressed={Boolean(state?.speaker)} title="Voice speaker" onClick={()=>client.setSpeaker(!state?.speaker)}>{state?.speaker?<Volume2 size={15}/>:<VolumeX size={15}/>}</button>
    </div>}
    {open&&<section className="boundary-voice-panel" aria-label="Auction voice">
      <div className="boundary-voice-head"><div><strong>Auction voice</strong><small>{connected?channel:state?.status==="reconnecting"?"Reconnecting…":state?.status==="connecting"?"Connecting…":"Not connected"}</small></div><button type="button" aria-label="Close voice panel" onClick={()=>setOpen(false)}><X size={16}/></button></div>
      {!active?<><p>Join to hear the room. Your microphone stays off until you enable it.</p><small>Direct voice may reveal your network IP to other callers and may not connect on restricted networks.</small><button type="button" className="boundary-voice-primary" onClick={()=>client.join()}>Join voice</button></>:<>
      <div className="boundary-voice-actions">
        <button type="button" disabled={!connected||!manager||self?.blocked||state?.busy||state?.deafened} aria-pressed={Boolean(state?.mic)} title="Microphone" onClick={()=>void client.toggleMic()}>{state?.mic?<Mic size={18}/>:<MicOff size={18}/>}<small>Mic</small></button>
        <button type="button" aria-pressed={Boolean(state?.speaker)} onClick={()=>client.setSpeaker(!state?.speaker)}>{state?.speaker?<Volume2 size={18}/>:<VolumeX size={18}/>}<small>Speaker</small></button>
        <button type="button" onClick={()=>{client.leave();}}><PhoneOff size={18}/><small>Leave</small></button>
      </div>
      {connected&&<><div className="boundary-voice-channel"><span>{state?.members.length||0} joined · {state?.mode==="p2p"?"Direct":"SFU"}</span>{manager&&<><button type="button" onClick={()=>void client.command("channel",{channel:"room"})}>Floor</button><button type="button" onClick={()=>void client.command("channel",{channel:"team"})}>Team</button></>}</div>
      {state?.invite&&<div className="boundary-voice-invite"><strong>{state.invite.name} invited you to a private call</strong><button type="button" onClick={()=>{void client.command("accept",{id:state.invite!.id});client.dismissInvite();}}>Accept</button><button type="button" onClick={()=>client.dismissInvite(true)}>Decline</button></div>}
      <div className="boundary-voice-roster">{state?.members.map(m=>{
        const you=m.id===state.self,muted=client.isMuted(m.id);
        return <div className="boundary-voice-person" key={m.id}><div className="boundary-voice-avatar">{m.team||"S"}</div><div className="boundary-voice-name"><strong>{m.name}{you?" (you)":""}</strong><small>{m.blocked?"Host muted":state.speaking.includes(m.id)?"Speaking":m.publishing?"Mic on":m.seat?"Mic off":"Listening"}</small></div>
        {you&&state.mic&&<MicWave stream={client.getCaptureStream()} />}
        {!you&&state.speaking.includes(m.id)&&<AudioLines size={14}/>}
        {!you&&<button type="button" aria-label={muted?"Unmute "+m.name:"Mute "+m.name} aria-pressed={muted} onClick={()=>client.toggleMute(m.id)}>{muted?<VolumeX size={15}/>:<Volume2 size={15}/>}</button>}
        {!you&&m.seat&&manager&&<details><summary aria-label={"Options for "+m.name}>⋯</summary><div className="boundary-voice-options"><button type="button" onClick={e=>{closeMenu(e);void client.command("invite",{target:m.id});}}>Private call</button><label>Volume <input aria-label={"Volume for "+m.name} type="range" min="0" max="1" step=".05" value={client.getVolume(m.id)} onChange={e=>client.volume(m.id,Number(e.target.value))}/></label>{host&&<><button type="button" onClick={e=>{closeMenu(e);void client.command("moderate",{target:m.id,mode:m.blocked?"allow":"mute"});}}>{m.blocked?"Allow mic":"Host mute"}</button><button type="button" onClick={e=>{closeMenu(e);void client.command("moderate",{target:m.id,mode:"kick"});}}>Remove from voice</button></>}</div></details>}
        </div>;
      })}</div>
      {!manager&&<small>Listen-only spectator mode</small>}
      <button type="button" aria-pressed={Boolean(state?.deafened)} onClick={()=>void client.setDeafen(!state?.deafened)}>{state?.deafened?"Undeafen":"Deafen (mic + speaker)"}</button>
      {manager&&<label className="boundary-voice-ptt"><input type="checkbox" checked={state?.ptt||false} onChange={e=>client.setPtt(e.target.checked)}/> Push to talk</label>}
      {state?.ptt&&manager&&<button type="button" disabled={!state.mic} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);client.hold(true);}} onPointerUp={()=>client.hold(false)} onPointerCancel={()=>client.hold(false)} onLostPointerCapture={()=>client.hold(false)} onKeyDown={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();client.hold(true);}}} onKeyUp={()=>client.hold(false)} onBlur={()=>client.hold(false)}>Hold to speak</button>}
      {state?.playbackBlocked&&<button type="button" onClick={()=>void client.unlockAudio()}>Enable audio playback</button>}
      <button type="button" onClick={()=>setSettings(v=>!v)}>Audio settings</button>
      {settings&&<div className="boundary-voice-settings"><label>Microphone<select value={client.getInput()} onChange={e=>client.setInput(e.target.value)} disabled={state?.mic}><option value="">System default</option>{devices.filter(d=>d.kind==="audioinput").map((d,i)=><option key={d.deviceId||i} value={d.deviceId}>{d.label||"Microphone "+(i+1)}</option>)}</select></label>{typeof HTMLMediaElement!=="undefined"&&"setSinkId" in HTMLMediaElement.prototype&&<label>Output<select value={client.getOutput()} onChange={e=>void client.setOutput(e.target.value)}><option value="">System default</option>{devices.filter(d=>d.kind==="audiooutput").map((d,i)=><option key={d.deviceId||i} value={d.deviceId}>{d.label||"Speaker "+(i+1)}</option>)}</select></label>}<small>{state?.diagnostics}{state?.diagnostics?rttQuality(state.diagnostics):""}</small></div>}
      </>}
      </>}
      {state?.mode==="p2p"&&state.diagnostics.includes("unreachable")&&<p role="status">{state.diagnostics}</p>}
      {state?.error&&<p role="alert" className="boundary-voice-error">{state.error}</p>}
    </section>}
    {!open&&state?.invite&&<button type="button" className="boundary-voice-notice" onClick={()=>setOpen(true)}>Private call invitation</button>}
  </div>;
}
