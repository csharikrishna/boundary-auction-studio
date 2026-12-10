"use client";
import {
  Component,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import {
  AudioLines,
  Headphones,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { VoiceClient, VoiceState } from "../../lib/voice/client";
import { subscribeMicWave } from "../../lib/voice/micWave";
import "./voice.css";

type ConnectionDetail =
  | "disconnected"
  | "connecting"
  | "connected-p2p"
  | "connected-sfu"
  | "reconnecting"
  | "network-issue";

type ErrorKind =
  | ""
  | "permission-denied"
  | "mic-unavailable"
  | "network"
  | "host-muted"
  | "other";

type MicPermission = "granted" | "denied" | "prompt" | "unknown";

type VoiceActivity = {
  localMic: boolean;
  outboundRtp: boolean;
  inboundRtp: boolean;
  playbackActive: boolean;
  rttMs: number | null;
};

type UiVoiceState = VoiceState & {
  connectionDetail?: ConnectionDetail;
  micCaptured?: boolean;
  micTransmitting?: boolean;
  receiving?: boolean;
  hostMuted?: boolean;
  errorKind?: ErrorKind;
  micPermission?: MicPermission;
  activity?: VoiceActivity;
  devices?: MediaDeviceInfo[];
};

const EMPTY_TEAMS = new Set<string>();
const VoiceSpeakingContext = createContext<Set<string>>(EMPTY_TEAMS);
export function useVoiceSpeakingTeams(): Set<string> {
  return useContext(VoiceSpeakingContext);
}

const VoiceContext = createContext<{
  client: VoiceClient;
  state: UiVoiceState | null;
  manager: boolean;
  host: boolean;
} | null>(null);

class VoiceErrorBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }
  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Isolate voice UI failures so auction bidding is never disrupted.
  }
  render() {
    if (this.state.hasError) return this.props.fallback ?? null;
    return this.props.children;
  }
}

export function VoiceRoomProvider({
  roomId,
  participantId,
  manager,
  host,
  children,
}: {
  roomId: string;
  participantId: string;
  manager: boolean;
  host: boolean;
  children: ReactNode;
}) {
  const [state, setState] = useState<UiVoiceState | null>(null);
  const [client, setClient] = useState<VoiceClient | null>(null);

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_ENABLE_BOUNDARY_VOICE !== "true") return;
    let active = true;
    let instance: VoiceClient | null = null;
    void import("../../lib/voice/client")
      .then(({ VoiceClient: Client }) => {
        if (!active) return;
        try {
          instance = new Client(roomId, participantId, (next) => {
            setState(next as UiVoiceState);
          });
          setClient(instance);
          setState(null);
        } catch {
          setClient(null);
        }
      })
      .catch(() => {
        if (active) setClient(null);
      });
    return () => {
      active = false;
      try {
        instance?.dispose();
      } catch {
        // Ignore cleanup errors on unmount.
      }
    };
  }, [roomId, participantId]);

  const speakingKey = useMemo(() => {
    if (!state?.speaking.length) return "";
    return [
      ...new Set(
        state.speaking
          .map((id) => state.members.find((m) => m.id === id)?.team || "")
          .filter(Boolean),
      ),
    ]
      .sort()
      .join(",");
  }, [state?.speaking, state?.members]);

  const speakingTeams = useMemo(
    () => (speakingKey ? new Set(speakingKey.split(",")) : EMPTY_TEAMS),
    [speakingKey],
  );

  const value = useMemo(
    () => (client ? { client, state, manager, host } : null),
    [client, state, manager, host],
  );

  return (
    <VoiceSpeakingContext.Provider value={speakingTeams}>
      <VoiceContext.Provider value={value}>{children}</VoiceContext.Provider>
    </VoiceSpeakingContext.Provider>
  );
}

function rttQualityLabel(rttMs: number | null | undefined, diagnostics: string): string {
  let ms = typeof rttMs === "number" && Number.isFinite(rttMs) ? rttMs : null;
  if (ms === null && diagnostics) {
    const m = diagnostics.match(/(\d+)\s*ms/);
    if (m) ms = Number(m[1]);
  }
  if (ms === null) return "";
  if (ms <= 90) return `${ms} ms · Good`;
  if (ms <= 180) return `${ms} ms · Fair`;
  return `${ms} ms · Poor`;
}

function getHonestStatus(state: UiVoiceState | null): {
  label: string;
  tone: "idle" | "connecting" | "connected" | "warn" | "error";
} {
  if (!state || state.status === "off" || state.connectionDetail === "disconnected") {
    if (state?.errorKind === "permission-denied" || state?.micPermission === "denied") {
      return { label: "Microphone permission denied", tone: "error" };
    }
    if (state?.errorKind === "mic-unavailable") {
      return { label: "Microphone unavailable", tone: "error" };
    }
    if (state?.connectionDetail === "network-issue" || state?.errorKind === "network") {
      return { label: "Network connectivity problem", tone: "error" };
    }
    return { label: "Disconnected", tone: "idle" };
  }
  if (state.playbackBlocked) {
    return { label: "Audio blocked — tap to enable", tone: "warn" };
  }
  if (state.errorKind === "permission-denied" || state.micPermission === "denied") {
    return { label: "Microphone permission denied", tone: "error" };
  }
  if (state.errorKind === "mic-unavailable") {
    return { label: "Microphone unavailable", tone: "error" };
  }
  if (state.connectionDetail === "network-issue" || state.errorKind === "network") {
    return { label: "Network connectivity problem", tone: "error" };
  }
  if (state.status === "reconnecting" || state.connectionDetail === "reconnecting") {
    return { label: "Reconnecting...", tone: "connecting" };
  }
  if (state.status === "connecting" || state.connectionDetail === "connecting") {
    return { label: "Connecting...", tone: "connecting" };
  }
  if (state.status === "connected") {
    if (state.connectionDetail === "connected-sfu" || state.mode === "sfu") {
      return { label: "Connected — SFU", tone: "connected" };
    }
    return { label: "Connected — Direct P2P", tone: "connected" };
  }
  return { label: "Disconnected", tone: "idle" };
}

function MicWave({ stream }: { stream: MediaStream | null }) {
  const [levels, setLevels] = useState<number[]>([0, 0, 0, 0]);
  useEffect(() => {
    if (!stream) {
      setLevels([0, 0, 0, 0]);
      return;
    }
    return subscribeMicWave(stream, (next: readonly number[]) => {
      setLevels(next.slice(0, 4));
    });
  }, [stream]);

  return (
    <span className="boundary-voice-wave" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => {
        const level = levels[i] || 0;
        const height = Math.max(3, Math.round(3 + level * 14));
        return (
          <span
            key={i}
            style={{
              height: `${height}px`,
              opacity: level > 0.06 ? 1 : 0.45,
            }}
          />
        );
      })}
    </span>
  );
}

function VoiceControlsInner() {
  const voice = useContext(VoiceContext);
  const [open, setOpen] = useState(false);
  const [fallbackDevices, setFallbackDevices] = useState<MediaDeviceInfo[]>([]);
  const [settings, setSettings] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onClick = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onClick);
    };
  }, [open]);

  useEffect(() => {
    if (!settings || voice?.state?.devices?.length || !navigator.mediaDevices?.enumerateDevices) return;
    const refresh = () => {
      void navigator.mediaDevices.enumerateDevices().then(setFallbackDevices).catch(() => undefined);
    };
    refresh();
    navigator.mediaDevices.addEventListener?.("devicechange", refresh);
    return () => {
      navigator.mediaDevices.removeEventListener?.("devicechange", refresh);
    };
  }, [settings, voice?.state?.devices?.length]);

  useEffect(() => {
    if (!voice?.state?.ptt) return;
    const { client, state, manager } = voice;
    const canTalk = Boolean(
      manager && state?.mic && !state?.hostMuted && !state?.deafened,
    );
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!canTalk || e.code !== "Space" || e.repeat || isTypingTarget(e.target)) return;
      e.preventDefault();
      client.hold(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") client.hold(false);
    };
    const release = () => client.hold(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    return () => {
      release();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", release);
    };
  }, [
    voice,
    voice?.client,
    voice?.manager,
    voice?.state?.ptt,
    voice?.state?.mic,
    voice?.state?.hostMuted,
    voice?.state?.deafened,
  ]);

  if (!voice) return null;
  const { client, state, manager, host } = voice;
  const connected = state?.status === "connected";
  const active = Boolean(state && state.status !== "off");
  const self = state?.members.find((m) => m.id === state.self);
  const hostMuted = Boolean(state?.hostMuted || self?.blocked);
  const deafened = Boolean(state?.deafened);
  const devices = state?.devices?.length ? state.devices : fallbackDevices;
  const honest = getHonestStatus(state);

  const channel = state?.channel.startsWith("private:")
    ? "Private call"
    : state?.channel.startsWith("team:")
      ? "Team channel"
      : "Auction floor";

  const localMicActive = Boolean(state?.activity?.localMic ?? state?.micCaptured);
  const outboundRtpActive = Boolean(state?.activity?.outboundRtp ?? state?.micTransmitting);
  const inboundRtpActive = Boolean(state?.activity?.inboundRtp ?? state?.receiving);
  const rttSummary = rttQualityLabel(state?.activity?.rttMs, state?.diagnostics || "");

  const closeMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const d = e.currentTarget.closest("details");
    if (d) d.open = false;
  };

  const micLabel = hostMuted
    ? "Host-muted"
    : !manager
      ? "Listen-only"
      : deafened
        ? "Mic OFF (Deafened)"
        : state?.mic
          ? "Mic ON"
          : "Mic OFF";

  const speakerLabel = deafened
    ? "Deafened"
    : state?.speaker
      ? "Speaker ON"
      : "Speaker OFF";

  const liveAnnouncement = active
    ? `${honest.label}. ${micLabel}. ${speakerLabel}.`
    : honest.label;

  const panelId = "boundary-voice-panel";

  return (
    <div className="boundary-voice" ref={root}>
      <span className="boundary-voice-sr" aria-live="polite">
        {liveAnnouncement}
      </span>

      <button
        ref={triggerRef}
        type="button"
        className={`boundary-voice-trigger${
          state?.playbackBlocked
            ? " is-blocked"
            : honest.tone === "error"
              ? " is-error"
              : ""
        }`}
        aria-label={`Voice chat: ${honest.label}`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={`Voice chat (${honest.label})`}
        onClick={() => setOpen((v) => !v)}
      >
        <Headphones size={15} />
        <span
          className={`boundary-voice-dot${
            honest.tone === "connected"
              ? " is-connected"
              : honest.tone === "connecting" || honest.tone === "warn"
                ? " is-connecting"
                : honest.tone === "error"
                  ? " is-error"
                  : ""
          }`}
          aria-hidden="true"
        />
        <span className="boundary-voice-label">Voice</span>
      </button>

      {connected && (
        <div className="boundary-voice-quick">
          {manager && (
            <button
              type="button"
              className="boundary-voice-trigger"
              disabled={hostMuted || state?.busy || deafened}
              aria-label={
                hostMuted
                  ? "Microphone host-muted"
                  : deafened
                    ? "Microphone disabled while deafened"
                    : state?.mic
                      ? "Turn microphone off"
                      : "Turn microphone on"
              }
              aria-pressed={Boolean(state?.mic && !hostMuted && !deafened)}
              title={micLabel}
              onClick={() => void client.toggleMic()}
            >
              {state?.mic && !hostMuted && !deafened ? <Mic size={15} /> : <MicOff size={15} />}
            </button>
          )}
          <button
            type="button"
            className="boundary-voice-trigger"
            aria-label={
              deafened
                ? "Undeafen speaker and microphone"
                : state?.speaker
                  ? "Turn voice speaker off"
                  : "Turn voice speaker on"
            }
            aria-pressed={Boolean(state?.speaker && !deafened)}
            title={speakerLabel}
            onClick={() =>
              deafened ? void client.setDeafen(false) : client.setSpeaker(!state?.speaker)
            }
          >
            {state?.speaker && !deafened ? <Volume2 size={15} /> : <VolumeX size={15} />}
          </button>
        </div>
      )}

      {!open && state?.playbackBlocked && (
        <button
          type="button"
          className="boundary-voice-unlock-pill"
          onClick={() => void client.unlockAudio()}
        >
          <Volume2 size={15} />
          Tap to hear room audio
        </button>
      )}

      {connected && !open && !state?.playbackBlocked && (
        <div className="boundary-voice-mobile-bar" aria-label="Quick voice controls">
          {manager && (
            <button
              type="button"
              disabled={hostMuted || state?.busy || deafened}
              aria-pressed={Boolean(state?.mic && !hostMuted && !deafened)}
              aria-label={micLabel}
              onClick={() => void client.toggleMic()}
            >
              {state?.mic && !hostMuted && !deafened ? <Mic size={16} /> : <MicOff size={16} />}
            </button>
          )}
          <button
            type="button"
            aria-pressed={Boolean(state?.speaker && !deafened)}
            aria-label={speakerLabel}
            onClick={() =>
              deafened ? void client.setDeafen(false) : client.setSpeaker(!state?.speaker)
            }
          >
            {state?.speaker && !deafened ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
        </div>
      )}

      {open && (
        <section id={panelId} className="boundary-voice-panel" aria-label="Auction voice">
          <div className="boundary-voice-head">
            <div>
              <strong>Auction voice</strong>
              <span className="boundary-voice-head-status">
                <span
                  className={`boundary-voice-dot${
                    honest.tone === "connected"
                      ? " is-connected"
                      : honest.tone === "connecting" || honest.tone === "warn"
                        ? " is-connecting"
                        : honest.tone === "error"
                          ? " is-error"
                          : ""
                  }`}
                  aria-hidden="true"
                />
                {honest.label}
                {connected ? ` · ${channel}` : ""}
              </span>
            </div>
            <button
              type="button"
              aria-label="Close voice panel"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
            >
              <X size={16} />
            </button>
          </div>

          {state?.playbackBlocked && (
            <button
              type="button"
              className="boundary-voice-unlock"
              onClick={() => void client.unlockAudio()}
            >
              <Volume2 size={16} />
              Tap to hear room audio
            </button>
          )}

          {!active ? (
            <>
              <p>Join to hear the room. Your microphone stays off until you enable it.</p>
              <small>
                Direct voice may reveal your network IP to other callers and may not connect on
                restricted networks.
              </small>
              <button
                type="button"
                className="boundary-voice-primary"
                onClick={() => client.join()}
              >
                Join voice
              </button>
            </>
          ) : (
            <>
              <div className="boundary-voice-badges">
                {!manager ? (
                  <span className="boundary-voice-badge">Listen-only</span>
                ) : hostMuted ? (
                  <span className="boundary-voice-badge is-danger">Host-muted</span>
                ) : deafened ? (
                  <span className="boundary-voice-badge is-warn">Deafened</span>
                ) : (
                  <span
                    className={`boundary-voice-badge ${state?.mic ? "is-ok" : ""}`}
                  >
                    {state?.mic
                      ? state?.micTransmitting
                        ? "Mic ON · Live"
                        : "Mic ON"
                      : "Mic OFF"}
                  </span>
                )}

                <span
                  className={`boundary-voice-badge ${
                    state?.speaker && !deafened ? "is-ok" : "is-warn"
                  }`}
                >
                  {speakerLabel}
                </span>

                {state?.status === "reconnecting" && (
                  <span className="boundary-voice-badge is-warn">Reconnecting</span>
                )}
              </div>

              <div className="boundary-voice-actions">
                <button
                  type="button"
                  className={!state?.mic || hostMuted || deafened ? "is-off" : undefined}
                  disabled={!connected || !manager || hostMuted || state?.busy || deafened}
                  aria-pressed={Boolean(state?.mic && !hostMuted && !deafened)}
                  aria-label={micLabel}
                  title={micLabel}
                  onClick={() => void client.toggleMic()}
                >
                  {state?.mic && !hostMuted && !deafened ? <Mic size={18} /> : <MicOff size={18} />}
                  <small>{micLabel}</small>
                </button>
                <button
                  type="button"
                  className={!state?.speaker || deafened ? "is-off" : undefined}
                  aria-pressed={Boolean(state?.speaker && !deafened)}
                  aria-label={speakerLabel}
                  onClick={() =>
                    deafened ? void client.setDeafen(false) : client.setSpeaker(!state?.speaker)
                  }
                >
                  {state?.speaker && !deafened ? <Volume2 size={18} /> : <VolumeX size={18} />}
                  <small>{speakerLabel}</small>
                </button>
                <button
                  type="button"
                  className="is-leave"
                  onClick={() => client.leave()}
                >
                  <PhoneOff size={18} />
                  <small>Leave</small>
                </button>
              </div>

              {connected && (
                <>
                  <div className="boundary-voice-channel">
                    <span>
                      {state?.members.length || 0} joined
                      {rttSummary ? ` · ${rttSummary}` : ` · ${state?.mode === "sfu" ? "SFU" : "Direct P2P"}`}
                    </span>
                    {manager && (
                      <>
                        <button
                          type="button"
                          aria-pressed={state?.channel === "room"}
                          onClick={() => void client.command("channel", { channel: "room" })}
                        >
                          Floor
                        </button>
                        <button
                          type="button"
                          aria-pressed={state?.channel.startsWith("team:")}
                          onClick={() => void client.command("channel", { channel: "team" })}
                        >
                          Team
                        </button>
                      </>
                    )}
                  </div>

                  {state?.invite && (
                    <div className="boundary-voice-invite">
                      <strong>{state.invite.name} invited you to a private call</strong>
                      <button
                        type="button"
                        onClick={() => {
                          void client.command("accept", { id: state.invite!.id });
                          client.dismissInvite();
                        }}
                      >
                        Accept
                      </button>
                      <button type="button" onClick={() => client.dismissInvite(true)}>
                        Decline
                      </button>
                    </div>
                  )}

                  <div className="boundary-voice-roster">
                    {state?.members.map((m) => {
                      const you = m.id === state.self;
                      const muted = client.isMuted(m.id);
                      const isSpeaking = state.speaking.includes(m.id);
                      return (
                        <div className="boundary-voice-person" key={m.id}>
                          <div className="boundary-voice-avatar">{m.team || "S"}</div>
                          <div className="boundary-voice-name">
                            <strong>
                              {m.name}
                              {you ? " (you)" : ""}
                            </strong>
                            <small>
                              {m.blocked
                                ? "Host-muted"
                                : isSpeaking
                                  ? "Speaking"
                                  : m.publishing
                                    ? "Mic ON"
                                    : m.seat
                                      ? "Mic OFF"
                                      : "Listen-only"}
                            </small>
                          </div>
                          {you && state.mic && !hostMuted && !deafened && (
                            <MicWave stream={client.getCaptureStream()} />
                          )}
                          {!you && isSpeaking && <AudioLines size={14} aria-label="Speaking" />}
                          {!you && (
                            <button
                              type="button"
                              aria-label={muted ? `Unmute ${m.name}` : `Mute ${m.name}`}
                              aria-pressed={muted}
                              onClick={() => client.toggleMute(m.id)}
                            >
                              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
                            </button>
                          )}
                          {!you && m.seat && manager && (
                            <details>
                              <summary aria-label={`Options for ${m.name}`}>⋯</summary>
                              <div className="boundary-voice-options">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    closeMenu(e);
                                    void client.command("invite", { target: m.id });
                                  }}
                                >
                                  Private call
                                </button>
                                <label>
                                  Volume{" "}
                                  <input
                                    aria-label={`Volume for ${m.name}`}
                                    type="range"
                                    min="0"
                                    max="1"
                                    step=".05"
                                    value={client.getVolume(m.id)}
                                    onChange={(e) => client.volume(m.id, Number(e.target.value))}
                                  />
                                </label>
                                {host && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        closeMenu(e);
                                        void client.command("moderate", {
                                          target: m.id,
                                          mode: m.blocked ? "allow" : "mute",
                                        });
                                      }}
                                    >
                                      {m.blocked ? "Allow mic" : "Host mute"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        closeMenu(e);
                                        void client.command("moderate", {
                                          target: m.id,
                                          mode: "kick",
                                        });
                                      }}
                                    >
                                      Remove from voice
                                    </button>
                                  </>
                                )}
                              </div>
                            </details>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    aria-pressed={deafened}
                    onClick={() => void client.setDeafen(!deafened)}
                  >
                    {deafened ? "Undeafen (restore speaker)" : "Deafen (mic + speaker)"}
                  </button>

                  {manager && (
                    <label className="boundary-voice-ptt">
                      <input
                        type="checkbox"
                        checked={state?.ptt || false}
                        onChange={(e) => client.setPtt(e.target.checked)}
                      />{" "}
                      Push to talk
                    </label>
                  )}

                  {state?.ptt && manager && (
                    <button
                      type="button"
                      disabled={!state.mic || hostMuted || deafened}
                      onPointerDown={(e) => {
                        e.currentTarget.setPointerCapture(e.pointerId);
                        client.hold(true);
                      }}
                      onPointerUp={() => client.hold(false)}
                      onPointerCancel={() => client.hold(false)}
                      onLostPointerCapture={() => client.hold(false)}
                      onKeyDown={(e) => {
                        if (e.key === " " || e.key === "Enter") {
                          e.preventDefault();
                          client.hold(true);
                        }
                      }}
                      onKeyUp={() => client.hold(false)}
                      onBlur={() => client.hold(false)}
                    >
                      Hold Space or button to talk
                    </button>
                  )}

                  <button type="button" onClick={() => setSettings((v) => !v)}>
                    Audio settings
                  </button>

                  {settings && (
                    <div className="boundary-voice-settings">
                      <label>
                        Microphone
                        <select
                          value={client.getInput()}
                          onChange={(e) => client.setInput(e.target.value)}
                          disabled={state?.mic}
                        >
                          <option value="">System default</option>
                          {devices
                            .filter((d) => d.kind === "audioinput")
                            .map((d, i) => (
                              <option key={d.deviceId || i} value={d.deviceId}>
                                {d.label || `Microphone ${i + 1}`}
                              </option>
                            ))}
                        </select>
                      </label>
                      {typeof HTMLMediaElement !== "undefined" &&
                        "setSinkId" in HTMLMediaElement.prototype && (
                          <label>
                            Output
                            <select
                              value={client.getOutput()}
                              onChange={(e) => void client.setOutput(e.target.value)}
                            >
                              <option value="">System default</option>
                              {devices
                                .filter((d) => d.kind === "audiooutput")
                                .map((d, i) => (
                                  <option key={d.deviceId || i} value={d.deviceId}>
                                    {d.label || `Speaker ${i + 1}`}
                                  </option>
                                ))}
                            </select>
                          </label>
                        )}
                      <div className="boundary-voice-rtp" aria-label="Audio stream activity">
                        <span className={`boundary-voice-rtp-item${localMicActive ? " is-active" : ""}`}>
                          <span className="boundary-voice-rtp-dot" aria-hidden="true" />
                          Local mic
                        </span>
                        <span className={`boundary-voice-rtp-item${outboundRtpActive ? " is-active" : ""}`}>
                          <span className="boundary-voice-rtp-dot" aria-hidden="true" />
                          Outbound RTP
                        </span>
                        <span className={`boundary-voice-rtp-item${inboundRtpActive ? " is-active" : ""}`}>
                          <span className="boundary-voice-rtp-dot" aria-hidden="true" />
                          Inbound RTP
                        </span>
                        {rttSummary && (
                          <span className="boundary-voice-rtp-item is-active">
                            <Radio size={11} aria-hidden="true" />
                            {rttSummary}
                          </span>
                        )}
                      </div>
                      {state?.diagnostics && (
                        <small>
                          {state.diagnostics}
                          {rttSummary ? ` · ${rttSummary}` : ""}
                        </small>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {state?.mode === "p2p" && state.diagnostics.includes("unreachable") && (
            <p role="status">{state.diagnostics}</p>
          )}
          {state?.error && (
            <p role="alert" className="boundary-voice-error">
              {state.error}
            </p>
          )}
        </section>
      )}

      {!open && state?.invite && !state?.playbackBlocked && (
        <button
          type="button"
          className="boundary-voice-notice"
          onClick={() => setOpen(true)}
        >
          Private call invitation
        </button>
      )}
    </div>
  );
}

export function VoiceControls() {
  return (
    <VoiceErrorBoundary>
      <VoiceControlsInner />
    </VoiceErrorBoundary>
  );
}
