"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { ChevronRight, List, Share2 } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { getPlayerSubline } from "../../lib/squadUtils";
import { formatMoney, teamManagerLabel } from "../../lib/teams";
import { ActivityChatPanel } from "./ActivityChatPanel";
import { AuctionTimerPill } from "../AuctionTimer";
import { OrbitalTableStage } from "./OrbitalTableStage";
import { PlayerAvatar } from "./PlayerAvatar";
import { RoomHeader } from "./RoomHeader";
import { TeamInspectorPanel } from "./TeamInspectorPanel";
import { WaitingLobbySection } from "./WaitingLobbySection";
import { RoomChampionship } from "./ChampionshipSummary";

const PoolBrowserPanel = dynamic(() => import("./PoolBrowserPanel").then((m) => m.PoolBrowserPanel), { ssr: false });
const TradeDeskPanel = dynamic(() => import("./TradeDeskPanel").then((m) => m.TradeDeskPanel), { ssr: false });
const AuctionAnalyticsPanel = dynamic(() => import("./AuctionAnalyticsPanel").then((m) => m.AuctionAnalyticsPanel), { ssr: false });
const SquadsPanel = dynamic(() => import("./SquadsAndTeamsPanel").then((m) => m.SquadsPanel), { ssr: false });
const TeamsOverviewPanel = dynamic(() => import("./SquadsAndTeamsPanel").then((m) => m.TeamsOverviewPanel), { ssr: false });
const LeaderboardPanel = dynamic(() => import("./SquadsAndTeamsPanel").then((m) => m.LeaderboardPanel), { ssr: false });
const SettingsPanel = dynamic(() => import("./SquadsAndTeamsPanel").then((m) => m.SettingsPanel), { ssr: false });

export function DesktopArenaView({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    theme,
    desktopSection,
    setDesktopSection,
    auction,
    activePlayer,
    nextUpPlayer,
    liveStats,
    shareUrl,
    copyText,
    myParticipant,
  } = ctrl;

  if (!room) return null;

  const isLiveRunning = (room.status === "active" || room.status === "ready") && Boolean(auction && activePlayer);
  const stackUpcoming = (room.upcomingPlayers || []).slice(0, 3);
  const extraUpcoming = Math.max(0, liveStats.remainingCount - stackUpcoming.length);

  return (
    <main className={`desk-arena-shell ${isLiveRunning&&desktopSection==="live"?"desk-live-fit":""}`} data-theme={theme}>
      <RoomHeader ctrl={ctrl} variant="desktop" />

      {desktopSection !== "live" && isLiveRunning && auction && activePlayer && (
        <section className="desk-live-ticker" aria-label="Live lot while browsing">
          <span className="desk-ticker-live">{room.paused ? "PAUSED" : auction.status === "active" ? "LIVE LOT" : "LOT RESULT"}</span>
          <PlayerAvatar playerName={activePlayer.name} imageUrl={activePlayer.primaryImage?.url} className="desk-next-avatar" decorative />
          <div className="desk-ticker-player"><strong>{activePlayer.name}</strong><small>{getPlayerSubline(activePlayer)}</small></div>
          <div className="desk-ticker-price"><small>{auction.highestTeamCode ? "Current bid" : "Opening price"}</small><strong>{formatMoney(auction.currentBidLakh)}</strong></div>
          <span className="desk-ticker-leader">{auction.highestTeamCode ? `${teamManagerLabel(auction.highestTeamCode,ctrl.teamLookup.get(auction.highestTeamCode))} ${auction.status === "sold" ? "won" : "leading"}` : "Open floor"}</span>
          {auction.status === "active" && <AuctionTimerPill deadlineAt={auction.deadlineAt} totalSeconds={room.settings.bidTimerSeconds} paused={room.paused} pausedRemainingMs={room.pausedRemainingMs} active clockOffsetMs={ctrl.clockOffsetMs} />}
          <button className="secondary-button" type="button" onClick={() => setDesktopSection("live")}>Return to arena <ChevronRight size={14} /></button>
        </section>
      )}

      {(!myParticipant || room.status === "waiting") && (
        <div className={`desk-subview-wrap ${isLiveRunning&&room.teams.every(t=>t.ownerParticipantId)?"desk-spectator-wrap":""}`}>
          <WaitingLobbySection ctrl={ctrl} />
        </div>
      )}

      {room.status === "complete" && (
        <div className="desk-subview-wrap" style={{ paddingBottom: 0 }}>
          <section className="arena-card complete-banner">
            <div className="complete-banner-top">
              <div>
                <span className="section-kicker">
                  AUCTION COMPLETE · ROOM {room.roomId} · {room.teams.length} FRANCHISES
                </span>
                <h1>Final Franchise Rankings &amp; Squads</h1>
              </div>
              <div className="complete-actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => void copyText(shareUrl, "Shareable results link copied!")}
                >
                  <Share2 size={14} /> Share Results
                </button>
                <Link href="/" className="primary-cta">
                  Play Another Auction
                </Link>
              </div>
            </div>
          <RoomChampionship room={room} />
</section>
        </div>
      )}

      {desktopSection === "live" && isLiveRunning ? (
        <>
          <div className="desk-workspace">
            <OrbitalTableStage ctrl={ctrl} />
            <TeamInspectorPanel ctrl={ctrl} />
            <ActivityChatPanel ctrl={ctrl} variant="docked" />
          </div>

          <footer className="desk-footer-bar" aria-label="Upcoming lot and remaining pool footer">
            {nextUpPlayer ? (
              <button
                type="button"
                className="desk-next-btn"
                onClick={() => setDesktopSection("pool")}
                title="Open full pending players list"
              >
                <span className="desk-next-kicker">
                  Next Up <ChevronRight size={14} />
                </span>
                <PlayerAvatar
                  playerName={nextUpPlayer.name}
                  imageUrl={nextUpPlayer.primaryImage?.url}
                  className="desk-next-avatar"
                />
                <div className="desk-next-copy">
                  <strong>{nextUpPlayer.name}</strong>
                  <small>{nextUpPlayer.set} · {getPlayerSubline(nextUpPlayer)}</small>
                </div>
              </button>
            ) : (
              <span className="desk-next-kicker">Final Lot of Auction Pool</span>
            )}

            {nextUpPlayer && (
              <div className="desk-footer-base">Base: {formatMoney(nextUpPlayer.basePrice)}</div>
            )}

            <button
              type="button"
              className="desk-remaining-btn"
              onClick={() => setDesktopSection("pool")}
              title="Browse all pending, sold, and category-filtered players"
            >
              <List size={15} />
              <span>Remaining Players ({liveStats.remainingCount})</span>
              <ChevronRight size={14} />
              <span className="desk-avatar-stack" aria-hidden="true">
                {stackUpcoming.map((p) => (
                  <PlayerAvatar
                    key={p.id}
                    playerName={p.name}
                    imageUrl={p.primaryImage?.url}
                    className="desk-stack-img"
                    decorative
                  />
                ))}
                {extraUpcoming > 0 && <span className="desk-stack-more">+{extraUpcoming}</span>}
              </span>
            </button>
          </footer>
        </>
      ) : (
        room.status !== "waiting" && (
          <div className="desk-subview-wrap">
            {desktopSection === "pool" && <PoolBrowserPanel ctrl={ctrl} />}
            {desktopSection === "trades" && <TradeDeskPanel ctrl={ctrl} />}
            {desktopSection === "squads" && <SquadsPanel ctrl={ctrl} />}
            {desktopSection === "teams" && <TeamsOverviewPanel ctrl={ctrl} />}
            {desktopSection === "analytics" && <AuctionAnalyticsPanel ctrl={ctrl}/>}
            {desktopSection === "settings" && <SettingsPanel ctrl={ctrl} />}
            {desktopSection === "leaderboard" && <LeaderboardPanel ctrl={ctrl} />}
          </div>
        )
      )}
    </main>
  );
}
