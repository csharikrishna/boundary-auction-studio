"use client";

import { memo, useRef, useState, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatMoney, getTeamMeta } from "../lib/teams";
import type { Franchise } from "../lib/types";

const FranchiseRing = memo(function FranchiseRing({
  teams,
  highestTeamCode,
  activityCodes=[],
  myTeamCode,
  onSelectTeam,
}: {
  teams: Franchise[];
  highestTeamCode: string | null | undefined;
  activityCodes?:string[];
  myTeamCode: string | null | undefined;
  onSelectTeam?: (teamCode: string) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [heldOrder,setHeldOrder]=useState<string[]|null>(null);
  const ranked=[...new Set([...activityCodes,...teams.map(t=>t.code)])];
  const order=heldOrder??ranked;
  const ordered=[...teams].sort((a,b)=>order.indexOf(a.code)-order.indexOf(b.code));
  const release=()=>setHeldOrder(null);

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
          <small>Recently active first · tap a team for details</small>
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

      <div ref={scrollerRef} className="war-room-pods" onPointerDown={()=>setHeldOrder(ranked)} onPointerUp={release} onPointerCancel={release} onFocusCapture={()=>setHeldOrder(ranked)} onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget))release();}} onScroll={()=>{if(scrollerRef.current&&scrollerRef.current.scrollLeft>8)setHeldOrder(prev=>prev??ranked);else release();}}>
        {ordered.map((team) => {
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
