"use client";

import type { CSSProperties } from "react";
import { Camera, ChevronRight, Clock, Flag, Gavel, List, Pause, Play, SkipForward } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { api } from "../../lib/api";
import { formatMoney } from "../../lib/teams";
import { AuctionTimerCircle } from "../AuctionTimer";
import FranchiseRing from "../FranchiseRing";
import PlayerPortrait from "../PlayerPortrait";
import { LotResultBanner } from "./LotResultBanner";
import { PlayerAvatar } from "./PlayerAvatar";

export function MobileStageCard({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    auction,
    activePlayer,
    nextUpPlayer,
    myTeam,
    maxSafeBidLakh,
    liveStats,
    leadingMeta,
    isHost,
    isLeadingBid,
    bidBlockReason,
    busy,
    handleBid,
    nextBidLakh,
    incrementLabel,
    openFullPool,
    setInsightTeamCode,
    setDossierPlayer,
    setMediaModalQuery,
    emitWsOrRest,
    normalizedRoomId,
    clockOffsetMs,
    muted,
  } = ctrl;

  if (!room || !auction || !activePlayer) return null;

  return (
    <div className="arena-main-col">
      <section
        className="arena-card stage-card arena-stage-spotlight"
        style={{ "--stage-glow": leadingMeta?.color || "var(--forest)" } as CSSProperties}
      >
        <div className="broadcast-strip">
          <div className="broadcast-strip-left">
            <span>
              LOT #{room.currentPlayerIndex + 1} / {room.queueLength}
            </span>
            <span>·</span>
            <span>{activePlayer.set}</span>
          </div>
          <div className="broadcast-strip-right">
            {typeof activePlayer.lastLoScore === "number" && (
              <button
                type="button"
                className="lo-score-pill"
                onClick={() => setDossierPlayer(activePlayer)}
                title="Tap for full player dossier & Excel auction record"
              >
                LO <b>{activePlayer.lastLoScore}</b>
              </button>
            )}
            <span className="lot-bids-badge">
              {auction.bidCount} {auction.bidCount === 1 ? "bid" : "bids"}
            </span>
            {isHost && (
              <button
                type="button"
                className="stage-photo-edit-btn"
                onClick={() => setMediaModalQuery(activePlayer.name)}
                title="Select scraped candidate or upload custom portrait"
              >
                <Camera size={12} /> <span>Photo</span>
              </button>
            )}
          </div>
        </div>

        {auction.status === "active" ? (
          <>
            <div className="stage-player-row" key={activePlayer.id}>
              <PlayerPortrait
                key={`${activePlayer.id}:${activePlayer.primaryImage?.url || ""}`}
                playerId={activePlayer.id}
                playerName={activePlayer.name}
                role={activePlayer.role}
                primaryImage={activePlayer.primaryImage}
              />
              <div className="stage-player-info">
                <div className="stage-tags">
                  <span className="role-pill">{activePlayer.role.toUpperCase()}</span>
                  {activePlayer.specialization && (
                    <span className="spec-pill">{activePlayer.specialization}</span>
                  )}
                  {activePlayer.isOverseas && <span className="os-pill">OVERSEAS</span>}
                  <span className="country-pill">{activePlayer.country}</span>
                </div>
                <h1>{activePlayer.name}</h1>
                <div className="stage-classification-row">
                  {activePlayer.battingStyle && (
                    <span>
                      Bat <b>{activePlayer.battingStyle}</b>
                    </span>
                  )}
                  {activePlayer.bowlingStyle && (
                    <span>
                      Bowl <b>{activePlayer.bowlingStyle}</b>
                    </span>
                  )}
                </div>
                <div className="stage-lo-history">
                  <span>{activePlayer.isCapped ? "Capped" : "Uncapped"}</span>
                  {typeof activePlayer.stats?.matches === "number" && (
                    <span>· {activePlayer.stats.matches} IPL Matches</span>
                  )}
                  <span>· Base {formatMoney(activePlayer.basePrice)}</span>
                </div>
              </div>
            </div>

            <div className="stage-bid-hero" key={auction.bidCount}>
              <div className="stage-bid-hero-left">
                <small>{auction.highestTeamCode ? "Current Bid" : "Opening Price"}</small>
                <strong>{formatMoney(auction.currentBidLakh)}</strong>
                {leadingMeta ? (
                  <span className="leading-team-badge" style={{ background: leadingMeta.color }}>
                    {leadingMeta.code}{ctrl.teamLookup.get(leadingMeta.code)?.ownerName?` (${ctrl.teamLookup.get(leadingMeta.code)?.ownerName})`:""}
                  </span>
                ) : (
                  <span className="no-bid-tag hero-wait">Awaiting opening paddle</span>
                )}
              </div>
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

            <div className="stage-telemetry-footer">
              <span>
                {activePlayer.isCapped ? "Capped" : "Uncapped"} · Base {formatMoney(activePlayer.basePrice)}
              </span>
              {myTeam && (
                <span>
                  {myTeam.code} Safe Max {formatMoney(maxSafeBidLakh)}
                </span>
              )}
            </div>

            <div className="stage-action-row desktop-only-action">
              <button
                type="button"
                className={`bid-primary-btn ${isLeadingBid ? "is-leading" : auction.highestTeamCode ? "increment" : "opening"}`}
                disabled={Boolean(bidBlockReason) || busy}
                onClick={handleBid}
              >
                <Gavel size={16} />
                {bidBlockReason ? (
                  <span>{bidBlockReason}</span>
                ) : (
                  <span>
                    Raise Paddle · {formatMoney(nextBidLakh)} {incrementLabel} <kbd className="bid-kbd">SPACE</kbd>
                  </span>
                )}
              </button>

              <button
                type="button"
                className="arena-icon-btn queue-toggle-btn"
                onClick={() => openFullPool("pending")}
                title="Open full pending & category player list"
                aria-label="Open full pending player list"
              >
                <List size={18} />
              </button>
            </div>

            {nextUpPlayer && (
              <button
                type="button"
                className="stage-next-up"
                onClick={() => openFullPool("pending")}
                title="Tap to inspect all pending & role-filtered players"
              >
                <div className="next-up-lead">
                  <Clock size={14} className="next-up-clock" />
                  <div>
                    <strong>Next Up</strong>
                    <small>Pending ({liveStats.remainingCount})</small>
                  </div>
                </div>
                <div className="next-up-player">
                  <PlayerAvatar
                    playerName={nextUpPlayer.name}
                    imageUrl={nextUpPlayer.primaryImage?.url}
                    className="next-up-avatar"
                    fallbackClassName="next-up-initials"
                  />
                  <div className="next-up-copy">
                    <strong>{nextUpPlayer.name}</strong>
                    <small>
                      {nextUpPlayer.set} · {nextUpPlayer.specialization || nextUpPlayer.role} · Base {formatMoney(nextUpPlayer.basePrice)}
                    </small>
                  </div>
                </div>
                <ChevronRight size={16} className="next-up-chev" />
              </button>
            )}
          </>
        ) : (
          <LotResultBanner
            status={auction.status === "sold" ? "sold" : "unsold"}
            player={activePlayer}
            currentBidLakh={auction.currentBidLakh}
            leadingMeta={leadingMeta}
          winnerLabel={leadingMeta?`${leadingMeta.code}${ctrl.teamLookup.get(leadingMeta.code)?.ownerName?` (${ctrl.teamLookup.get(leadingMeta.code)?.ownerName})`:""}`:undefined}
            nextUpPlayer={nextUpPlayer}
            readyAdvanceAt={room.readyAdvanceAt}
            autoAdvanceSeconds={room.settings.autoAdvanceSeconds}
            clockOffsetMs={ctrl.clockOffsetMs}
            isHost={isHost}
            busy={busy}
            roomId={normalizedRoomId}
            emitWsOrRest={emitWsOrRest}
          />
        )}

        {isHost && (
          <details className="host-bar mobile-host-details">
            <summary>Auctioneer controls</summary>
            <div className="host-bar-btns">
              {room.status === "active" && (
                <>
                  <button
                    type="button"
                    className="host-btn"
                    disabled={busy}
                    onClick={() =>
                      void emitWsOrRest(
                        room.paused ? "room:resume" : "room:pause",
                        { roomId: normalizedRoomId },
                        () => (room.paused ? api.resume(normalizedRoomId) : api.pause(normalizedRoomId)),
                      )
                    }
                  >
                    {room.paused ? (
                      <>
                        <Play size={12} /> Resume
                      </>
                    ) : (
                      <>
                        <Pause size={12} /> Pause
                      </>
                    )}
                  </button>
                  {auction.bidCount === 0 && (
                    <button
                      type="button"
                      className="host-btn"
                      disabled={busy}
                      onClick={() => void emitWsOrRest("room:skip", { roomId: normalizedRoomId }, () => api.skip(normalizedRoomId))}
                    >
                      <SkipForward size={12} /> Skip
                    </button>
                  )}
                </>
              )}
              {room.status === "ready" && (
                <button
                  type="button"
                  className="host-btn"
                  disabled={busy}
                  onClick={() => void emitWsOrRest("room:next", { roomId: normalizedRoomId }, () => api.next(normalizedRoomId))}
                >
                  <SkipForward size={12} /> Next
                </button>
              )}
              <button type="button" className="host-btn" onClick={() => setMediaModalQuery(activePlayer.name)}>
                <Camera size={12} /> Upload / Pick Photo
              </button>
              <button
                type="button"
                className="host-btn danger"
                disabled={busy}
                onClick={() => { if (window.confirm("End this auction and finalize the franchise rankings?")) void emitWsOrRest("room:end", { roomId: normalizedRoomId }, () => api.endAuction(normalizedRoomId)); }}
              >
                <Flag size={12} /> End Auction &amp; Rank
              </button>
            </div>
          </details>
        )}
      </section>

      <FranchiseRing
        teams={room.teams}
        highestTeamCode={auction.highestTeamCode}
        activityCodes={room.events.filter(e=>e.teamCode&&(e.type==="BID_PLACED"||e.type==="PLAYER_SOLD")).map(e=>e.teamCode!)}
        myTeamCode={myTeam?.code}
        onSelectTeam={(code) => setInsightTeamCode(code)}
      />
    </div>
  );
}
