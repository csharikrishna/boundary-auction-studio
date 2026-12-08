"use client";

import { useEffect, useState } from "react";
import { Gavel, SkipForward } from "lucide-react";
import { api } from "../../lib/api";
import { formatMoney } from "../../lib/teams";
import type { Player } from "../../lib/types";
import { TeamLogo } from "./TeamLogo";

interface LotResultBannerProps {
  status: "sold" | "unsold";
  player: Player;
  currentBidLakh: number;
  leadingMeta: { code: string; fullName: string; shortName: string; color: string } | null;
  nextUpPlayer: Player | null;
  winnerLabel?:string;
  readyAdvanceAt?: number | null;
  autoAdvanceSeconds?: number;
  clockOffsetMs: number;
  isHost: boolean;
  busy: boolean;
  roomId: string;
  emitWsOrRest: (eventName: string, payload: Record<string, unknown>, restFallback: () => Promise<any>) => Promise<boolean>;
}

export function LotResultBanner({
  status,
  player,
  currentBidLakh,
  leadingMeta,
  nextUpPlayer,
  winnerLabel,
  readyAdvanceAt,
  autoAdvanceSeconds = 3,
  clockOffsetMs,
  isHost,
  busy,
  roomId,
  emitWsOrRest,
}: LotResultBannerProps) {
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    readyAdvanceAt ? Math.max(0, readyAdvanceAt - (Date.now() + clockOffsetMs)) : 0,
  );

  useEffect(() => {
    if (!readyAdvanceAt) {
      setRemainingMs(0);
      return;
    }
    const update = () => {
      setRemainingMs(Math.max(0, readyAdvanceAt - (Date.now() + clockOffsetMs)));
    };
    update();
    const timer = window.setInterval(update, 80);
    return () => window.clearInterval(timer);
  }, [readyAdvanceAt, clockOffsetMs]);

  const totalAutoMs = Math.max(1000, (autoAdvanceSeconds || 3) * 1000);
  const progressPct = readyAdvanceAt ? Math.min(100, Math.max(0, (remainingMs / totalAutoMs) * 100)) : 0;
  const remainingSec = Math.ceil(remainingMs / 1000);

  return (
    <div
      className={`stage-result-banner ${status}`}
      key={`result-${player.id}-${status}`}
      style={{ "--winner-color": leadingMeta?.color || "var(--accent)" } as React.CSSProperties}
    >
      {status === "sold" && (
        <div className="sold-burst-particles" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
      )}

      <div className="result-stamp-badge">
        {status === "sold" ? <Gavel size={16} /> : null}
        <h2>{status === "sold" ? "SOLD!" : "UNSOLD"}</h2>
      </div>

      {status === "sold" && leadingMeta ? (
        <div className="result-winner-pill">
          <TeamLogo code={leadingMeta.code} size="xs" rounded="circle" />
          <span>
            <b>{player.name}</b> joins <b>{winnerLabel??leadingMeta.shortName}</b> for{" "}
            <strong>{formatMoney(currentBidLakh)}</strong>
          </span>
        </div>
      ) : (
        <p>{player.name} received no bids</p>
      )}

      {readyAdvanceAt && remainingMs > 0 ? (
        <div className="result-auto-advance" aria-live="polite">
          <small>
            Next player ({nextUpPlayer ? nextUpPlayer.name : "Final Summary"}) in <b>{remainingSec}s</b>...
          </small>
          <div className="result-advance-track">
            <span style={{ width: `${progressPct.toFixed(1)}%` }} />
          </div>
        </div>
      ) : null}

      {nextUpPlayer && (
        <div className="result-next-player-box">
          <small>NEXT PLAYER UP</small>
          <strong>{nextUpPlayer.name}</strong>
          <span>
            {nextUpPlayer.specialization || nextUpPlayer.role} · {nextUpPlayer.country} · Base{" "}
            {formatMoney(nextUpPlayer.basePrice)}
          </span>
        </div>
      )}

      {isHost && (
        <button
          type="button"
          className="secondary-button"
          disabled={busy}
          onClick={() => void emitWsOrRest("room:next", { roomId }, () => api.next(roomId))}
        >
          <SkipForward size={14} /> {readyAdvanceAt ? "Skip Wait · Next Now" : "Next Player Now"}
        </button>
      )}
    </div>
  );
}
