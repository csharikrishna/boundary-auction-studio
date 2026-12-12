"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Camera,
  Clock,
  Copy,
  Flag,
  Home,
  LogOut,
  Moon,
  Pause,
  Play,
  Share2,
  SkipForward,
  Sun,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { api } from "../../lib/api";
import { BidTimerControl } from "../BidTimerControl";

const ImageReviewPanel = dynamic(() => import("../ImageReviewPanel"), { ssr: false });
const PlayerDossierModal = dynamic(
  () => import("./PlayerDossierModal").then((m) => m.PlayerDossierModal),
  { ssr: false },
);
const TeamInsightModal = dynamic(
  () => import("./TeamInsightModal").then((m) => m.TeamInsightModal),
  { ssr: false },
);

export function ArenaModals({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    theme,
    setTheme,
    muted,
    setMuted,
    controlsOpen,
    setControlsOpen,
    endConfirmOpen,
    setEndConfirmOpen,
    mediaModalQuery,
    setMediaModalQuery,
    toast,
    shareUrl,
    copyText,
    shareWhatsApp,
    isHost,
    myParticipant,
    handleSignOutSession,
    activePlayer,
    auction,
    busy,
    emitWsOrRest,
    normalizedRoomId,
    updateBidTimer,
  } = ctrl;

  const [draftTimer, setDraftTimer] = useState(room?.settings.bidTimerSeconds || 10);

  useEffect(() => {
    if (room?.settings.bidTimerSeconds) setDraftTimer(room.settings.bidTimerSeconds);
  }, [room?.settings.bidTimerSeconds]);

  if (!room) return null;

  return (
    <>
      {controlsOpen && (
        <div className="controls-sheet-backdrop" onClick={() => setControlsOpen(false)}>
          <div
            className="controls-sheet-card"
            role="dialog"
            aria-modal="true"
            aria-label="Room controls"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="controls-sheet-head">
              <strong>Room {room.roomId} · Quick Controls</strong>
              <button type="button" className="arena-icon-btn" onClick={() => setControlsOpen(false)} aria-label="Close">
                <X size={15} />
              </button>
            </div>
            <div className="controls-sheet-grid">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              >
                {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
                {theme === "dark" ? "Light Theme" : "Dark Theme"}
              </button>
              <button type="button" className="secondary-button" onClick={() => setMuted((m) => !m)}>
                {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                {muted ? "Unmute Audio" : "Mute Audio"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  void copyText(shareUrl, "Shareable room link copied!");
                  setControlsOpen(false);
                }}
              >
                <Copy size={14} /> Copy Room Link
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  shareWhatsApp();
                  setControlsOpen(false);
                }}
              >
                <Share2 size={14} /> Share WhatsApp
              </button>
              {isHost && activePlayer && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    setControlsOpen(false);
                    setMediaModalQuery(activePlayer.name);
                  }}
                >
                  <Camera size={14} /> Upload / Pick Photo
                </button>
              )}
              {isHost && room.status === "active" && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => {
                    setControlsOpen(false);
                    void emitWsOrRest(
                      room.paused ? "room:resume" : "room:pause",
                      { roomId: normalizedRoomId },
                      () => (room.paused ? api.resume(normalizedRoomId) : api.pause(normalizedRoomId)),
                    );
                  }}
                >
                  {room.paused ? (
                    <>
                      <Play size={14} /> Resume Auction
                    </>
                  ) : (
                    <>
                      <Pause size={14} /> Pause Auction
                    </>
                  )}
                </button>
              )}
              {isHost && room.status === "active" && auction?.bidCount === 0 && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => {
                    setControlsOpen(false);
                    void emitWsOrRest("room:skip", { roomId: normalizedRoomId }, () => api.skip(normalizedRoomId));
                  }}
                >
                  <SkipForward size={14} /> Skip Player
                </button>
              )}
              {isHost && room.status !== "complete" && (
                <button
                  type="button"
                  className="host-btn danger"
                  disabled={busy}
                  onClick={() => {
                    setControlsOpen(false);
                    setEndConfirmOpen(true);
                  }}
                >
                  <Flag size={14} /> End Auction &amp; Rank
                </button>
              )}
              <Link href="/" className="secondary-button" onClick={() => setControlsOpen(false)}>
                <Home size={14} /> Leave room (keep franchise)
              </Link>
              {myParticipant && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy || !ctrl.online}
                  onClick={() => void handleSignOutSession()}
                >
                  <LogOut size={14} /> Permanently release franchise
                </button>
              )}
            </div>
            {isHost && room.status !== "complete" && (
              <div
                style={{
                  padding: 10,
                  borderRadius: 11,
                  border: "1px solid var(--border-strong)",
                  background: "var(--surface-2)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 7,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12 }}>
                    <Clock size={13} /> Host Bid Timer
                  </strong>
                  <button
                    type="button"
                    className="primary-cta"
                    style={{ padding: "5px 10px", fontSize: 11 }}
                    disabled={busy || draftTimer === room.settings.bidTimerSeconds}
                    onClick={() => updateBidTimer(draftTimer)}
                  >
                    {draftTimer === room.settings.bidTimerSeconds ? `Active (${draftTimer}s)` : `Set ${draftTimer}s`}
                  </button>
                </div>
                <BidTimerControl value={draftTimer} onChange={setDraftTimer} disabled={busy} label="Host quick bid timer" />
              </div>
            )}
          </div>
        </div>
      )}

      {mediaModalQuery !== null && (
        <div className="media-modal-backdrop" role="dialog" aria-modal="true" aria-label="Admin player photo manager">
          <div className="media-modal-card">
            <div className="media-modal-head">
              <div>
                <strong>Admin Player Photo Studio</strong>
                <small>Select primary portrait from scraped candidates or upload a custom photo — syncs live.</small>
              </div>
              <div className="media-modal-head-actions">
                <button
                  type="button"
                  className="arena-icon-btn"
                  onClick={() => setMediaModalQuery(null)}
                  aria-label="Close photo manager"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="media-modal-body">
              <ImageReviewPanel initialQuery={mediaModalQuery} initialFilter={mediaModalQuery ? "all" : "with-images"} />
            </div>
          </div>
        </div>
      )}

      <TeamInsightModal ctrl={ctrl} />
      <PlayerDossierModal ctrl={ctrl} />

      {endConfirmOpen && isHost && room.status !== "complete" && (
        <div
          className="media-modal-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="end-auction-title"
          aria-describedby="end-auction-desc"
          onClick={(e) => { if (e.target === e.currentTarget && !busy) setEndConfirmOpen(false); }}
          onKeyDown={(e) => { if (e.key === "Escape" && !busy) setEndConfirmOpen(false); }}
        >
          <div className="media-modal-card" style={{ maxWidth: 440, width: "100%" }}>
            <div className="media-modal-head">
              <div>
                <strong id="end-auction-title" style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                  <Flag size={15} /> End Auction &amp; Finalize Rankings?
                </strong>
                <small>Room {room.roomId}</small>
              </div>
              <button
                type="button"
                className="arena-icon-btn"
                disabled={busy}
                onClick={() => setEndConfirmOpen(false)}
                aria-label="Cancel ending auction"
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ padding: "14px 18px 18px", display: "flex", flexDirection: "column", gap: 14 }}>
              <p id="end-auction-desc" style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--muted)" }}>
                This immediately closes live bidding, finalizes the current squads ({ctrl.liveStats.soldCount} sold,{" "}
                {ctrl.liveStats.remainingCount} remaining), and locks the final franchise leaderboard and exports. This
                cannot be undone. {room.resultPolicy==="championship-v1"&&"Ending before all lots are processed records provisional leaders, not a champion."}
              </p>
              <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => setEndConfirmOpen(false)}
                >
                  Keep Auction Live
                </button>
                <button
                  type="button"
                  className="host-btn danger"
                  disabled={busy}
                  onClick={() => {
                    setEndConfirmOpen(false);
                    void emitWsOrRest("room:end", { roomId: normalizedRoomId }, () => api.endAuction(normalizedRoomId));
                  }}
                >
                  <Flag size={14} /> End &amp; Finalize Rankings
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast-message">{toast}</div>}
    </>
  );
}
