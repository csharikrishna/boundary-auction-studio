export type AuctionSoundKind =
  | "bid"
  | "myBid"
  | "outbid"
  | "sold"
  | "unsold"
  | "tick"
  | "select"
  | "welcome"
  | "auctionStart"
  | "auctionEnd"
  | "newLot"
  | "trade"
  | "tradeAlert"
  | "counterOffer"
  | "swapCompleted"
  | "set";

let audioCtx: AudioContext | null = null;
let unlockListenersAttached = false;
let lastBidSoundMs = 0;
let lastTickSoundMs = 0;
let lastTradeAlertMs=0;
const stateListeners = new Set<(ready: boolean) => void>();

function notifyAudioState() {
  const ready = isAudioUnlocked();
  for (const cb of stateListeners) cb(ready);
}

export function isAudioUnlocked(): boolean {
  return Boolean(audioCtx && audioCtx.state === "running");
}

export function subscribeAudioState(cb: (ready: boolean) => void): () => void {
  stateListeners.add(cb);
  cb(isAudioUnlocked());
  return () => {
    stateListeners.delete(cb);
  };
}

function getAudioCtor(): (typeof AudioContext) | null {
  if (typeof window === "undefined") return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

function getCtx(): AudioContext | null {
  const Ctor = getAudioCtor();
  if (!Ctor) return null;
  if (!audioCtx) {
    audioCtx = new Ctor();
    audioCtx.onstatechange = () => {
      notifyAudioState();
    };
  }
  return audioCtx;
}

function warmUpSilentPulse(ctx: AudioContext) {
  try {
    const buffer = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.onended=()=>src.disconnect();
    src.start(0);
  } catch {
    /* ignore */
  }
}

export function unlockAuctionAudio(): void {
  const ctx = getCtx();
  if (!ctx) return;
  warmUpSilentPulse(ctx);
  if (ctx.state === "suspended") {
    void ctx
      .resume()
      .then(() => {
        if (ctx.state === "running") {
          notifyAudioState();
        }
      })
      .catch(() => {});
  } else if (ctx.state === "running") {
    notifyAudioState();
  }
}

export function attachAudioUnlockListeners(): () => void {
  if (typeof window === "undefined" || unlockListenersAttached) return () => {};
  unlockListenersAttached = true;

  const events = ["pointerdown", "touchstart", "click", "keydown"] as const;
  const detach = () => {
    for (const ev of events) window.removeEventListener(ev, handler);
    unlockListenersAttached = false;
  };
  const handler = () => {
    unlockAuctionAudio();
    if (audioCtx?.state === "running") {
      detach();
      return;
    }
    void audioCtx?.resume().then(() => {
      if (audioCtx?.state === "running") {
            notifyAudioState();
        detach();
      }
    }).catch(() => {});
  };

  for (const ev of events) window.addEventListener(ev, handler, { passive: true });

  return detach;
}

function scheduleTone(
  ctx: AudioContext,
  opts: {
    startAt: number;
    duration: number;
    freqStart: number;
    freqEnd?: number;
    type?: OscillatorType;
    peakGain: number;
    filterHz?: number;
  },
) {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = opts.type || "sine";
  osc.frequency.setValueAtTime(opts.freqStart, opts.startAt);
  if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
    osc.frequency.exponentialRampToValueAtTime(opts.freqEnd, opts.startAt + opts.duration);
  }

  filter.type = "lowpass";
  filter.frequency.setValueAtTime(opts.filterHz || 2400, opts.startAt);

  // Soft 6ms fade-in prevents click artifacts on start
  gain.gain.setValueAtTime(0.0001, opts.startAt);
  gain.gain.linearRampToValueAtTime(opts.peakGain, opts.startAt + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, opts.startAt + opts.duration);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  osc.onended=()=>{osc.disconnect();filter.disconnect();gain.disconnect();};
  osc.start(opts.startAt);
  osc.stop(opts.startAt + opts.duration + 0.015);
}

function scheduleWoodTap(ctx: AudioContext, startAt: number, pitchHz: number, peakGain: number) {
  // Subtle gavel / paddle wood-knock: fast pitch drop through bandpass-like lowpass
  scheduleTone(ctx, {
    startAt,
    duration: 0.065,
    freqStart: pitchHz,
    freqEnd: pitchHz * 0.48,
    type: "triangle",
    peakGain,
    filterHz: 1400,
  });
}

function playWithRunningCtx(ctx: AudioContext, kind: AuctionSoundKind) {
  const now = ctx.currentTime;
  if (
    kind === "welcome" ||
    kind === "auctionStart" ||
    kind === "auctionEnd" ||
    kind === "newLot" ||
    kind === "trade" ||
    kind === "tradeAlert" ||
    kind === "counterOffer" ||
    kind === "swapCompleted" ||
    kind === "set"
  ) {
    if (kind === "tradeAlert" || kind === "counterOffer") {
      const ms = Date.now();
      if (ms - lastTradeAlertMs < 500) return;
      lastTradeAlertMs = ms;
    }
    const notes =
      kind === "auctionStart"
        ? [392, 493.88, 587.33, 783.99]
        : kind === "auctionEnd"
          ? [523.25, 659.25, 783.99, 1046.5]
          : kind === "newLot"
            ? [587.33, 740]
            : kind === "swapCompleted"
              ? [440, 554.37, 659.25, 880]
              : kind === "counterOffer"
                ? [587.33, 523.25, 659.25]
                : kind === "trade"
                  ? [440, 554, 660]
                  : kind === "tradeAlert"
                    ? [660, 880]
                    : kind === "set"
                      ? [392, 523]
                      : [392, 494, 587];
    notes.forEach((freq, i) =>
      scheduleTone(ctx, { startAt: now + i * 0.07, duration: 0.17, freqStart: freq, peakGain: 0.035, type: "sine" }),
    );
    return;
  }

  if (kind === "outbid") {
    const ms = Date.now();
    if (ms - lastBidSoundMs < 140) return;
    lastBidSoundMs = ms;
    scheduleWoodTap(ctx, now, 380, 0.045);
    scheduleTone(ctx, {
      startAt: now + 0.02,
      duration: 0.14,
      freqStart: 523.25,
      freqEnd: 392,
      type: "triangle",
      peakGain: 0.04,
      filterHz: 1600,
    });
    return;
  }

  if (kind === "select") {
    scheduleTone(ctx, {
      startAt: now,
      duration: 0.032,
      freqStart: 540,
      freqEnd: 680,
      type: "sine",
      peakGain: 0.025,
      filterHz: 1800,
    });
    return;
  }

  if (kind === "tick") {
    const ms = Date.now();
    if (ms - lastTickSoundMs < 700) return;
    lastTickSoundMs = ms;
    scheduleWoodTap(ctx, now, 880, 0.022);
    return;
  }

  if (kind === "bid" || kind === "myBid") {
    const ms = Date.now();
    if (kind === "bid" && ms - lastBidSoundMs < 110) return;
    lastBidSoundMs = ms;

    if (kind === "myBid") {
      // Crisp paddle raise double-harmonic confirm
      scheduleWoodTap(ctx, now, 620, 0.05);
      scheduleTone(ctx, {
        startAt: now + 0.015,
        duration: 0.13,
        freqStart: 784,
        freqEnd: 987.77,
        type: "sine",
        peakGain: 0.055,
        filterHz: 2600,
      });
    } else {
      // Subtle marimba / wooden paddle tick
      scheduleWoodTap(ctx, now, 520, 0.038);
      scheduleTone(ctx, {
        startAt: now,
        duration: 0.095,
        freqStart: 659.25,
        freqEnd: 740,
        type: "sine",
        peakGain: 0.038,
        filterHz: 2200,
      });
    }
    return;
  }

  if (kind === "sold") {
    // Classic Auctioneer double gavel tap + warm celebration triad
    scheduleWoodTap(ctx, now, 420, 0.075);
    scheduleWoodTap(ctx, now + 0.11, 460, 0.09);
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      scheduleTone(ctx, {
        startAt: now + 0.14 + idx * 0.045,
        duration: 0.34,
        freqStart: freq,
        type: "sine",
        peakGain: 0.05,
        filterHz: 2400,
      });
    });
    return;
  }

  // "unsold": muted soft gavel single tap + gentle low settling tone
  scheduleWoodTap(ctx, now, 280, 0.06);
  scheduleTone(ctx, {
    startAt: now + 0.04,
    duration: 0.24,
    freqStart: 293.66,
    freqEnd: 196,
    type: "sine",
    peakGain: 0.05,
    filterHz: 900,
  });
}

export function playAuctionSound(kind: AuctionSoundKind, muted: boolean): void {
  if (muted || (typeof document!=="undefined"&&document.visibilityState==="hidden")) return;
  const ctx = getCtx();
  if (!ctx) return;

  if (ctx.state === "running") {
    playWithRunningCtx(ctx, kind);
    return;
  }

  // Only attempt resume for user-initiated navigation or bidding gestures.
  if (kind === "myBid" || kind === "select") {
    void ctx
      .resume()
      .then(() => {
        if (ctx.state === "running") {
          playWithRunningCtx(ctx, kind);
        }
      })
      .catch(() => {});
  }
}
