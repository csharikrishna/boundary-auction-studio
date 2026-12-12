"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowLeftRight,
  Award,
  Check,
  Copy,
  Eye,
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
  X,
} from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { api } from "../../lib/api";
import { VoiceControls } from "../voice/VoiceControls";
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
    spectatorCount,
    handleRevokeParticipant,
    handleVoteKick,
  } = ctrl;

  const [audioReady, setAudioReady] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => subscribeAudioState(setAudioReady), []);
  useEffect(() => {
    if (!room || (!room.inactivityWarningAt && !room.disbandAt && !rosterOpen)) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [room?.roomId, room?.inactivityWarningAt, room?.disbandAt, rosterOpen]);
  const handleSoundToggle = () => {
    if (!muted && !audioReady) {
      unlockAuctionAudio();
      return;
    }
    if (muted) unlockAuctionAudio();
    setMuted((m) => !m);
  };

  if (!room) return null;

  const teamByCode = new Map(room.teams.map((t) => [t.code, t]));
  const realPlayers = (room.participants || []).length
    ? (room.participants || []).map((p) => ({
        id: p.id,
        name: p.name,
        teamCode: p.teamCode,
        color: teamByCode.get(p.teamCode)?.color || "#38bdf8",
        connected: p.connected,
        awaySince: p.awaySince,
        isHost: room.hostParticipantId === p.id,
        isYou: myParticipant?.id === p.id,
      }))
    : room.teams
        .filter((t) => Boolean(t.ownerParticipantId))
        .map((t) => ({
          id: t.ownerParticipantId || t.code,
          name: t.ownerName || t.code,
          teamCode: t.code,
          color: t.color,
          connected: true,
          awaySince: null,
          isHost: room.hostParticipantId === t.ownerParticipantId,
          isYou: myParticipant?.teamCode === t.code,
        }));
  const onlineHumans = realPlayers.filter((p) => p.connected).length;
  const openTeams = room.teams.filter((t) => !t.ownerParticipantId);
  const hostParticipant = realPlayers.find((p) => p.isHost) || null;
  const serverNow = nowMs + (ctrl.clockOffsetMs || 0);
  const pauseInSec = room.inactivityPauseAt ? Math.max(0, Math.ceil((room.inactivityPauseAt - serverNow) / 1000)) : null;
  const disbandInSec = room.disbandAt ? Math.max(0, Math.ceil((room.disbandAt - serverNow) / 1000)) : null;

  const lifecycleNotices: Array<{ kind: "warning" | "paused" | "info"; text: string }> = [];
  if (!ctrl.online) lifecycleNotices.push({ kind: "warning", text: "You’re offline. Reconnecting when internet returns…" });
  else if (!connected) lifecycleNotices.push({ kind: "info", text: "Reconnecting… Checking your franchise and auction state." });
  if (room.status !== "complete" && room.status !== "waiting") {
    if (room.paused) {
      if (room.pausedReason === "inactivity") {
        lifecycleNotices.push({
          kind: "paused",
          text: "Auction paused after 3 minutes with no bids or host actions. Resume or place a bid to continue.",
        });
      } else if (room.pausedReason === "disconnect") {
        lifecycleNotices.push({
          kind: "paused",
          text:
            disbandInSec !== null
              ? `Auction paused — all human managers disconnected. Room disbands in ${disbandInSec}s unless someone reconnects.`
              : "Auction paused — all human managers disconnected. Reconnecting will resume safely.",
        });
      } else {
        lifecycleNotices.push({
          kind: "paused",
          text: "Auction paused by the host.",
        });
      }
    } else if (room.inactivityWarningAt) {
      lifecycleNotices.push({
        kind: "warning",
        text:
          pauseInSec !== null
            ? `2m inactivity warning: no bids or host actions. Auction will pause in ${pauseInSec}s (chat does not reset this timer).`
            : "2m inactivity warning: no bids or host actions. Place a bid or host action soon to avoid an automatic pause.",
      });
    }

    if (hostParticipant && !hostParticipant.connected && onlineHumans > 0) {
      lifecycleNotices.push({
        kind: "info",
        text: `Host (${hostParticipant.name}) disconnected. Bidding continues — if they stay away, another manager or auto-recovery keeps the room running.`,
      });
    }
  }

  const lifecycleBanner =
    lifecycleNotices.length > 0 ? (
      <div className="room-lifecycle-banners" role="status" aria-live="polite">
        {lifecycleNotices.map((notice, idx) => (
          <div key={idx} className={`room-lifecycle-pill is-${notice.kind}`}>
            {notice.text}
          </div>
        ))}
      </div>
    ) : null;

  const rosterModal = rosterOpen ? (
    <div
      className="live-entry-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="room-roster-title"
      onClick={() => setRosterOpen(false)}
    >
      <div className="roster-modal" onClick={(e) => e.stopPropagation()}>
        <div className="roster-modal-head">
          <div>
            <span className="spectator-live-pill">ROOM {room.roomId}</span>
            <h2 id="room-roster-title">Live Room Roster</h2>
          </div>
          <button type="button" className="roster-close-btn" onClick={() => setRosterOpen(false)} aria-label="Close roster">
            <X size={16} />
          </button>
        </div>

        <div className="roster-kpi-row">
          <div className="roster-kpi">
            <span>Playing</span>
            <strong>{claimedCount} / {room.teams.length}</strong>
          </div>
          <div className="roster-kpi">
            <span>Real Players</span>
            <strong>{realPlayers.length}</strong>
            <small>{onlineHumans} online</small>
          </div>
          <div className="roster-kpi">
            <span>Spectators</span>
            <strong>{spectatorCount}</strong>
            <small>watching</small>
          </div>
        </div>

        <div className="roster-section">
          <h3>Real Human Managers ({realPlayers.length})</h3>
          {realPlayers.length === 0 ? (
            <p className="roster-empty">No human managers have claimed a franchise yet.</p>
          ) : (
            <ul className="roster-list">
              {realPlayers.map((p) => (
                <li key={p.id} className="roster-row">
                  <div className="roster-player-id">
                    <span className="roster-team-badge" style={{ background: p.color }}>
                      {p.teamCode}
                    </span>
                    <span className="roster-player-name">{p.name}</span>
                    {p.isHost && <span className="roster-tag host">Host</span>}
                    {p.isYou && <span className="roster-tag you">You</span>}
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span className={`roster-presence ${p.connected ? "online" : "away"}`}>
                      <i />
                      {p.connected ? "Online" : "Away"}
                    </span>
                    {realPlayers.length >= 3 && myParticipant && !p.isYou && (
                      <button
                        type="button"
                        className={`roster-free-btn ${(room.kickVotes?.[p.id] || []).includes(myParticipant.id) ? "voted" : ""}`}
                        disabled={busy}
                        onClick={() => void handleVoteKick(p.id, p.name)}
                        title="Vote to kick inactive or disruptive manager"
                      >
                        {(() => {
                          const reqVotes = Math.floor((realPlayers.length - 1) / 2) + 1;
                          const curVotes = (room.kickVotes?.[p.id] || []).length;
                          const voted = (room.kickVotes?.[p.id] || []).includes(myParticipant.id);
                          return voted ? `Voted ${curVotes}/${reqVotes}` : curVotes > 0 ? `Vote Kick (${curVotes}/${reqVotes})` : "Vote Kick";
                        })()}
                      </button>
                    )}
                    {isHost && !p.isYou && !p.connected && (
                      <button
                        type="button"
                        className="roster-free-btn"
                        disabled={busy || !ctrl.online || p.awaySince == null || serverNow - p.awaySince < 60_000}
                        onClick={() => void handleRevokeParticipant(p.id, p.name, true)}
                        title={`Release ${p.teamCode} after the reconnect grace period`}
                      >
                        {p.awaySince == null ? "Reserved" : serverNow - p.awaySince < 60_000 ? `Reserved ${Math.max(1, Math.ceil((60_000 - (serverNow - p.awaySince))/1000))}s` : "Release seat"}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="roster-section">
          <h3>
            <Eye size={13} /> Spectators ({spectatorCount})
          </h3>
          <p className="roster-empty">
            {spectatorCount === 0
              ? "No spectators currently watching."
              : `${spectatorCount} ${spectatorCount === 1 ? "person" : "people"} watching live${!myParticipant ? " (including you)" : ""}.`}
          </p>
        </div>

        {openTeams.length > 0 && (
          <div className="roster-section">
            <h3>
              {room.settings.aiBotsEnabled ? `AI-Controlled Seats (${openTeams.length})` : `Open Seats (${openTeams.length})`}
            </h3>
            <div className="roster-open-chips">
              {openTeams.map((t) => (
                <span key={t.code} className="roster-open-chip">
                  {t.code}{t.hasManagedBefore || t.squad.length > 0 ? ` · ${t.squad.length} players` : ""}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  ) : null;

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
            <VoiceControls />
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
                  onClick={() => ctrl.setEndConfirmOpen(true)}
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

            <button
              type="button"
              className="desk-meta-chip desk-roster-btn"
              onClick={() => setRosterOpen(true)}
              title="View playing managers & spectators"
            >
              <span className={`live-dot ${connected ? "on" : "off"}`} />
              <Users size={13} />
              <strong>
                {claimedCount} / {room.teams.length}
              </strong>
            </button>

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
          </section>
        )}
        {lifecycleBanner}
        {rosterModal}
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
          <VoiceControls />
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
          <button
            type="button"
            className="ribbon-managers ribbon-roster-btn"
            onClick={() => setRosterOpen(true)}
            title="Tap to see players & spectators"
          >
            <span className={`live-dot ${connected ? "on" : "off"}`} />
            <Users size={13} /> <b>{claimedCount}</b> / {room.teams.length}
          </button>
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
          <button type="button" className="ribbon-share-btn" onClick={shareWhatsApp} title="Share room link" aria-label="Share room link">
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
      {lifecycleBanner}
      {rosterModal}
    </header>
  );
}
