"use client";

export type MeshGrant = {
  id: string;
  peer: string;
  initiator: boolean;
  send: boolean;
  receive: boolean;
  generation?: number;
};

export type MeshSignal = {
  id: string;
  peer: string;
  generation?: number;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
};

export type MeshRetryResult = {
  renewed?: boolean;
  retryAfterMs?: number;
};

export type MeshStatsSnapshot = {
  speaking: string[];
  activeOutbound: boolean;
  activeInbound: boolean;
  playbackActive: boolean;
  rtt: number;
  connected: number;
  failed: number;
  total: number;
};

type Link = {
  grant: MeshGrant;
  pc: RTCPeerConnection;
  sender: RTCRtpSender | null;
  audio: HTMLAudioElement | null;
  timer?: ReturnType<typeof setTimeout>;
  disconnectTimer?: ReturnType<typeof setTimeout>;
  work: Promise<void>;
  failed: boolean;
  remoteDescriptionSet: boolean;
  pendingCandidates: Array<RTCIceCandidateInit | null>;
  sentCandidates: Set<string>;
  receivedCandidates: Set<string>;
  retryAttempt: number;
  lastPacketsSent: number;
  lastPacketsReceived: number;
};

type Callbacks = {
  signal: (
    grant: MeshGrant,
    payload: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit | null },
  ) => Promise<unknown>;
  retry: (grant: MeshGrant) => Promise<MeshRetryResult | unknown>;
  connected: (grant: MeshGrant) => Promise<unknown>;
  track: () => MediaStreamTrack | null;
  audible: (peer: string) => boolean;
  volume: (peer: string) => number;
  output: () => string;
  blocked: () => void;
  unblocked: () => void;
  changed: () => void;
};

const direction = (g: MeshGrant): RTCRtpTransceiverDirection =>
  g.send ? (g.receive ? "sendrecv" : "sendonly") : "recvonly";

function candidateKey(c: RTCIceCandidateInit | null): string {
  if (!c || !c.candidate) return "__END__";
  return `${c.candidate}|${c.sdpMid ?? ""}|${c.sdpMLineIndex ?? ""}`;
}

async function applyIceCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit | null): Promise<void> {
  if (pc.signalingState === "closed") return;
  try {
    if (candidate === null || candidate.candidate === "") {
      await pc.addIceCandidate(null).catch(() => undefined);
    } else {
      await pc.addIceCandidate(candidate);
    }
  } catch {
    // Ignore stale or unsupported ICE candidate formats during trickle race.
  }
}

function sameGeneration(a?: number, b?: number): boolean {
  if (a === undefined || b === undefined) return true;
  return a === b;
}

function jitteredBackoff(attempt: number): number {
  const base = 1500 * Math.pow(2, Math.min(attempt, 4));
  return Math.min(25000, Math.round(base * (0.75 + Math.random() * 0.5)));
}

export class MeshClient {
  private links = new Map<string, Link>();

  constructor(private config: RTCConfiguration, private cb: Callbacks) {}

  private current(link: Link): boolean {
    return this.links.get(link.grant.peer) === link && !link.failed;
  }

  private configure(t: RTCRtpTransceiver): void {
    const codecs = RTCRtpSender.getCapabilities?.("audio")?.codecs;
    if (codecs && t.setCodecPreferences) {
      const opus = codecs.filter(c => c.mimeType.toLowerCase() === "audio/opus");
      if (opus.length) {
        t.setCodecPreferences([...opus, ...codecs.filter(c => c.mimeType.toLowerCase() !== "audio/opus")]);
      }
    }
  }

  private async configureSenderBitrate(sender: RTCRtpSender): Promise<void> {
    try {
      const params = sender.getParameters();
      if (params.encodings.length) {
        params.encodings[0].maxBitrate = 32000;
        await sender.setParameters(params).catch(() => undefined);
      }
    } catch {
      // Some browsers restrict setParameters before negotiation completes.
    }
  }

  private clearTimers(link: Link): void {
    if (link.timer) {
      clearTimeout(link.timer);
      link.timer = undefined;
    }
    if (link.disconnectTimer) {
      clearTimeout(link.disconnectTimer);
      link.disconnectTimer = undefined;
    }
  }

  private removeAudio(link: Link): void {
    if (!link.audio) return;
    link.audio.pause();
    link.audio.srcObject = null;
    link.audio.remove();
    link.audio = null;
  }

  private ensureAudio(link: Link, track: MediaStreamTrack): void {
    const peer = link.grant.peer;
    let audio = link.audio;
    if (!audio) {
      audio = document.createElement("audio");
      audio.autoplay = true;
      (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
      audio.setAttribute("playsinline", "");
      audio.setAttribute("webkit-playsinline", "");
      audio.style.display = "none";
      audio.dataset.voicePeer = peer;
      link.audio = audio;
    }
    audio.muted = !this.cb.audible(peer);
    audio.volume = this.cb.volume(peer);

    const existing = audio.srcObject instanceof MediaStream ? audio.srcObject.getAudioTracks()[0] : null;
    if (existing !== track) {
      audio.srcObject = new MediaStream([track]);
    }
    if (!audio.isConnected) {
      document.body.appendChild(audio);
    }
    const output = this.cb.output();
    if (output) {
      void (audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> })
        .setSinkId?.(output)
        ?.catch(() => undefined);
    }
    void audio.play().then(
      () => {
        if (this.current(link)) this.cb.unblocked();
      },
      () => {
        if (this.current(link)) this.cb.blocked();
      },
    );
  }

  private fail(link: Link): void {
    if (!this.current(link)) return;
    link.failed = true;
    this.clearTimers(link);
    link.pc.close();
    this.removeAudio(link);

    const delay = jitteredBackoff(link.retryAttempt);
    link.retryAttempt = Math.min(link.retryAttempt + 1, 6);
    link.timer = setTimeout(() => {
      link.timer = undefined;
      if (this.links.get(link.grant.peer) !== link) return;
      void this.cb.retry(link.grant).then(
        res => {
          const retryAfterMs = (res as MeshRetryResult | undefined)?.retryAfterMs;
          if (typeof retryAfterMs === "number" && retryAfterMs > 0 && this.links.get(link.grant.peer) === link) {
            link.timer = setTimeout(() => {
              link.timer = undefined;
              if (this.links.get(link.grant.peer) === link) {
                void this.cb.retry(link.grant).catch(() => undefined);
              }
            }, Math.min(retryAfterMs, 30000));
          }
        },
        () => undefined,
      );
    }, delay);
    this.cb.changed();
  }

  private close(link: Link): void {
    this.clearTimers(link);
    link.failed = true;
    link.pc.close();
    this.removeAudio(link);
    this.links.delete(link.grant.peer);
  }

  reset(): void {
    for (const link of [...this.links.values()]) {
      this.close(link);
    }
  }

  async syncTrack(track: MediaStreamTrack | null): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const link of this.links.values()) {
      if (!this.current(link) || !link.grant.send) continue;
      const sender = link.sender ?? link.pc.getTransceivers()[0]?.sender ?? null;
      if (!sender || sender.track === track) continue;
      tasks.push(
        sender.replaceTrack(track).then(
          () => {
            if (track) void this.configureSenderBitrate(sender);
          },
          () => undefined,
        ),
      );
    }
    await Promise.all(tasks);
  }

  reconcile(grants: MeshGrant[]): void {
    const wanted = new Map(grants.map(g => [g.peer, g]));
    for (const link of [...this.links.values()]) {
      const next = wanted.get(link.grant.peer);
      if (!next || next.id !== link.grant.id || !sameGeneration(next.generation, link.grant.generation)) {
        this.close(link);
      }
    }

    for (const grant of grants) {
      const existing = this.links.get(grant.peer);
      if (existing) {
        existing.grant = grant;
        const t = existing.pc.getTransceivers()[0];
        if (t && existing.pc.signalingState === "stable") {
          const nextDir = direction(grant);
          if (t.direction !== nextDir) t.direction = nextDir;
        }
        continue;
      }

      const pc = new RTCPeerConnection(this.config);
      const link: Link = {
        grant,
        pc,
        sender: null,
        audio: null,
        work: Promise.resolve(),
        failed: false,
        remoteDescriptionSet: false,
        pendingCandidates: [],
        sentCandidates: new Set(),
        receivedCandidates: new Set(),
        retryAttempt: 0,
        lastPacketsSent: 0,
        lastPacketsReceived: 0,
      };
      this.links.set(grant.peer, link);

      pc.onicecandidate = event => {
        if (!this.current(link)) return;
        const init = event.candidate ? event.candidate.toJSON() : null;
        const key = candidateKey(init);
        if (link.sentCandidates.has(key)) return;
        link.sentCandidates.add(key);
        void this.cb.signal(link.grant, { candidate: init }).catch(() => undefined);
      };

      pc.ontrack = event => {
        if (!this.current(link) || !link.grant.receive || event.track.kind !== "audio") return;
        this.ensureAudio(link, event.track);
      };

      pc.oniceconnectionstatechange = () => {
        if (!this.current(link)) return;
        if (pc.iceConnectionState === "failed") {
          this.fail(link);
        }
      };

      pc.onconnectionstatechange = () => {
        if (!this.current(link)) return;
        if (pc.connectionState === "connected") {
          this.clearTimers(link);
          link.retryAttempt = 0;
          void this.cb.connected(link.grant).catch(() => undefined);
          this.cb.changed();
        } else if (pc.connectionState === "failed") {
          this.fail(link);
        } else if (pc.connectionState === "disconnected" && !link.disconnectTimer) {
          try {
            pc.restartIce?.();
          } catch { /* ignore */ }
          link.disconnectTimer = setTimeout(() => {
            link.disconnectTimer = undefined;
            if (this.current(link) && pc.connectionState !== "connected") {
              this.fail(link);
            }
          }, 8000);
        }
      };

      link.timer = setTimeout(() => {
        if (this.current(link) && pc.connectionState !== "connected") {
          this.fail(link);
        }
      }, 30000);

      if (grant.initiator) {
        link.work = link.work
          .then(async () => {
            if (!this.current(link)) return;
            const track = grant.send ? this.cb.track() : null;
            const t = pc.addTransceiver(track ?? "audio", {
              direction: direction(grant),
              sendEncodings: grant.send ? [{ maxBitrate: 32000 }] : undefined,
            });
            link.sender = t.sender;
            this.configure(t);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            if (!this.current(link) || !pc.localDescription) return;
            await this.cb.signal(link.grant, {
              description: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
            });
          })
          .catch(() => this.fail(link));
      }
    }
    this.refresh();
  }

  receive(message: MeshSignal): void {
    const link = this.links.get(message.peer);
    if (!link || link.grant.id !== message.id || !sameGeneration(message.generation, link.grant.generation) || !this.current(link)) {
      return;
    }
    const { pc, grant } = link;

    if (message.candidate !== undefined) {
      const key = candidateKey(message.candidate);
      if (link.receivedCandidates.has(key)) return;
      link.receivedCandidates.add(key);
      if (!link.remoteDescriptionSet) {
        if (link.pendingCandidates.length < 64) {
          link.pendingCandidates.push(message.candidate);
        }
        return;
      }
      link.work = link.work
        .then(() => {
          if (this.current(link)) return applyIceCandidate(pc, message.candidate ?? null);
        })
        .catch(() => undefined);
      return;
    }

    if (!message.description) return;
    const desc = message.description;

    link.work = link.work
      .then(async () => {
        if (!this.current(link)) return;
        if (grant.initiator) {
          if (desc.type !== "answer" || pc.signalingState !== "have-local-offer") return;
          await pc.setRemoteDescription(desc);
          link.remoteDescriptionSet = true;
          while (link.pendingCandidates.length) {
            await applyIceCandidate(pc, link.pendingCandidates.shift() ?? null);
          }
        } else {
          if (desc.type !== "offer" || pc.signalingState !== "stable") return;
          await pc.setRemoteDescription(desc);
          link.remoteDescriptionSet = true;
          while (link.pendingCandidates.length) {
            await applyIceCandidate(pc, link.pendingCandidates.shift() ?? null);
          }
          const t = pc.getTransceivers()[0];
          if (!t || pc.getTransceivers().length !== 1) throw Error("Invalid audio connection.");
          t.direction = direction(grant);
          this.configure(t);
          link.sender = t.sender;
          if (grant.send) {
            const track = this.cb.track();
            await t.sender.replaceTrack(track);
            if (track) await this.configureSenderBitrate(t.sender);
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (!this.current(link) || !pc.localDescription) return;
          await this.cb.signal(link.grant, {
            description: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
          });
        }
      })
      .catch(() => this.fail(link));
  }

  refresh(): void {
    for (const link of this.links.values()) {
      if (link.audio) {
        link.audio.muted = !this.cb.audible(link.grant.peer);
        link.audio.volume = this.cb.volume(link.grant.peer);
      }
    }
  }

  audios(): HTMLAudioElement[] {
    return [...this.links.values()].flatMap(l => (l.audio ? [l.audio] : []));
  }

  async stats(): Promise<MeshStatsSnapshot> {
    let rtt = 0;
    let connected = 0;
    let failed = 0;
    let activeOutbound = false;
    let activeInbound = false;
    let playbackActive = false;
    const speaking: string[] = [];

    for (const link of this.links.values()) {
      if (link.failed) {
        failed++;
        continue;
      }
      if (link.pc.connectionState !== "connected") continue;
      connected++;

      const reports = await link.pc.getStats().catch(() => null);
      let linkInboundFlow = false;
      reports?.forEach(report => {
        if (report.type === "outbound-rtp" && report.kind === "audio") {
          const sent = Number(report.packetsSent || 0);
          if (sent > link.lastPacketsSent) activeOutbound = true;
          link.lastPacketsSent = sent;
        }
        if (report.type === "inbound-rtp" && report.kind === "audio") {
          const rec = Number(report.packetsReceived || 0);
          if (rec > link.lastPacketsReceived) {
            activeInbound = true;
            linkInboundFlow = true;
          }
          link.lastPacketsReceived = rec;
          if (link.grant.receive && this.cb.audible(link.grant.peer) && Number(report.audioLevel) > 0.025) {
            speaking.push(link.grant.peer);
          }
        }
        if (report.type === "candidate-pair" && report.state === "succeeded" && Number.isFinite(report.currentRoundTripTime)) {
          rtt = Math.max(rtt, report.currentRoundTripTime * 1000);
        }
        if (link.grant.send && report.type === "media-source" && report.kind === "audio" && Number(report.audioLevel) > 0.025) {
          speaking.push("self");
        }
      });

      if (
        link.audio &&
        !link.audio.muted &&
        !link.audio.paused &&
        link.audio.srcObject !== null &&
        (linkInboundFlow || link.audio.readyState >= 2)
      ) {
        playbackActive = true;
      }
    }

    return {
      speaking: [...new Set(speaking)],
      activeOutbound,
      activeInbound,
      playbackActive,
      rtt,
      connected,
      failed,
      total: this.links.size,
    };
  }
}
