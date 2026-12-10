"use client";
import { io, type Socket } from "socket.io-client";
import { resolveSocketUrl } from "../api";
import { MeshClient, type MeshGrant, type MeshSignal } from "./mesh";
import { closeVoiceAudioContext, resumeVoiceAudioContext } from "./micWave";
import { collectSfuStats, projectMeshStats, type SfuPeer as Peer } from "./stats";
import {
  EMPTY_ACTIVITY,
  classifyVoiceError,
  createRemoteAudioElement,
  gatherIce,
  initialVoiceState,
  loadPrefs,
  rtcDescription,
  savePrefs,
  waitRtcConnected,
  type VoiceActivity,
  type VoiceConnectionDetail,
  type VoiceErrorKind,
  type VoiceInvite as Invite,
  type VoiceMember,
  type VoiceState,
} from "./types";

export type { VoiceActivity, VoiceConnectionDetail, VoiceErrorKind, VoiceMember, VoiceState };

export class VoiceClient {
  private state = initialVoiceState();
  private socket: Socket | null = null;
  private config: RTCConfiguration = {};
  private peers = new Map<string, Peer>();
  private receiver: RTCPeerConnection | null = null;
  private mesh: MeshClient | null = null;
  private lastMeshState = "";
  private pendingPlan: { channel: string; grants: MeshGrant[] } | null = null;
  private receiverAttempt = 0;
  private micAttempt = 0;
  private retryReceiverAt = 0;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private pub: RTCPeerConnection | null = null;
  private capture: MediaStream | null = null;
  private generation = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private pendingOperations = 0;
  private syncPending = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private output = loadPrefs().output || "";
  private input = loadPrefs().input || "";
  private holding = false;
  private statsRunning = false;
  private hostMuted = false;
  private lastSfuSent = 0;
  private lastSfuReceived = 0;
  private cleanupListeners: (() => void) | null = null;

  constructor(private room: string, private credential: string, private changed: (state: VoiceState) => void) {}

  getState() {
    return this.state;
  }
  getInput() {
    return this.input;
  }
  getOutput() {
    return this.output;
  }
  getCaptureStream() {
    return this.capture;
  }

  private persistPrefs() {
    savePrefs({
      input: this.input,
      output: this.output,
      ptt: this.state.ptt,
      muted: this.state.muted,
      volumes: this.state.volumes,
    });
  }

  private update(patch: Partial<VoiceState>) {
    this.state = { ...this.state, ...patch };
    this.changed(this.state);
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.pendingOperations >= 16) return Promise.reject(new Error("Voice is busy. Try again."));
    this.pendingOperations++;
    const generation = this.generation;
    const work = this.queue.catch(() => undefined).then(() => {
      if (generation !== this.generation) throw new Error("Voice connection changed.");
      return fn();
    });
    const tracked = work.finally(() => {
      this.pendingOperations--;
    });
    this.queue = tracked;
    return tracked;
  }

  private async rpc(action: string, fields: Record<string, unknown> = {}) {
    const socket = this.socket;
    if (!socket?.connected) throw new Error("Voice is disconnected.");
    const result = await socket.timeout(22000).emitWithAck("voice:rpc", { action, ...fields });
    if (!result?.ok) throw new Error(result?.error || "Voice request failed.");
    return result;
  }

  private error(error: unknown) {
    const { message, kind } = classifyVoiceError(error);
    this.update({ error: message, errorKind: kind });
  }

  private attachHardwareListeners() {
    if (this.cleanupListeners) return;
    const cleanups: Array<() => void> = [];

    const refreshDevices = async () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        this.update({ devices });
        if (this.output && !devices.some(d => d.kind === "audiooutput" && d.deviceId === this.output)) {
          await this.setOutput("");
        }
      } catch {
        /* ignore enumerateDevices failures */
      }
    };

    if (navigator.mediaDevices?.addEventListener) {
      const onDeviceChange = () => void refreshDevices();
      navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
      cleanups.push(() => navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange));
    }
    void refreshDevices();

    if (navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: "microphone" as PermissionName })
        .then(perm => {
          const syncPerm = () => {
            const micPermission = perm.state === "granted" || perm.state === "denied" || perm.state === "prompt" ? perm.state : "unknown";
            this.update({ micPermission });
            if (perm.state === "denied" && this.state.mic) {
              this.stopMic();
              void this.syncMicOffRpc();
              this.update({
                error: "Microphone permission denied. Allow microphone access in browser settings and try again.",
                errorKind: "permission-denied",
              });
            }
          };
          syncPerm();
          perm.addEventListener("change", syncPerm);
          cleanups.push(() => perm.removeEventListener("change", syncPerm));
        })
        .catch(() => undefined);
    }

    this.cleanupListeners = () => {
      for (const fn of cleanups) fn();
      this.cleanupListeners = null;
    };
  }

  private async syncMicOffRpc() {
    if (this.mesh) {
      await this.run(() => this.sendMeshState(false)).catch(() => undefined);
    } else if (this.socket?.connected) {
      await this.run(() => this.rpc("unpublish")).catch(() => undefined);
    }
  }

  join() {
    if (this.socket) return;
    if (typeof RTCPeerConnection === "undefined" || !window.isSecureContext) {
      this.error(new Error("Voice requires a secure browser connection."));
      return;
    }
    void resumeVoiceAudioContext();
    this.hostMuted = false;
    this.update({ status: "connecting", connectionDetail: "connecting", error: "", errorKind: "", hostMuted: false });
    this.attachHardwareListeners();

    const socket = io(resolveSocketUrl() + "/voice", {
      autoConnect: false,
      forceNew: true,
      transports: ["websocket", "polling"],
      tryAllTransports: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 15000,
      randomizationFactor: 0.5,
      auth: {
        roomId: this.room,
        participantId: this.credential,
        roomAccessToken: sessionStorage.getItem("boundary-access-" + this.room) || "",
      },
    });
    this.socket = socket;

    socket.on("connect", () => {
      void this.run(async () => {
        const generation = this.generation;
        const res = await this.rpc("init");
        if (generation !== this.generation) return;
        this.config = { iceServers: res.iceServers };
        const mode = res.mode === "p2p" ? "p2p" : "sfu";
        if (mode === "p2p") {
          this.mesh = new MeshClient(this.config, {
            signal: (grant, payload) =>
              this.run(() =>
                this.rpc("mesh-signal", {
                  target: grant.peer,
                  id: grant.id,
                  ...(grant.generation !== undefined ? { generation: grant.generation } : {}),
                  ...payload,
                }),
              ),
            retry: grant =>
              this.run(() =>
                this.rpc("mesh-retry", {
                  target: grant.peer,
                  id: grant.id,
                  ...(grant.generation !== undefined ? { generation: grant.generation } : {}),
                }),
              ),
            connected: grant =>
              this.run(() =>
                this.rpc("mesh-connected", {
                  target: grant.peer,
                  id: grant.id,
                  ...(grant.generation !== undefined ? { generation: grant.generation } : {}),
                }),
              ),
            track: () => this.capture?.getAudioTracks()[0] ?? null,
            audible: peer => this.desiredTracks().has(peer),
            volume: peer => this.getVolume(peer),
            output: () => this.output,
            blocked: () => this.update({ playbackBlocked: true }),
            unblocked: () => {
              if (this.state.playbackBlocked && !this.hasBlockedAudio()) {
                this.update({ playbackBlocked: false });
              }
            },
            changed: () => {
              if (!document.hidden) void this.sampleStats();
            },
          });
        }
        this.update({
          status: "connected",
          connectionDetail: mode === "p2p" ? "connected-p2p" : "connected-sfu",
          mode,
          self: res.self,
          channel: res.channel,
          members: res.members,
          error: "",
          errorKind: "",
        });
        const pending = this.pendingPlan;
        if (this.mesh && pending && pending.channel === res.channel) this.mesh.reconcile(pending.grants);
        this.pendingPlan = null;
        this.scheduleSync();
      }).catch(e => {
        if (this.socket === socket) {
          this.error(e);
          this.leave(false);
        }
      });
    });

    socket.on("connect_error", e => {
      if (this.socket === socket) {
        this.error(e);
        if (!socket.active) this.leave(false);
      }
    });

    socket.on("disconnect", reason => {
      if (this.socket !== socket) return;
      this.resetMedia();
      this.update({
        status: reason === "io server disconnect" ? "off" : "reconnecting",
        connectionDetail: reason === "io server disconnect" ? "disconnected" : "reconnecting",
        members: [],
        self: "",
        invite: null,
      });
      if (reason === "io server disconnect") this.leave(false);
    });

    socket.io.on("reconnect_failed", () => {
      if (this.socket === socket) {
        this.error(new Error("Voice network connection lost."));
        this.leave(false);
      }
    });

    socket.on("voice:mesh-plan", (plan: { channel: string; grants: MeshGrant[] }) => {
      if (this.socket !== socket || !Array.isArray(plan.grants) || plan.grants.length > 15) return;
      if (this.mesh && this.state.channel === plan.channel) {
        try {
          this.mesh.reconcile(plan.grants);
        } catch (e) {
          this.error(e);
          this.leave(false);
        }
      } else if (this.state.status !== "connected") {
        this.pendingPlan = plan;
      }
    });

    socket.on("voice:mesh-signal", (message: MeshSignal) => {
      if (this.socket === socket) this.mesh?.receive(message);
    });

    socket.on("voice:roster", (data: { channel: string; members: VoiceMember[] }) => {
      if (this.socket !== socket || !Array.isArray(data.members)) return;
      const selfMember = data.members.find(m => m.id === this.state.self);
      const blocked = Boolean(selfMember?.blocked);
      if (blocked !== this.hostMuted) {
        this.hostMuted = blocked;
      }
      this.update({ channel: data.channel, members: data.members, hostMuted: this.hostMuted });
      for (const [id, peer] of this.peers) {
        const member = data.members.find(m => m.id === id);
        if (!member?.publishing || member.publicationId !== peer.publicationId) peer.audio.muted = true;
      }
      this.mesh?.refresh();
      this.scheduleSync();
    });

    socket.on("voice:channel", (channel: string) => {
      if (this.socket !== socket) return;
      this.resetMedia(true);
      this.update({ channel, members: [], invite: null });
      this.scheduleSync();
    });

    socket.on("voice:muted", () => {
      this.hostMuted = true;
      this.stopMic();
      this.update({
        hostMuted: true,
        error: "Your microphone was muted by the host.",
        errorKind: "host-muted",
      });
      this.scheduleSync();
    });

    socket.on("voice:error", (message: string) => {
      this.error(new Error(message));
    });

    socket.on("voice:notice", (message: string) => {
      this.update({ error: message, errorKind: "other" });
    });

    socket.on("voice:invite", (invite: Invite) => {
      this.update({ invite });
    });

    socket.connect();
    this.timer = setInterval(() => {
      if (this.retryReceiverAt && Date.now() >= this.retryReceiverAt) {
        this.retryReceiverAt = 0;
        this.scheduleSync();
      }
      if (!document.hidden) void this.sampleStats();
    }, 1500);
  }

  private hasBlockedAudio(): boolean {
    return this.allAudio().some(a => !a.muted && a.paused && a.srcObject !== null);
  }

  private stopMic() {
    this.micAttempt++;
    if (this.mesh) this.lastMeshState = "";
    this.holding = false;
    this.capture?.getTracks().forEach(track => {
      track.onended = null;
      track.stop();
    });
    this.capture = null;
    void this.mesh?.syncTrack(null);
    this.pub?.close();
    this.pub = null;
    this.update({ mic: false, micCaptured: false, micTransmitting: false });
  }

  private closePeer(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    peer.audio.pause();
    peer.audio.srcObject = null;
    peer.audio.remove();
  }

  private closeReceiver() {
    this.receiverAttempt++;
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    const pc = this.receiver;
    this.receiver = null;
    pc?.close();
  }

  private resetMedia(keepMesh = false) {
    this.generation++;
    this.stopMic();
    this.closeReceiver();
    this.mesh?.reset();
    if (!keepMesh) this.mesh = null;
    this.pendingPlan = null;
    this.lastMeshState = "";
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = null;
    this.retryReceiverAt = 0;
    this.update({
      speaking: [],
      playbackBlocked: false,
      receiving: false,
      activity: { ...EMPTY_ACTIVITY },
    });
  }

  dispose() {
    this.changed = () => undefined;
    this.leave();
  }

  leave(clearError = true) {
    this.hostMuted = false;
    this.cleanupListeners?.();
    const socket = this.socket;
    this.socket = null;
    socket?.disconnect();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.resetMedia();
    closeVoiceAudioContext();
    this.update({
      ...initialVoiceState(),
      error: clearError ? "" : this.state.error,
      errorKind: clearError ? "" : this.state.errorKind,
    });
  }

  private async acquireMicTrack(): Promise<MediaStream> {
    const existing = this.capture;
    const existingTrack = existing?.getAudioTracks()[0];
    if (existing && existingTrack && existingTrack.readyState === "live") {
      return existing;
    }
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone is not supported.");
    const audioBase = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...audioBase, ...(this.input ? { deviceId: { exact: this.input } } : {}) },
        video: false,
      });
    } catch (err) {
      if (this.input && err && typeof err === "object" && "name" in err && (err as { name?: unknown }).name === "OverconstrainedError") {
        this.input = "";
        this.persistPrefs();
        return await navigator.mediaDevices.getUserMedia({ audio: audioBase, video: false });
      }
      throw err;
    }
  }

  async toggleMic() {
    if (this.state.busy || this.state.deafened || this.state.status !== "connected") return;
    void resumeVoiceAudioContext();
    this.hostMuted = false;
    this.update({ busy: true, error: "", errorKind: "", hostMuted: false });
    let publishStarted = false;
    try {
      if (this.state.mic) {
        this.stopMic();
        await this.syncMicOffRpc();
        this.scheduleSync();
        return;
      }

      const generation = this.generation;
      const attempt = ++this.micAttempt;
      const capture = await this.acquireMicTrack();
      if (generation !== this.generation || attempt !== this.micAttempt || this.state.deafened) {
        if (capture !== this.capture) capture.getTracks().forEach(t => t.stop());
        return;
      }

      this.capture = capture;
      const track = capture.getAudioTracks()[0];
      if (!track) throw new Error("Microphone unavailable.");
      this.update({ micPermission: "granted", micCaptured: true });
      track.enabled = false;

      if (this.mesh) {
        await this.run(async () => {
          publishStarted = true;
          await this.sendMeshState(true);
        });
        if (generation !== this.generation || attempt !== this.micAttempt || this.hostMuted || this.state.deafened) {
          throw new Error("Voice channel changed.");
        }
        const transmitting = !this.state.ptt || this.holding;
        track.enabled = transmitting;
        await this.mesh.syncTrack(track);
        this.update({ mic: true, micCaptured: true, micTransmitting: transmitting });
        track.onended = () => {
          if (this.capture === capture) {
            this.stopMic();
            void this.syncMicOffRpc();
            this.update({ error: "Microphone disconnected.", errorKind: "mic-unavailable" });
            this.scheduleSync();
          }
        };
        return;
      }

      const pc = new RTCPeerConnection(this.config);
      this.pub = pc;
      const transceiver = pc.addTransceiver(track, { direction: "sendonly", sendEncodings: [{ maxBitrate: 32000 }] });
      const codecs = RTCRtpSender.getCapabilities?.("audio")?.codecs;
      if (codecs && transceiver.setCodecPreferences) {
        const opus = codecs.filter(c => c.mimeType.toLowerCase() === "audio/opus");
        if (opus.length) {
          transceiver.setCodecPreferences([...opus, ...codecs.filter(c => c.mimeType.toLowerCase() !== "audio/opus")]);
        }
      }
      await pc.setLocalDescription(await pc.createOffer());
      await gatherIce(pc);
      if (generation !== this.generation || attempt !== this.micAttempt || this.pub !== pc) {
        throw new Error("Voice channel changed.");
      }
      await this.run(async () => {
        publishStarted = true;
        const result = await this.rpc("publish", { description: rtcDescription(pc), mid: transceiver.mid });
        if (generation !== this.generation || attempt !== this.micAttempt || this.pub !== pc) {
          throw new Error("Voice channel changed.");
        }
        await pc.setRemoteDescription(result.description);
        await waitRtcConnected(pc);
        if (generation !== this.generation || attempt !== this.micAttempt || this.pub !== pc) {
          throw new Error("Voice channel changed.");
        }
        await this.rpc("publish-ready", { publicationId: result.publicationId });
      });
      if (generation !== this.generation || attempt !== this.micAttempt || this.pub !== pc) {
        throw new Error("Voice channel changed.");
      }
      if (this.state.deafened) throw new Error("Voice is deafened.");
      const transmitting = !this.state.ptt || this.holding;
      track.enabled = transmitting;
      this.update({ mic: true, micCaptured: true, micTransmitting: transmitting });
      track.onended = () => {
        if (this.capture === capture) {
          this.stopMic();
          void this.run(() => this.rpc("unpublish")).catch(() => undefined);
          this.update({ error: "Microphone disconnected.", errorKind: "mic-unavailable" });
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" && this.pub === pc) {
          this.stopMic();
          void this.run(() => this.rpc("unpublish")).catch(() => undefined);
          this.error(new Error("Microphone connection lost. Enable it again."));
        }
      };
    } catch (e) {
      this.stopMic();
      if (publishStarted && !this.hostMuted && !this.state.deafened) {
        void this.syncMicOffRpc().catch(() => {
          if (this.mesh) this.leave(false);
        });
      }
      if (!this.hostMuted && !this.state.deafened) this.error(e);
    } finally {
      this.update({ busy: false });
      this.scheduleSync();
    }
  }

  setPtt(value: boolean) {
    this.holding = false;
    const transmitting = this.state.mic && !this.state.deafened && !value;
    this.capture?.getAudioTracks().forEach(t => {
      t.enabled = transmitting;
    });
    this.update({ ptt: value, micTransmitting: transmitting });
    this.persistPrefs();
  }

  hold(value: boolean) {
    this.holding = value;
    if (this.state.ptt) {
      const transmitting = this.state.mic && !this.state.deafened && value;
      this.capture?.getAudioTracks().forEach(t => {
        t.enabled = transmitting;
      });
      this.update({ micTransmitting: transmitting });
    }
  }

  async setDeafen(value: boolean) {
    this.update({ deafened: value });
    if (value) {
      this.stopMic();
      this.setSpeaker(false);
      await this.syncMicOffRpc();
    } else {
      this.setSpeaker(true); // Never reactivate microphone automatically.
    }
  }

  setSpeaker(value: boolean) {
    if (value && this.state.deafened) return;
    this.update({ speaker: value });
    for (const [id, p] of this.peers) {
      p.audio.muted = this.desiredTracks().get(id) !== p.publicationId;
    }
    this.mesh?.refresh();
    this.scheduleSync();
  }

  private muteKey(id: string) {
    return this.state.members.find(m => m.id === id)?.seat || id;
  }

  isMuted(id: string) {
    return this.state.muted.includes(this.muteKey(id));
  }

  toggleMute(id: string) {
    const key = this.muteKey(id);
    const muted = this.state.muted.includes(key)
      ? this.state.muted.filter(x => x !== key)
      : [...this.state.muted, key].slice(-64);
    this.update({ muted });
    this.persistPrefs();
    const p = this.peers.get(id);
    if (p) p.audio.muted = this.desiredTracks().get(id) !== p.publicationId;
    this.mesh?.refresh();
    this.scheduleSync();
  }

  getVolume(id: string) {
    const key = this.muteKey(id);
    return this.state.volumes[key] ?? this.state.volumes[id] ?? 1;
  }

  volume(id: string, value: number) {
    const volume = Math.min(1, Math.max(0, value));
    const key = this.muteKey(id);
    this.update({ volumes: { ...this.state.volumes, [key]: volume } });
    this.persistPrefs();
    const p = this.peers.get(id);
    if (p) p.audio.volume = volume;
    this.mesh?.refresh();
  }

  setInput(id: string) {
    this.input = id;
    this.persistPrefs();
  }

  async setOutput(id: string) {
    this.output = id;
    this.persistPrefs();
    try {
      for (const audio of this.allAudio()) {
        await (audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(id);
      }
    } catch (e) {
      this.error(e);
    }
  }

  async unlockAudio() {
    await resumeVoiceAudioContext();
    let failed = false;
    for (const audio of this.allAudio()) {
      try {
        await audio.play();
      } catch {
        failed = true;
      }
    }
    this.update({ playbackBlocked: failed });
  }

  command(action: string, fields: Record<string, unknown> = {}) {
    return this.run(() => this.rpc(action, fields)).catch(e => this.error(e));
  }

  dismissInvite(decline = false) {
    const invite = this.state.invite;
    this.update({ invite: null });
    if (decline && invite) void this.command("decline", { id: invite.id });
  }

  private allAudio() {
    return [...this.peers.values()].map(p => p.audio).concat(this.mesh?.audios() ?? []);
  }

  private meshState(mic = this.state.mic) {
    return {
      channel: this.state.channel,
      mic: mic && !this.hostMuted && !this.state.deafened,
      listen: this.state.speaker
        ? this.state.members
            .filter(m => m.id !== this.state.self && m.seat && !this.isMuted(m.id))
            .map(m => m.id)
            .sort()
        : [],
    };
  }

  private async sendMeshState(mic = this.state.mic) {
    const body = this.meshState(mic);
    const key = JSON.stringify(body);
    const generation = this.generation;
    if (key === this.lastMeshState) return;
    await this.rpc("mesh-state", body);
    if (generation === this.generation) this.lastMeshState = key;
  }

  private desiredTracks() {
    return new Map(
      this.state.speaker
        ? this.state.members
            .filter(m => m.id !== this.state.self && m.publishing && m.publicationId && !this.isMuted(m.id))
            .map(m => [m.id, m.publicationId] as const)
        : [],
    );
  }

  private needsSync() {
    if (this.mesh) return JSON.stringify(this.meshState()) !== this.lastMeshState;
    const desired = this.desiredTracks();
    return desired.size !== this.peers.size || [...desired].some(([id, pub]) => this.peers.get(id)?.publicationId !== pub);
  }

  private scheduleSync() {
    if (this.syncTimer || this.syncPending || this.state.status !== "connected" || !this.needsSync() || (this.mesh && this.state.busy)) {
      return;
    }
    const delay = Math.max(100, this.retryReceiverAt - Date.now());
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      this.syncReceiver();
    }, delay);
  }

  private async recoverReceiver(generation: number, attempt: number, error: unknown) {
    if (generation !== this.generation || attempt !== this.receiverAttempt) return;
    this.closeReceiver();
    this.retryReceiverAt = Date.now() + 5000;
    this.error(error);
    try {
      await this.rpc("receive-reset");
    } catch {
      if (generation === this.generation) this.leave(false);
    }
  }

  private syncReceiver() {
    if (this.syncPending || this.state.status !== "connected" || !this.needsSync()) return;
    this.syncPending = true;
    const generation = this.generation;
    if (this.mesh) {
      void this.run(() => this.sendMeshState())
        .catch(e => {
          if (generation === this.generation) {
            this.error(e);
            this.leave(false);
          }
        })
        .finally(() => {
          this.syncPending = false;
          this.scheduleSync();
        });
      return;
    }
    void this.run(async () => {
      const desired = this.desiredTracks();
      if (!this.needsSync()) return;
      this.retryReceiverAt = 0;
      for (const [id, peer] of this.peers) {
        if (desired.get(id) !== peer.publicationId) peer.audio.muted = true;
      }
      if (!desired.size) {
        this.closeReceiver();
        try {
          await this.rpc("receive-reset");
        } catch (e) {
          this.error(e);
          this.leave(false);
        }
        return;
      }
      if (!this.receiver) {
        const pc = new RTCPeerConnection(this.config);
        this.receiver = pc;
        const attempt = ++this.receiverAttempt;
        pc.ontrack = event => {
          if (this.receiver !== pc || attempt !== this.receiverAttempt) return;
          const peer = [...this.peers.values()].find(p => p.mid === event.transceiver.mid);
          if (!peer) return;
          peer.audio.srcObject = new MediaStream([event.track]);
          void peer.audio.play().then(
            () => {
              if (this.state.playbackBlocked && !this.hasBlockedAudio()) this.update({ playbackBlocked: false });
            },
            () => this.update({ playbackBlocked: true }),
          );
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "failed" && this.receiver === pc) {
            for (const p of this.peers.values()) p.audio.muted = true;
            void this.run(() => this.recoverReceiver(generation, attempt, new Error("Audio connection lost.")))
              .catch(() => undefined)
              .finally(() => this.scheduleSync());
          }
        };
      }
      const pc = this.receiver;
      const attempt = this.receiverAttempt;
      try {
        const result = await this.rpc("receive-update", {
          desired: [...desired].map(([target, publicationId]) => ({ target, publicationId })),
        });
        if (generation !== this.generation || attempt !== this.receiverAttempt) return;
        if (result.resetRequired) {
          this.closeReceiver();
          try {
            await this.rpc("receive-reset");
          } catch (e) {
            this.error(e);
            this.leave(false);
          }
          return;
        }
        const tracks = result.tracks as Array<{ target: string; mid: string; publicationId: string }>;
        if (
          !Array.isArray(tracks) ||
          tracks.length !== desired.size ||
          new Set(tracks.map(t => t.mid)).size !== tracks.length ||
          new Set(tracks.map(t => t.target)).size !== tracks.length ||
          tracks.some(t => desired.get(t.target) !== t.publicationId)
        ) {
          throw new Error("Invalid audio allocation.");
        }
        for (const [id, peer] of this.peers) {
          if (!tracks.some(t => t.target === id && t.mid === peer.mid && t.publicationId === peer.publicationId)) {
            this.closePeer(id);
          }
        }
        for (const t of tracks) {
          if (this.peers.has(t.target)) continue;
          const audio = createRemoteAudioElement(t.target, this.getVolume(t.target));
          this.peers.set(t.target, { audio, mid: t.mid, publicationId: t.publicationId });
          if (this.output) {
            void (audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> })
              .setSinkId?.(this.output)
              ?.catch(e => this.error(e));
          }
        }
        if (result.description) {
          if (!result.negotiationId) throw new Error("Missing negotiation identifier.");
          await pc.setRemoteDescription(result.description);
          await pc.setLocalDescription(await pc.createAnswer());
          await gatherIce(pc);
          if (generation !== this.generation || attempt !== this.receiverAttempt) return;
          await this.rpc("receive-answer", { negotiationId: result.negotiationId, description: rtcDescription(pc) });
        }
        if (generation !== this.generation || attempt !== this.receiverAttempt) return;
        const wanted = this.desiredTracks();
        const transceivers = new Map(pc.getTransceivers().map(t => [t.mid, t]));
        for (const [id, peer] of this.peers) {
          const transceiver = transceivers.get(peer.mid);
          if (transceiver?.receiver.track && !peer.audio.srcObject) {
            peer.audio.srcObject = new MediaStream([transceiver.receiver.track]);
            void peer.audio.play().then(
              () => {
                if (this.state.playbackBlocked && !this.hasBlockedAudio()) this.update({ playbackBlocked: false });
              },
              () => this.update({ playbackBlocked: true }),
            );
          }
          peer.audio.muted = wanted.get(id) !== peer.publicationId;
        }
        void waitRtcConnected(pc).catch(e => {
          if (generation !== this.generation || attempt !== this.receiverAttempt) return;
          void this.run(() => this.recoverReceiver(generation, attempt, e))
            .catch(() => undefined)
            .finally(() => this.scheduleSync());
        });
      } catch (e) {
        await this.recoverReceiver(generation, attempt, e);
      }
    })
      .catch(() => undefined)
      .finally(() => {
        this.syncPending = false;
        this.scheduleSync();
      });
  }

  private async sampleStats() {
    if (this.statsRunning || this.state.status !== "connected") return;
    if (this.mesh) {
      const mesh = this.mesh;
      const generation = this.generation;
      this.statsRunning = true;
      try {
        const stats = await mesh.stats();
        if (this.mesh !== mesh || generation !== this.generation) return;
        const next = projectMeshStats(
          stats,
          this.state.self,
          this.state.micTransmitting,
          this.capture?.getAudioTracks()[0]?.readyState === "live",
        );
        if (
          next.diagnostics !== this.state.diagnostics ||
          next.speaking.join(",") !== this.state.speaking.join(",") ||
          JSON.stringify(next.activity) !== JSON.stringify(this.state.activity) ||
          next.connectionDetail !== this.state.connectionDetail ||
          next.receiving !== this.state.receiving
        ) {
          this.update(next);
        }
      } catch {
        /* browser stats vary */
      } finally {
        this.statsRunning = false;
      }
      return;
    }

    const hasRx = Boolean(this.receiver && this.peers.size > 0);
    const hasTx = Boolean(this.pub && this.state.mic);
    if (!hasRx && !hasTx) {
      if (this.state.speaking.length || this.state.diagnostics !== "Media connection" || this.state.receiving) {
        this.update({
          speaking: [],
          diagnostics: "Media connection",
          receiving: false,
          activity: { ...EMPTY_ACTIVITY },
        });
      }
      return;
    }
    this.statsRunning = true;
    try {
      const next = await collectSfuStats({
        receiver: this.receiver,
        pub: this.pub,
        peers: this.peers,
        selfId: this.state.self,
        mic: this.state.mic,
        micTransmitting: this.state.micTransmitting,
        lastSent: this.lastSfuSent,
        lastReceived: this.lastSfuReceived,
      });
      this.lastSfuSent = next.lastSent;
      this.lastSfuReceived = next.lastReceived;
      if (this.state.status === "connected") {
        if (
          next.diagnostics !== this.state.diagnostics ||
          next.speaking.join(",") !== this.state.speaking.join(",") ||
          JSON.stringify(next.activity) !== JSON.stringify(this.state.activity) ||
          next.receiving !== this.state.receiving
        ) {
          this.update({
            speaking: next.speaking,
            diagnostics: next.diagnostics,
            activity: next.activity,
            receiving: next.receiving,
          });
        }
      }
    } catch {
      /* Browser stats availability varies. */
    } finally {
      this.statsRunning = false;
    }
  }
}
