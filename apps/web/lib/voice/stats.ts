"use client";
import type { MeshStatsSnapshot } from "./mesh";
import type { VoiceActivity, VoiceConnectionDetail } from "./types";

export type SfuPeer = { audio: HTMLAudioElement; publicationId: string; mid: string };

export function projectMeshStats(
  stats: MeshStatsSnapshot,
  selfId: string,
  micTransmitting: boolean,
  hasLiveTrack: boolean,
): {
  speaking: string[];
  diagnostics: string;
  activity: VoiceActivity;
  connectionDetail: VoiceConnectionDetail;
  receiving: boolean;
} {
  const speaking = stats.speaking.map(id => (id === "self" ? selfId : id)).sort();
  const diagnostics = stats.failed
    ? `Direct voice: ${stats.failed} peer(s) unreachable. Try another network or rejoin.`
    : `Direct voice · ${stats.connected}/${stats.total} links${stats.rtt ? ` · ${Math.round(stats.rtt)} ms` : ""}`;
  const activity: VoiceActivity = {
    localMic: Boolean(micTransmitting && hasLiveTrack),
    outboundRtp: stats.activeOutbound,
    inboundRtp: stats.activeInbound,
    playbackActive: stats.playbackActive,
    rttMs: stats.rtt ? Math.round(stats.rtt) : null,
  };
  const connectionDetail: VoiceConnectionDetail =
    stats.failed > 0 && stats.connected === 0 ? "network-issue" : "connected-p2p";
  return {
    speaking,
    diagnostics,
    activity,
    connectionDetail,
    receiving: stats.activeInbound || stats.playbackActive,
  };
}

export async function collectSfuStats(opts: {
  receiver: RTCPeerConnection | null;
  pub: RTCPeerConnection | null;
  peers: Map<string, SfuPeer>;
  selfId: string;
  mic: boolean;
  micTransmitting: boolean;
  lastSent: number;
  lastReceived: number;
}): Promise<{
  speaking: string[];
  diagnostics: string;
  activity: VoiceActivity;
  receiving: boolean;
  lastSent: number;
  lastReceived: number;
}> {
  const speaking: string[] = [];
  let rtt = 0;
  let activeInbound = false;
  let activeOutbound = false;
  let localMic = false;
  let lastSent = opts.lastSent;
  let lastReceived = opts.lastReceived;

  if (opts.receiver && opts.peers.size > 0) {
    const stats = await opts.receiver.getStats();
    const byMid = new Map([...opts.peers].map(([id, peer]) => [peer.mid, id]));
    stats.forEach(report => {
      if (report.type === "inbound-rtp" && report.kind === "audio") {
        const rec = Number(report.packetsReceived || 0);
        if (rec > lastReceived) activeInbound = true;
        lastReceived = rec;
        if (Number(report.audioLevel) > 0.025) {
          const id = byMid.get(String(report.mid));
          if (id) speaking.push(id);
        }
      }
      if (report.type === "candidate-pair" && report.state === "succeeded" && Number.isFinite(report.currentRoundTripTime)) {
        rtt = Math.max(rtt, report.currentRoundTripTime * 1000);
      }
    });
  }

  if (opts.pub && opts.mic) {
    const stats = await opts.pub.getStats();
    stats.forEach(report => {
      if (report.type === "outbound-rtp" && report.kind === "audio") {
        const sent = Number(report.packetsSent || 0);
        if (sent > lastSent) activeOutbound = true;
        lastSent = sent;
      }
      if (report.type === "media-source" && report.kind === "audio" && Number(report.audioLevel) > 0.025) {
        localMic = true;
        speaking.push(opts.selfId);
      }
    });
  }

  speaking.sort();
  const playbackActive = [...opts.peers.values()].some(p => !p.audio.muted && !p.audio.paused && p.audio.srcObject !== null);
  return {
    speaking,
    diagnostics: rtt ? `Media RTT ${Math.round(rtt)} ms` : "Media connection",
    activity: {
      localMic: localMic || opts.micTransmitting,
      outboundRtp: activeOutbound,
      inboundRtp: activeInbound,
      playbackActive,
      rttMs: rtt ? Math.round(rtt) : null,
    },
    receiving: activeInbound || playbackActive,
    lastSent,
    lastReceived,
  };
}
