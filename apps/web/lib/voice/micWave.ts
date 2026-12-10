"use client";

let sharedCtx: AudioContext | null = null;
let activeListeners = 0;
let closePending = false;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === "undefined" || typeof AudioContext === "undefined") return null;
  closePending = false;
  if (!sharedCtx || sharedCtx.state === "closed") {
    sharedCtx = new AudioContext();
  }
  return sharedCtx;
}

export async function resumeVoiceAudioContext(): Promise<boolean> {
  const ctx = getSharedAudioContext();
  if (!ctx) return false;
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
  }
  return ctx.state === "running";
}

export function getVoiceAudioContextCount(): number {
  return sharedCtx && sharedCtx.state !== "closed" ? 1 : 0;
}

export function closeVoiceAudioContext(): void {
  closePending = true;
  if (!sharedCtx || activeListeners > 0) return;
  const ctx = sharedCtx;
  sharedCtx = null;
  closePending = false;
  if (ctx.state !== "closed") {
    void ctx.close().catch(() => undefined);
  }
}

/**
 * Subscribe to 4-band microphone frequency levels using a single shared AudioContext.
 * Reuses the context across rapid mic toggles, cancels animation frames on cleanup,
 * and suspends the context when no active listeners remain.
 */
export function subscribeMicWave(
  stream: MediaStream | null,
  onLevels: (levels: readonly [number, number, number, number]) => void,
): () => void {
  if (!stream) {
    onLevels([0, 0, 0, 0]);
    return () => undefined;
  }
  const ctx = getSharedAudioContext();
  if (!ctx) {
    onLevels([0, 0, 0, 0]);
    return () => undefined;
  }

  let closed = false;
  let raf = 0;
  let source: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  let silence: GainNode | null = null;

  activeListeners++;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => undefined);
  }

  try {
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.55;
    silence = ctx.createGain();
    silence.gain.value = 0;
    source.connect(analyser);
    analyser.connect(silence);
    silence.connect(ctx.destination);

    const freq = new Uint8Array(analyser.frequencyBinCount);
    const bins = [2, 4, 7, 11] as const;
    let last = 0;

    const tick = (now: number) => {
      if (closed || !analyser) return;
      raf = requestAnimationFrame(tick);
      if (now - last < 55 || document.hidden) return;
      last = now;
      analyser.getByteFrequencyData(freq);
      const next: [number, number, number, number] = [
        Math.min(1, ((freq[bins[0]] || 0) / 255) * 1.8),
        Math.min(1, ((freq[bins[1]] || 0) / 255) * 1.8),
        Math.min(1, ((freq[bins[2]] || 0) / 255) * 1.8),
        Math.min(1, ((freq[bins[3]] || 0) / 255) * 1.8),
      ];
      onLevels(next);
    };
    raf = requestAnimationFrame(tick);
  } catch {
    onLevels([0, 0, 0, 0]);
  }

  return () => {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    try {
      source?.disconnect();
    } catch { /* ignore */ }
    try {
      analyser?.disconnect();
    } catch { /* ignore */ }
    try {
      silence?.disconnect();
    } catch { /* ignore */ }
    activeListeners = Math.max(0, activeListeners - 1);
    if (activeListeners === 0 && sharedCtx) {
      if (closePending) {
        const current = sharedCtx;
        sharedCtx = null;
        closePending = false;
        if (current.state !== "closed") {
          void current.close().catch(() => undefined);
        }
      } else if (sharedCtx.state === "running") {
        void sharedCtx.suspend().catch(() => undefined);
      }
    }
    onLevels([0, 0, 0, 0]);
  };
}
