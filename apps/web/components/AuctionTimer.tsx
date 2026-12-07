"use client";

import { useEffect, useRef, useState } from "react";
import { playAuctionSound } from "../lib/sound";

export function useClockCountdown(
  deadlineAt: number | undefined,
  totalSeconds: number,
  paused: boolean | undefined,
  pausedRemainingMs: number | null | undefined,
  active: boolean,
  clockOffsetMs: number,
) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active || paused) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [active, paused, deadlineAt]);

  const totalMs = Math.max(1000, totalSeconds * 1000);
  const remainingMs = paused
    ? (pausedRemainingMs ?? totalMs)
    : active && deadlineAt
      ? Math.max(0, deadlineAt - (now + clockOffsetMs))
      : 0;
  const secondsLeft = Math.ceil(remainingMs / 1000);
  const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
  const urgency = secondsLeft <= 3 ? "critical" : secondsLeft <= 5 ? "warn" : "normal";

  return { secondsLeft, pct, urgency };
}

export function AuctionTimerBar({
  deadlineAt,
  totalSeconds,
  paused,
  pausedRemainingMs,
  active,
  clockOffsetMs,
}: {
  deadlineAt: number | undefined;
  totalSeconds: number;
  paused?: boolean;
  pausedRemainingMs?: number | null;
  active: boolean;
  clockOffsetMs: number;
}) {
  const { pct, urgency } = useClockCountdown(deadlineAt, totalSeconds, paused, pausedRemainingMs, active, clockOffsetMs);
  return (
    <div className={`stage-timer-track ${urgency}`}>
      <span style={{ width: `${active ? pct : 0}%` }} />
    </div>
  );
}

export function AuctionTimerBox({
  deadlineAt,
  totalSeconds,
  paused,
  pausedRemainingMs,
  active,
  clockOffsetMs,
}: {
  deadlineAt: number | undefined;
  totalSeconds: number;
  paused?: boolean;
  pausedRemainingMs?: number | null;
  active: boolean;
  clockOffsetMs: number;
}) {
  const { secondsLeft, urgency } = useClockCountdown(deadlineAt, totalSeconds, paused, pausedRemainingMs, active, clockOffsetMs);
  return (
    <div className={`stage-timer-box ${urgency}`}>
      <strong>{paused ? "II" : String(secondsLeft).padStart(2, "0")}</strong>
      <small>{paused ? "PAUSED" : "SEC"}</small>
    </div>
  );
}

export function AuctionTimerPill({
  deadlineAt,
  totalSeconds,
  paused,
  pausedRemainingMs,
  active,
  clockOffsetMs,
}: {
  deadlineAt: number | undefined;
  totalSeconds: number;
  paused?: boolean;
  pausedRemainingMs?: number | null;
  active: boolean;
  clockOffsetMs: number;
}) {
  const { secondsLeft, urgency } = useClockCountdown(deadlineAt, totalSeconds, paused, pausedRemainingMs, active, clockOffsetMs);
  return (
    <span className={`mobile-timer-pill ${urgency}`}>
      {paused ? "PAUSED" : `${String(secondsLeft).padStart(2, "0")}s`}
    </span>
  );
}

export function AuctionTimerCircle({
  deadlineAt,
  totalSeconds,
  paused,
  pausedRemainingMs,
  active,
  clockOffsetMs,
  muted = true,
}: {
  deadlineAt: number | undefined;
  totalSeconds: number;
  paused?: boolean;
  pausedRemainingMs?: number | null;
  active: boolean;
  clockOffsetMs: number;
  muted?: boolean;
}) {
  const { secondsLeft, pct, urgency } = useClockCountdown(
    deadlineAt,
    totalSeconds,
    paused,
    pausedRemainingMs,
    active,
    clockOffsetMs,
  );
  const lastTickRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active || paused || muted) {
      lastTickRef.current = null;
      return;
    }
    if (secondsLeft >= 1 && secondsLeft <= 3 && lastTickRef.current !== secondsLeft) {
      lastTickRef.current = secondsLeft;
      playAuctionSound("tick", false);
    }
  }, [active, paused, muted, secondsLeft]);

  const radius = 28;
  const circumference = 2 * Math.PI * radius;
  const strokeOffset = circumference * (1 - (active ? pct / 100 : 0));

  return (
    <div className={`stage-timer-circle ${urgency}`} aria-label={paused ? "Timer paused" : `${secondsLeft} seconds left`}>
      <svg viewBox="0 0 68 68" className="timer-ring-svg">
        <circle className="timer-ring-track" cx="34" cy="34" r={radius} />
        <circle
          className="timer-ring-progress"
          cx="34"
          cy="34"
          r={radius}
          strokeDasharray={circumference}
          strokeDashoffset={strokeOffset}
        />
      </svg>
      <div className="timer-ring-label">
        <strong>{paused ? "II" : secondsLeft}</strong>
        {!paused && <small>s</small>}
      </div>
    </div>
  );
}
