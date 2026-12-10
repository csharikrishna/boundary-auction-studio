"use client";

export type VoiceMember = {
  id: string;
  seat: string;
  name: string;
  team: string;
  host: boolean;
  publishing: boolean;
  publicationId: string;
  blocked: boolean;
};

export type VoiceInvite = { id: string; name: string; team: string };

export type VoiceConnectionDetail =
  | "disconnected"
  | "connecting"
  | "connected-p2p"
  | "connected-sfu"
  | "reconnecting"
  | "network-issue";

export type VoiceErrorKind =
  | ""
  | "permission-denied"
  | "mic-unavailable"
  | "network"
  | "host-muted"
  | "other";

export type VoiceActivity = {
  localMic: boolean;
  outboundRtp: boolean;
  inboundRtp: boolean;
  playbackActive: boolean;
  rttMs: number | null;
};

export type VoiceState = {
  status: "off" | "connecting" | "connected" | "reconnecting";
  connectionDetail: VoiceConnectionDetail;
  channel: string;
  members: VoiceMember[];
  self: string;
  mode: "p2p" | "sfu" | null;
  mic: boolean;
  micCaptured: boolean;
  micTransmitting: boolean;
  receiving: boolean;
  speaker: boolean;
  deafened: boolean;
  hostMuted: boolean;
  ptt: boolean;
  muted: string[];
  volumes: Record<string, number>;
  speaking: string[];
  activity: VoiceActivity;
  micPermission: "granted" | "denied" | "prompt" | "unknown";
  devices: MediaDeviceInfo[];
  invite: VoiceInvite | null;
  error: string;
  errorKind: VoiceErrorKind;
  playbackBlocked: boolean;
  diagnostics: string;
  busy: boolean;
};

export type VoicePrefs = {
  input?: string;
  output?: string;
  ptt?: boolean;
  muted?: string[];
  volumes?: Record<string, number>;
};

const PREFS_KEY = "boundary-voice-prefs-v1";

export const EMPTY_ACTIVITY: VoiceActivity = {
  localMic: false,
  outboundRtp: false,
  inboundRtp: false,
  playbackActive: false,
  rttMs: null,
};

export function loadPrefs(): VoicePrefs {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as VoicePrefs;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function savePrefs(prefs: VoicePrefs): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore storage restrictions */
  }
}

export function classifyVoiceError(error: unknown): { message: string; kind: VoiceErrorKind } {
  if (error && typeof error === "object" && "name" in error) {
    const name = String((error as { name?: unknown }).name || "");
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return {
        message: "Microphone permission denied. Allow microphone access in browser settings and try again.",
        kind: "permission-denied",
      };
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return {
        message: "No microphone detected. Connect a microphone and try again.",
        kind: "mic-unavailable",
      };
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return {
        message: "Microphone is busy or unavailable in another application.",
        kind: "mic-unavailable",
      };
    }
  }
  const message = error instanceof Error ? error.message : "Voice is unavailable.";
  const lower = message.toLowerCase();
  if (lower.includes("network") || lower.includes("timed out") || lower.includes("connection") || lower.includes("unreachable")) {
    return { message, kind: "network" };
  }
  if (lower.includes("host")) {
    return { message, kind: "host-muted" };
  }
  return { message, kind: "other" };
}

export function initialVoiceState(): VoiceState {
  const prefs = loadPrefs();
  return {
    status: "off",
    connectionDetail: "disconnected",
    channel: "room",
    members: [],
    self: "",
    mode: null,
    mic: false,
    micCaptured: false,
    micTransmitting: false,
    receiving: false,
    speaker: true,
    deafened: false,
    hostMuted: false,
    ptt: Boolean(prefs.ptt),
    muted: Array.isArray(prefs.muted) ? prefs.muted.slice(-64) : [],
    volumes: prefs.volumes && typeof prefs.volumes === "object" ? prefs.volumes : {},
    speaking: [],
    activity: { ...EMPTY_ACTIVITY },
    micPermission: "unknown",
    devices: [],
    invite: null,
    error: "",
    errorKind: "",
    playbackBlocked: false,
    diagnostics: "",
    busy: false,
  };
}

export function createRemoteAudioElement(peerId: string, volume: number): HTMLAudioElement {
  const audio = document.createElement("audio");
  audio.autoplay = true;
  (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
  audio.setAttribute("playsinline", "");
  audio.setAttribute("webkit-playsinline", "");
  audio.muted = true;
  audio.volume = volume;
  audio.style.display = "none";
  audio.dataset.voicePeer = peerId;
  document.body.appendChild(audio);
  return audio;
}

export const rtcDescription = (pc: RTCPeerConnection) => ({
  type: pc.localDescription!.type,
  sdp: pc.localDescription!.sdp,
});

export async function gatherIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, 4000);
    pc.addEventListener("icegatheringstatechange", check);
    check();
  });
}

export async function waitRtcConnected(pc: RTCPeerConnection): Promise<void> {
  if (pc.connectionState === "connected") return;
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      pc.removeEventListener("connectionstatechange", check);
      error ? reject(error) : resolve();
    };
    const check = () => {
      if (pc.connectionState === "connected") finish();
      else if (["failed", "closed"].includes(pc.connectionState)) finish(new Error("Media connection failed."));
    };
    const timer = setTimeout(() => finish(new Error("Audio connection timed out.")), 12000);
    pc.addEventListener("connectionstatechange", check);
    check();
  });
}
