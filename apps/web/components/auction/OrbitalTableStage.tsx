"use client";

import type { CSSProperties } from "react";
import { Camera, Gavel, MoreVertical } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { computeOrbitalSeatCoords } from "../../lib/orbitalLayout";
import { formatCompactMoney, formatMoney, getTeamMeta, teamManagerLabel } from "../../lib/teams";
import { AuctionTimerCircle } from "../AuctionTimer";
import PlayerPortrait from "../PlayerPortrait";
import { LotResultBanner } from "./LotResultBanner";
import { TeamLogo } from "./TeamLogo";
import { useVoiceSpeakingTeams } from "../voice/VoiceControls";

export function OrbitalTableStage({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    auction,
    activePlayer,
    myTeam,
    inspectedTeam,
    setInspectedTeamCode,
    leadingMeta,
    nextBidLakh,
    incrementLabel,
    bidBlockReason,
    busy,
    handleBid,
    isLeadingBid,
    isHost,
    normalizedRoomId,
    emitWsOrRest,
    setControlsOpen,
    setMediaModalQuery,
    setDossierPlayer,
    clockOffsetMs,
    nextUpPlayer,
    muted,
  } = ctrl;

  if (!room || !auction || !activePlayer) return null;

  const teams = room.teams;
  const myIndex = myTeam ? teams.findIndex((t) => t.code === myTeam.code) : -1;
  const ordered = myIndex > 0 ? [...teams.slice(myIndex), ...teams.slice(0, myIndex)] : teams;
  const seatCoords = computeOrbitalSeatCoords(ordered.length);
  const speakingTeams = useVoiceSpeakingTeams();

  return (
    <section className="orbital-arena-card" aria-label="360 Degree Elliptical Auction Arena">
      <div className="orbital-ring-halo" aria-hidden="true" />
      <div className="orbital-ring-inner" aria-hidden="true" />

      {ordered.map((team, idx) => {
        const seat = seatCoords[idx];
        const meta = getTeamMeta(team.code, team);
        const isMine = myTeam?.code === team.code;
        const isLeading = auction.highestTeamCode === team.code;
        const isInspected = inspectedTeam?.code === team.code;
        const isSpeaking = speakingTeams.has(team.code);

        return (
          <button
            key={team.code}
            type="button"
            className={`orbital-pod density-${seat.density} ${isMine ? "mine" : ""} ${isLeading ? "leading" : ""} ${isInspected ? "inspected" : ""} ${isSpeaking ? "voice-speaking" : ""}`}
            style={
              {
                left: `${seat.leftPct}%`,
                top: `${seat.topPct}%`,
                "--pod-color": meta.color,
              } as CSSProperties
            }
            onClick={() => setInspectedTeamCode(team.code)}
            title={`${meta.fullName} (${team.code}) · ${team.ownerName||"Unclaimed"} — Click to inspect squad`}
          >
            <span className="orbital-desk-chairs" aria-hidden="true">
              <i />
              <i />
            </span>
            <div className="orbital-pod-row">
              <TeamLogo code={team.code} team={team} size="xs" rounded="circle" />
              <div className="orbital-pod-meta">
                <div className="orbital-pod-top">
                  <strong>{team.code}</strong>
                  {isLeading ? (
                    <span className={`orbital-pod-badge paddle ${isMine ? "is-mine-lead" : ""}`}>
                      {isMine ? "YOU · LEAD" : "LEADING"}
                    </span>
                  ) : isMine ? (
                    <span className="orbital-pod-badge">YOU</span>
                  ) : null}
                </div>
                {(team.ownerName||team.isAiControlled)&&<span className="orbital-pod-owner" title={team.ownerName??"AI manager"}>{team.ownerName??"AI"}</span>}
                <span className="orbital-pod-purse">
                  {seat.density === "normal" ? formatMoney(team.purseLakh) : formatCompactMoney(team.purseLakh)}
                </span>
                <span className="orbital-pod-count">
                  {team.squad.length}/{team.maxSquadSize}
                </span>
              </div>
            </div>
          </button>
        );
      })}

      <div className="orbital-center-disc">
        {auction.status === "active" ? (
          <>
            <div className="orbital-center-top" key={activePlayer.id}>
              <div className="orbital-portrait-wrap">
                <PlayerPortrait
                  key={`${activePlayer.id}:${activePlayer.primaryImage?.url || ""}`}
                  playerId={activePlayer.id}
                  playerName={activePlayer.name}
                  role={activePlayer.role}
                  primaryImage={activePlayer.primaryImage}
                />
              </div>

              <div className="orbital-player-info">
                <div className="orbital-lot-line">
                  <span className="orbital-lot-pill">
                    LOT #{room.currentPlayerIndex + 1}/{room.queueLength}
                  </span>
                  <span className="orbital-set-text" title={activePlayer.set}>{activePlayer.set}</span>
                  {typeof activePlayer.lastLoScore === "number" && (
                    <button
                      type="button"
                      className="lo-score-pill"
                      onClick={() => setDossierPlayer(activePlayer)}
                      title="Open player dossier"
                    >
                      LO <b>{activePlayer.lastLoScore}</b>
                    </button>
                  )}
                </div>

                <h1 className="orbital-player-name">
                  <button
                    type="button"
                    className="orbital-player-name-btn"
                    onClick={() => setDossierPlayer(activePlayer)}
                    title="Click for full player dossier & Excel record"
                  >
                    {activePlayer.name}
                  </button>
                </h1>

                <div className="orbital-pills-row">
                  <span className="role-pill">{activePlayer.role.toUpperCase()}</span>
                  {activePlayer.isOverseas && <span className="os-pill">OVERSEAS</span>}
                  <span className="country-pill">{activePlayer.country}</span>
                </div>

                <div className="orbital-spec-line">
                  {[activePlayer.battingStyle, activePlayer.bowlingStyle || activePlayer.specialization]
                    .filter(Boolean)
                    .join(" · ")}
                </div>

                <div className="orbital-price-meta">
                  <span>Base {formatMoney(activePlayer.basePrice)}</span>
                  {typeof activePlayer.stats?.matches === "number" && (
                    <span>· {activePlayer.stats.matches} IPL</span>
                  )}
                </div>
              </div>
            </div>

            <div className="orbital-bid-banner" key={`bid-${auction.bidCount}`}>
              <div className="orbital-bid-left">
                <small>{auction.highestTeamCode ? "Current Bid" : "Opening Price"}</small>
                <strong className="orbital-bid-value">{formatMoney(auction.currentBidLakh)}</strong>
              </div>

              {leadingMeta ? (
                <span className="orbital-leader-chip" style={{ borderColor: leadingMeta.color }}>
                  <TeamLogo code={leadingMeta.code} size="xs" rounded="circle" />
                  {teamManagerLabel(leadingMeta.code,ctrl.teamLookup.get(leadingMeta.code))}
                </span>
              ) : (
                <span className="orbital-leader-chip none">Open Floor</span>
              )}

              <AuctionTimerCircle
                deadlineAt={auction.deadlineAt}
                totalSeconds={room.settings.bidTimerSeconds}
                paused={room.paused}
                pausedRemainingMs={room.pausedRemainingMs}
                active={auction.status === "active"}
                clockOffsetMs={clockOffsetMs}
                muted={muted}
              />
            </div>

            <div className="orbital-cta-row">
              <button
                type="button"
                className={`orbital-paddle-btn ${isLeadingBid ? "leading" : ""}`}
                disabled={Boolean(bidBlockReason) || busy}
                onClick={handleBid}
              >
                <Gavel size={15} />
                <span>
                  {bidBlockReason
                    ? bidBlockReason
                    : `Raise Paddle · ${formatMoney(nextBidLakh)} ${incrementLabel}`}
                </span>
              </button>

              {isHost && (
                <button
                  type="button"
                  className="orbital-menu-btn"
                  onClick={() => setMediaModalQuery(activePlayer.name)}
                  title="Edit / upload player portrait"
                  aria-label="Edit player photo"
                >
                  <Camera size={15} />
                </button>
              )}

              <button
                type="button"
                className="orbital-menu-btn"
                onClick={() => setControlsOpen(true)}
                title="Room options & host controls"
                aria-label="Open controls"
              >
                <MoreVertical size={15} />
              </button>
            </div>
          </>
        ) : (
          <LotResultBanner
            status={auction.status === "sold" ? "sold" : "unsold"}
            player={activePlayer}
            currentBidLakh={auction.currentBidLakh}
            leadingMeta={leadingMeta}
          winnerLabel={leadingMeta?teamManagerLabel(leadingMeta.code,ctrl.teamLookup.get(leadingMeta.code)):undefined}
            nextUpPlayer={nextUpPlayer}
            readyAdvanceAt={room.readyAdvanceAt}
            autoAdvanceSeconds={room.settings.autoAdvanceSeconds}
            clockOffsetMs={clockOffsetMs}
            isHost={isHost}
            busy={busy}
            roomId={normalizedRoomId}
            emitWsOrRest={emitWsOrRest}
          />
        )}
      </div>
    </section>
  );
}
