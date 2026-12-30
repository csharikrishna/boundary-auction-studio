"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowLeftRight, Award, Gavel, Globe, Layers, List, MessageSquare, Settings as SettingsIcon, Share2, SlidersHorizontal, TrendingUp, Trophy, Users, Wallet } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { formatMoney, teamManagerLabel } from "../../lib/teams";
import { ActivityChatPanel } from "./ActivityChatPanel";
import {AuctionTimerCircle} from "../AuctionTimer";
import { MobileStageCard } from "./MobileStageCard";
import { RoomHeader } from "./RoomHeader";
import { WaitingLobbySection } from "./WaitingLobbySection";
import { RoomChampionship } from "./ChampionshipSummary";

const PoolBrowserPanel = dynamic(() => import("./PoolBrowserPanel").then((m) => m.PoolBrowserPanel), { ssr: false });
const TradeDeskPanel = dynamic(() => import("./TradeDeskPanel").then((m) => m.TradeDeskPanel), { ssr: false });
const AuctionAnalyticsPanel = dynamic(() => import("./AuctionAnalyticsPanel").then((m) => m.AuctionAnalyticsPanel), { ssr: false });
const SquadsPanel = dynamic(() => import("./SquadsAndTeamsPanel").then((m) => m.SquadsPanel), { ssr: false });
const TeamsOverviewPanel = dynamic(() => import("./SquadsAndTeamsPanel").then((m) => m.TeamsOverviewPanel), { ssr: false });
const LeaderboardPanel = dynamic(() => import("./SquadsAndTeamsPanel").then((m) => m.LeaderboardPanel), { ssr: false });
const SettingsPanel = dynamic(() => import("./SquadsAndTeamsPanel").then((m) => m.SettingsPanel), { ssr: false });

export function MobileArenaView({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    theme,
    activeTab,
    setActiveTab,
    auction,
    activePlayer,
    myParticipant,
    myTeam,
    myOverseas,
    maxSafeBidLakh,
    liveStats,
    isLeadingBid,
    bidBlockReason,
    busy,
    handleBid,
    nextBidLakh,
    incrementLabel,
    showMobileDock,
    setControlsOpen,
    setInsightTeamCode,
    copyText,
    shareUrl,
  } = ctrl;

  if (!room) return null;
  const focusedTrade=activeTab==="trades"&&(room.status==="active"||room.status==="ready");

  return (
    <main className="arena-shell" data-theme={theme}>
      <RoomHeader ctrl={ctrl} variant="mobile" />

      <div className={`arena-container ${showMobileDock ? "with-mobile-dock" : ""}`}>
        {!focusedTrade && (room.status === "active" || room.status === "ready") && (
          <div className="mobile-quick-jump" aria-label="Auction shortcuts">
            <button type="button" onClick={() => {setActiveTab("activity");window.scrollTo({top:0,behavior:"auto"});}}>
              <Gavel size={12} /> Stage
            </button>
            <button
              type="button"
              onClick={() => {
                ctrl.setActiveTab("trades");
                document.getElementById("room-tabs-anchor")?.scrollIntoView({ behavior: "auto", block: "start" });
              }}
            >
              <ArrowLeftRight size={12} /> Trades{ctrl.openTradeCount > 0 ? ` (${ctrl.openTradeCount})` : ""}
            </button>
            <button
              type="button"
              onClick={() => {
                ctrl.setActiveTab("pool");
                document.getElementById("room-tabs-anchor")?.scrollIntoView({ behavior: "auto", block: "start" });
              }}
            >
              <List size={12} /> Pool
            </button>
            <button
              type="button"
              onClick={() => {
                ctrl.setActiveTab("squads");
                document.getElementById("room-tabs-anchor")?.scrollIntoView({ behavior: "auto", block: "start" });
              }}
            >
              <Award size={12} /> Teams
            </button>
          </div>
        )}
        <WaitingLobbySection ctrl={ctrl} />

        <div className={focusedTrade?"arena-single-col":room.status === "active" || room.status === "ready" ? "arena-workspace" : "arena-single-col"}>
          {!focusedTrade&&(room.status === "active" || room.status === "ready") && <MobileStageCard ctrl={ctrl} />}
          {focusedTrade&&auction&&activePlayer&&<section className="arena-card trade-mobile-lot" aria-label="Current live auction"><div><small>LIVE LOT · {auction.status==="active"?"Bidding":auction.status}</small><strong>{activePlayer.name}</strong><small>{activePlayer.set}</small><small>{auction.highestTeamCode?teamManagerLabel(auction.highestTeamCode,ctrl.teamLookup.get(auction.highestTeamCode)):"Opening price"} · {formatMoney(auction.currentBidLakh||activePlayer.basePrice)}</small></div>{auction.status==="active"&&<AuctionTimerCircle deadlineAt={auction.deadlineAt} totalSeconds={room.settings.bidTimerSeconds} paused={room.paused} pausedRemainingMs={room.pausedRemainingMs} active={true} clockOffsetMs={ctrl.clockOffsetMs} muted={ctrl.muted}/>}<button type="button" className="btn-go-pill" onClick={()=>{setActiveTab("activity");window.scrollTo({top:0,behavior:"auto"});}}>● Stage</button></section>}

          {!focusedTrade&&room.status !== "waiting" && (
            <section className="live-totals-strip" aria-label="Live auction totals">
              <div className="total-stat-cell">
                <div className="total-stat-kicker">
                  <Layers size={12} /> <span>Pool</span>
                </div>
                <strong>{liveStats.soldCount} Sold</strong>
                <small>
                  {liveStats.remainingCount} Left · {liveStats.unsoldCount} Un
                </small>
              </div>
              <div className="total-stat-cell">
                <div className="total-stat-kicker">
                  <TrendingUp size={12} /> <span>Arena</span>
                </div>
                <strong>{formatMoney(liveStats.totalSpentLakh)}</strong>
                <small>{liveStats.totalBids} bids</small>
              </div>
              {myTeam ? (
                <>
                  <button
                    type="button"
                    className="total-stat-cell total-stat-btn"
                    onClick={() => setInsightTeamCode(myTeam.code)}
                    title="Inspect squad roles (WK, Batsmen, Bowlers, All-Rounders)"
                  >
                    <div className="total-stat-kicker">
                      <Users size={12} /> <span>{myTeam.code} Squad</span>
                    </div>
                    <strong>
                      {myTeam.squad.length} / {myTeam.maxSquadSize}
                    </strong>
                    <small>View squad</small>
                  </button>
                  <button
                    type="button"
                    className="total-stat-cell total-stat-btn purse"
                    onClick={() => setInsightTeamCode(myTeam.code)}
                    title="8 Overseas player limit & Safe Max bid"
                  >
                    <div className="total-stat-kicker">
                      <Globe size={12} /> <span>{myTeam.code} Overseas</span>
                    </div>
                    <strong>
                      {myOverseas} / {myTeam.maxOverseasPlayers} OS
                    </strong>
                    <small>Safe bid {formatMoney(maxSafeBidLakh)}</small>
                  </button>
                </>
              ) : (
                <>
                  <div className="total-stat-cell">
                    <div className="total-stat-kicker">
                      <Trophy size={12} /> <span>Top Sale</span>
                    </div>
                    <strong>{liveStats.topSale ? formatMoney(liveStats.topSale.priceLakh) : "—"}</strong>
                    <small>{liveStats.topSale ? liveStats.topSale.playerName : "Awaiting bid"}</small>
                  </div>
                  {(() => {
                    const richest = [...room.teams].sort((a, b) => b.purseLakh - a.purseLakh)[0];
                    return richest ? (
                      <button
                        type="button"
                        className="total-stat-cell total-stat-btn purse"
                        onClick={() => setInsightTeamCode(richest.code)}
                        title="Inspect richest franchise squad"
                      >
                        <div className="total-stat-kicker">
                          <Wallet size={12} /> <span>Richest Purse</span>
                        </div>
                        <strong>{formatMoney(richest.purseLakh)}</strong>
                        <small>{richest.code} · {richest.squad.length}/{richest.maxSquadSize} pl</small>
                      </button>
                    ) : null;
                  })()}
                </>
              )}
            </section>
          )}

          {room.status === "complete" && (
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
                    className="btn-focus"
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
          )}

          <div id="room-tabs-anchor" className={room.status === "active" || room.status === "ready" ? "arena-side-col" : ""}>
            <nav className="arena-tabs" aria-label="Room views">
              {room.status === "complete" && (
                <button
                  type="button"
                  className={`arena-tab ${activeTab === "leaderboard" ? "active" : ""}`}
                aria-pressed={activeTab === "leaderboard"}
                  onClick={() => setActiveTab("leaderboard")}
                >
                  <Trophy size={14} /> Leaderboard
                </button>
              )}
              <button
                type="button"
                className={`arena-tab ${activeTab === "activity" ? "active" : ""}`}
                aria-pressed={activeTab === "activity"}
                onClick={() => setActiveTab("activity")}
              >
                <MessageSquare size={14} /> Activity ({ctrl.feedItems.length})
              </button>
              <button
                type="button"
                className={`arena-tab ${activeTab === "pool" ? "active" : ""}`}
                aria-pressed={activeTab === "pool"}
                onClick={() => setActiveTab("pool")}
              >
                <List size={14} /> Pool ({liveStats.remainingCount})
              </button>
              <button
                type="button"
                className={`arena-tab ${activeTab === "trades" ? "active" : ""}`}
                aria-pressed={activeTab === "trades"}
                onClick={() => setActiveTab("trades")}
              >
                <ArrowLeftRight size={14} /> Trades{ctrl.openTradeCount > 0 ? ` (${ctrl.openTradeCount})` : ""}
              </button>
              <button
                type="button"
                className={`arena-tab ${activeTab === "squads" ? "active" : ""}`}
                aria-pressed={activeTab === "squads"}
                onClick={() => setActiveTab("squads")}
              >
                <Award size={14} /> Teams
              </button>
              <button
                type="button"
                className={`arena-tab ${activeTab === "analytics" ? "active" : ""}`}
                aria-pressed={activeTab === "analytics"}
                onClick={() => setActiveTab("analytics")}
              >
                <TrendingUp size={14} /> Analytics
              </button>
              <button
                type="button"
                className={`arena-tab ${activeTab === "settings" ? "active" : ""}`}
                aria-pressed={activeTab === "settings"}
                onClick={() => setActiveTab("settings")}
              >
                <SettingsIcon size={14} /> Rules
              </button>
            </nav>

            {activeTab === "leaderboard" && <LeaderboardPanel ctrl={ctrl} />}
            {activeTab === "activity" && <ActivityChatPanel ctrl={ctrl} variant="card" />}
            {activeTab === "pool" && <PoolBrowserPanel ctrl={ctrl} />}
            {activeTab === "trades" && <TradeDeskPanel ctrl={ctrl} />}
            {activeTab === "squads" && <SquadsPanel ctrl={ctrl} />}
            {activeTab === "teams" && <TeamsOverviewPanel ctrl={ctrl} />}
            {activeTab === "analytics" && <AuctionAnalyticsPanel ctrl={ctrl}/>}
            {activeTab === "settings" && <SettingsPanel ctrl={ctrl} />}
          </div>
        </div>
      </div>

      {showMobileDock && auction && activePlayer && myTeam && (
        <div className="mobile-sticky-bid-dock" role="region" aria-label="Quick mobile bid bar">
          <div className="mobile-dock-purse-box">
            <Wallet size={15} />
            <div>
              <small>{myTeam.code} Purse</small>
              <strong>{formatMoney(myTeam.purseLakh)}</strong>
            </div>
          </div>
          <button
            type="button"
            className={`bid-primary-btn mobile-dock-cta ${isLeadingBid ? "is-leading" : auction.highestTeamCode ? "increment" : "opening"}`}
            disabled={Boolean(bidBlockReason) || busy}
            onClick={handleBid}
          >
            <Gavel size={14} />
            <span>{isLeadingBid ? "Leading ✓" : bidBlockReason ? bidBlockReason : `Bid ${formatMoney(nextBidLakh)}`}</span>
          </button>
          <button
            type="button"
            className="mobile-dock-menu-btn"
            onClick={() => setControlsOpen((o) => !o)}
            aria-label="Open auction controls and settings"
            title="Controls & Host Menu"
          >
            <SlidersHorizontal size={17} />
          </button>
        </div>
      )}
    </main>
  );
}
