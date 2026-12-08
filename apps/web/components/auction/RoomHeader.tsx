"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowLeftRight,
  Award,
  Check,
  Copy,
  Flag,
  Layers,
  List,
  Moon,
  Pause,
  Play,
  Settings as SettingsIcon,
  Share2,
  SkipForward,
  SlidersHorizontal,
  Sun,
  TrendingUp,
  Trophy,
  Users,
  Volume2,
  VolumeX,
  Wallet,
} from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { api } from "../../lib/api";
import { subscribeAudioState, unlockAuctionAudio } from "../../lib/sound";
import { formatMoney } from "../../lib/teams";

interface RoomHeaderProps {
  ctrl: AuctionRoomController;
  variant: "desktop" | "mobile";
}

export function RoomHeader({ ctrl, variant }: RoomHeaderProps) {
  const {
    room,
    theme,
    setTheme,
    muted,
    setMuted,
    connected,
    claimedCount,
    myParticipant,
    myTeam,
    myOverseas,
    maxSafeBidLakh,
    liveStats,
    openTradeCount,
    managerInitials,
    copyText,
    shareUrl,
    shareWhatsApp,
    copied,
    setControlsOpen,
    desktopSection,
    setDesktopSection,
    isHost,
    auction,
    busy,
    emitWsOrRest,
    normalizedRoomId,
  } = ctrl;

  const [audioReady, setAudioReady] = useState(false);
  useEffect(() => subscribeAudioState(setAudioReady), []);
  const handleSoundToggle = () => {
    if (!muted && !audioReady) {
      unlockAuctionAudio();
      return;
    }
    if (muted) unlockAuctionAudio();
    setMuted((m) => !m);
  };

  if (!room) return null;

  if (variant === "desktop") {
    return (
      <>
        <header className="desk-topbar">
          <div className="desk-topbar-left">
            <Link href="/" className="desk-brand" title="Back to Auction Lobby">
              <img src="/brand/boundary-mark.webp" alt="Boundary" className="brand-logo-img" />
              <div>
                <strong>Boundary</strong>
                <small>Auction Studio</small>
              </div>
            </Link>

            <nav className="desk-nav-pills" aria-label="Desktop workspace navigation">
              {room.status !== "complete" && (
                <button
                  type="button"
                  className={`desk-nav-pill ${desktopSection === "live" ? "active" : ""}`}
                  onClick={() => setDesktopSection("live")}
                >
                  <span className="desk-live-dot" />
                  Live Auction
                </button>
              )}
              <button
                type="button"
                className={`desk-nav-pill ${desktopSection === "pool" ? "active" : ""}`}
                onClick={() => setDesktopSection("pool")}
              >
                <List size={14} /> Pool ({liveStats.remainingCount})
              </button>
              <button
                type="button"
                className={`desk-nav-pill ${desktopSection === "trades" ? "active" : ""}`}
                onClick={() => setDesktopSection("trades")}
              >
                <ArrowLeftRight size={14} /> Trades{openTradeCount > 0 ? ` (${openTradeCount})` : ""}
              </button>
              <button
                type="button"
                className={`desk-nav-pill ${desktopSection === "squads" ? "active" : ""}`}
                onClick={() => setDesktopSection("squads")}
              >
                <Award size={14} /> Squads &amp; Teams
              </button>
              <button
                type="button"
                className={`desk-nav-pill ${desktopSection === "analytics" ? "active" : ""}`}
                onClick={() => setDesktopSection("analytics")}
              >
                <TrendingUp size={14} /> Analytics
              </button>
              {room.status === "complete" ? (
                <button
                  type="button"
                  className={`desk-nav-pill ${desktopSection === "leaderboard" ? "active" : ""}`}
                  onClick={() => setDesktopSection("leaderboard")}
                >
                  <Trophy size={14} /> Rankings
                </button>
              ) : (
                <button
                  type="button"
                  className={`desk-nav-pill ${desktopSection === "settings" ? "active" : ""}`}
                  onClick={() => setDesktopSection("settings")}
                >
                  <Activity size={14} /> Rules
                </button>
              )}
            </nav>
          </div>

          <div className="desk-topbar-right">
            {isHost && (room.status === "active" || room.status === "ready") && (
              <>
                {room.status === "active" && (
                  <button
                    type="button"
                    className="host-btn"
                    style={{ height: 28, padding: "0 7px", fontSize: 11 }}
                    disabled={busy}
                    onClick={() =>
                      void emitWsOrRest(
                        room.paused ? "room:resume" : "room:pause",
                        { roomId: normalizedRoomId },
                        () => (room.paused ? api.resume(normalizedRoomId) : api.pause(normalizedRoomId)),
                      )
                    }
                    title={room.paused ? "Resume auction" : "Pause auction"}
                  >
                    {room.paused ? <><Play size={12} /> Resume</> : <><Pause size={12} /> Pause</>}
                  </button>
                )}
                {room.status === "active" && auction?.bidCount === 0 && (
                  <button
                    type="button"
                    className="host-btn"
                    style={{ height: 28, padding: "0 7px", fontSize: 11 }}
                    disabled={busy}
                    onClick={() => void emitWsOrRest("room:skip", { roomId: normalizedRoomId }, () => api.skip(normalizedRoomId))}
                    title="Skip unbid player"
                  >
                    <SkipForward size={12} /> Skip
                  </button>
                )}
                <button
                  type="button"
                  className="host-btn danger"
                  style={{ height: 30, padding: "0 9px" }}
                  disabled={busy}
                  onClick={() => { if (window.confirm("End this auction and finalize the franchise rankings?")) void emitWsOrRest("room:end", { roomId: normalizedRoomId }, () => api.endAuction(normalizedRoomId)); }}
                  title="End auction and compute final rankings"
                >
                  <Flag size={12} /> End
                </button>
              </>
            )}

            <button
              type="button"
              className="desk-meta-chip"
              onClick={() => void copyText(room.roomId, `Room code ${room.roomId} copied!`)}
              title="Click to copy Room code"
            >
              <span>Room:</span>
              <strong>{room.roomId}</strong>
            </button>

            <span className="desk-meta-chip" title="Claimed franchises">
              <span className={`live-dot ${connected ? "on" : "off"}`} />
              <Users size={13} />
              <strong>
                {claimedCount} / {room.teams.length}
              </strong>
            </span>

            <button
              type="button"
              className="desk-icon-btn"
              onClick={() => void copyText(shareUrl, "Shareable room link copied!")}
              title="Copy room link"
              aria-label="Copy room link"
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>

            <button
              type="button"
              className="desk-icon-btn"
              onClick={handleSoundToggle}
              title={muted ? "Unmute sound" : audioReady ? "Mute sound" : "Tap to enable browser audio"}
              aria-label={muted ? "Unmute sound" : audioReady ? "Toggle sound" : "Enable browser audio"}
              style={!muted && !audioReady ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
            >
              {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>

            <button
              type="button"
              className="desk-icon-btn"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              title={theme === "dark" ? "Switch to Light theme" : "Switch to Dark theme"}
              aria-label="Toggle theme"
            >
              {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
            </button>

            <button
              type="button"
              className="desk-icon-btn"
              onClick={() => setControlsOpen((o) => !o)}
              title="Room & host controls"
              aria-label="Open controls"
            >
              <SettingsIcon size={14} />
            </button>

            {myParticipant && (
              <button
                type="button"
                className="desk-avatar-pill"
                onClick={() => setControlsOpen((o) => !o)}
                title={`${myParticipant.name} (${myParticipant.teamCode})`}
              >
                {managerInitials}
              </button>
            )}
          </div>
        </header>

        {room.status !== "waiting" && (
          <section className="desk-kpi-strip" aria-label="Live broadcast metrics">
            <div className="desk-kpi-item">
              <span className="desk-kpi-icon">
                <Layers size={16} />
              </span>
              <div>
                <span className="desk-kpi-label">Pool Totals</span>
                <div className="desk-kpi-val">
                  <span>{liveStats.soldCount} Sold</span>
                  <small>
                    Unsold {liveStats.unsoldCount} · Left {liveStats.remainingCount}
                  </small>
                </div>
              </div>
            </div>

            <div className="desk-kpi-item">
              <span className="desk-kpi-icon">
                <TrendingUp size={16} />
              </span>
              <div>
                <span className="desk-kpi-label">Arena Total Spent</span>
                <div className="desk-kpi-val">
                  <span>{formatMoney(liveStats.totalSpentLakh)}</span>
                  <small>{liveStats.totalBids} bids</small>
                </div>
              </div>
            </div>

            {myTeam ? (
              <>
                <div className="desk-kpi-item">
                  <span className="desk-kpi-icon">
                    <Users size={16} />
                  </span>
                  <div>
                    <span className="desk-kpi-label">{myTeam.code} Squad</span>
                    <div className="desk-kpi-val">
                      <span>
                        {myTeam.squad.length} / {myTeam.maxSquadSize}
                      </span>
                      <small>({myOverseas} OS)</small>
                    </div>
                  </div>
                </div>
                <div className="desk-kpi-item">
                  <span className="desk-kpi-icon">
                    <Wallet size={16} />
                  </span>
                  <div>
                    <span className="desk-kpi-label">{myTeam.code} Purse Left</span>
                    <div className="desk-kpi-val green">
                      <span>{formatMoney(myTeam.purseLakh)}</span>
                      <small>Safe Max {formatMoney(maxSafeBidLakh)}</small>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="desk-kpi-item">
                  <span className="desk-kpi-icon">
                    <Trophy size={16} />
                  </span>
                  <div>
                    <span className="desk-kpi-label">Top Sale</span>
                    <div className="desk-kpi-val">
                      <span>{liveStats.topSale ? formatMoney(liveStats.topSale.priceLakh) : "—"}</span>
                      <small>{liveStats.topSale ? liveStats.topSale.playerName : "Awaiting bid"}</small>
                    </div>
                  </div>
                </div>
                <div className="desk-kpi-item">
                  <span className="desk-kpi-icon">
                    <Wallet size={16} />
                  </span>
                  <div>
                    <span className="desk-kpi-label">Room Remaining Purse</span>
                    <div className="desk-kpi-val green">
                      <span>{formatMoney(liveStats.totalRemainingPurseLakh)}</span>
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>
        )}
      </>
    );
  }

  return (
    <header className="arena-header-stack">
      <div className="arena-forest-bar">
        <div className="arena-forest-left">
          <Link href="/" className="arena-forest-brand" title="Back to Auction Lobby">
            <img src="/brand/boundary-mark.webp" alt="Boundary" className="brand-logo-img" />
            <div>
              <strong>Boundary</strong>
              <small>Auction Studio</small>
            </div>
          </Link>
        </div>
        <div className="arena-forest-right">
          <button
            type="button"
            className="forest-icon-btn"
            onClick={handleSoundToggle}
            title={muted ? "Unmute sound" : audioReady ? "Mute sound" : "Tap to enable browser audio"}
            aria-label={muted ? "Unmute sound" : audioReady ? "Mute sound" : "Enable browser audio"}
            style={!muted && !audioReady ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
          >
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
          <button
            type="button"
            className="forest-icon-btn"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            title={theme === "dark" ? "Switch to Light theme" : "Switch to Dark theme"}
            aria-label="Toggle theme"
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>
          {myParticipant && (
            <button
              type="button"
              className="forest-avatar-pill"
              onClick={() => setControlsOpen((o) => !o)}
              title={`${myParticipant.name} (${myParticipant.teamCode})`}
            >
              {managerInitials}
            </button>
          )}
        </div>
      </div>

      <div className="arena-room-ribbon">
        <div className="arena-ribbon-left">
          <button
            type="button"
            className="ribbon-room-btn"
            onClick={() => void copyText(room.roomId, `Room code ${room.roomId} copied!`)}
            title="Tap to copy Room ID"
          >
            <span>Room</span>
            <strong>{room.roomId}</strong>
          </button>
          <span className="ribbon-divider" />
          <span className="ribbon-managers" title="Connected managers">
            <span className={`live-dot ${connected ? "on" : "off"}`} />
            <Users size={13} /> <b>{claimedCount}</b> / {room.teams.length}
          </span>
          {room.lastLot && (
            <span className="last-lot-ticker" title="Last resolved lot">
              <b>Last Lot:</b> {room.lastLot.playerName}{" "}
              {room.lastLot.status === "sold"
                ? `→ ${room.lastLot.teamCode} (${formatMoney(room.lastLot.priceLakh)})`
                : "(Unsold)"}
            </span>
          )}
        </div>
        <div className="arena-ribbon-right">
          <button type="button" className="ribbon-share-btn" onClick={shareWhatsApp} title="Share on WhatsApp">
            <Share2 size={13} /> <span>Share</span>
          </button>
          <button
            type="button"
            className="ribbon-icon-btn"
            onClick={() => void copyText(shareUrl, "Shareable room link copied!")}
            title="Copy invite link"
            aria-label="Copy invite link"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
          <button
            type="button"
            className="ribbon-icon-btn"
            onClick={() => setControlsOpen((o) => !o)}
            title="Room options & host controls"
            aria-label="Room options"
          >
            <SlidersHorizontal size={14} />
          </button>
        </div>
      </div>
    </header>
  );
}
