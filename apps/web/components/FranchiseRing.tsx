"use client";

import { memo, useRef, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatMoney, getTeamMeta } from "../lib/teams";
import type { Franchise } from "../lib/types";

const FranchiseRing = memo(function FranchiseRing({
  teams,
  highestTeamCode,
  myTeamCode,
  onSelectTeam,
}: {
  teams: Franchise[];
  highestTeamCode: string | null | undefined;
  myTeamCode: string | null | undefined;
  onSelectTeam?: (teamCode: string) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  const nudgeScroll = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * 260, behavior: "smooth" });
  };

  return (
    <section className="war-room-ring" aria-label="Franchise bidding tables">
      <div className="war-room-ring-head">
        <div>
          <span>Franchise Tables ({teams.length})</span>
          <small>Tap any table for deep team insight</small>
        </div>
        <div className="war-ring-nav">
          <button type="button" className="ring-nav-btn" onClick={() => nudgeScroll(-1)} aria-label="Scroll teams left">
            <ChevronLeft size={14} />
          </button>
          <button type="button" className="ring-nav-btn" onClick={() => nudgeScroll(1)} aria-label="Scroll teams right">
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      <div ref={scrollerRef} className="war-room-pods">
        {teams.map((team) => {
          const meta = getTeamMeta(team.code, team);
          const isLeading = highestTeamCode === team.code;
          const isMine = myTeamCode === team.code;
          return (
            <button
              type="button"
              key={team.code}
              onClick={() => onSelectTeam?.(team.code)}
              className={`war-pod ${isLeading ? "leading" : ""} ${isMine ? "mine" : ""}`}
              style={{ "--team-color": meta.color } as CSSProperties}
              title={`Inspect ${meta.fullName} insights & squad`}
            >
              <div className="war-pod-led" />
              <div className="war-pod-top">
                <div className="war-pod-brand">
                  <span className="war-pod-avatar" style={{ background: meta.color }}>
                    {team.code.slice(0, 2)}
                  </span>
                  <strong className="war-pod-code">{team.code}</strong>
                </div>
                {isLeading ? (
                  <span className="war-pod-paddle">Leading</span>
                ) : isMine ? (
                  <span className="war-pod-you">You</span>
                ) : null}
              </div>
              <div className="war-pod-purse">{formatMoney(team.purseLakh)}</div>
              <div className="war-pod-sub">
                <span>{team.squad.length}/{team.maxSquadSize}</span>
                <span>·</span>
                <span>Spent {formatMoney(team.spentLakh)}</span>
              </div>
              <div className="war-pod-owner" title={team.ownerName || meta.fullName}>
                {team.ownerName || (team.isAiControlled ? "AI Manager" : "Open")}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
});

export default FranchiseRing;
