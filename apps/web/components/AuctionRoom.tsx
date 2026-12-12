"use client";

import dynamic from "next/dynamic";
import { useEffect } from "react";
import Link from "next/link";
import { useAuctionRoom } from "../hooks/useAuctionRoom";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { ArenaModals } from "./auction/ArenaModals";
import { RoomOpeningScreen } from "./auction/RoomOpeningScreen";
import { VoiceRoomProvider } from "./voice/VoiceControls";

const ArchivedRoomView = dynamic(() => import("./archive/ArchivedRoomView").then(m => m.ArchivedRoomView), { ssr: false });

const DesktopArenaView = dynamic(
  () => import("./auction/DesktopArenaView").then((m) => m.DesktopArenaView),
  { ssr: false },
);
const MobileArenaView = dynamic(
  () => import("./auction/MobileArenaView").then((m) => m.MobileArenaView),
  { ssr: false },
);

export default function AuctionRoom({ roomId }: { roomId: string }) {
  const ctrl = useAuctionRoom(roomId);
  const { matches: isDesktop, mounted } = useMediaQuery("(min-width: 1200px)");

  useEffect(() => {
    if (!mounted) return;
    // Warm only the selected arena while the authorized room snapshot is loading.
    if (isDesktop) void import("./auction/DesktopArenaView").catch(() => {});
    else void import("./auction/MobileArenaView").catch(() => {});
  }, [mounted, isDesktop]);

  if (ctrl.loading || !mounted) {
    return <RoomOpeningScreen roomId={ctrl.normalizedRoomId} theme={ctrl.theme} />;
  }

  if (ctrl.requiresPasscode) {
    return (
      <main className="arena-shell arena-center" data-theme={ctrl.theme}>
        <form className="arena-empty-card" onSubmit={(e) => void ctrl.handleUnlockRoom(e)} style={{ maxWidth: 420, width: "100%" }}>
          <h2>Private Room · {ctrl.normalizedRoomId}</h2>
          <p>This auction room is passcode-protected. Enter the room passcode to view or join.</p>
          <input
            type="password"
            maxLength={32}
            value={ctrl.passcodeInput}
            onChange={(e) => ctrl.setPasscodeInput(e.target.value)}
            placeholder="Enter room passcode..."
            aria-label="Room passcode"
            autoFocus
            style={{ width: "100%", padding: "10px 12px", borderRadius: 10, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--text)" }}
          />
          {ctrl.unlockError && <div className="lobby-error" role="alert">{ctrl.unlockError}</div>}
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center", width: "100%" }}>
            <button type="submit" className="primary-cta" disabled={ctrl.unlockBusy}>
              {ctrl.unlockBusy ? "Unlocking..." : "Unlock Room"}
            </button>
            <Link href="/" className="secondary-button">
              Back to Lobby
            </Link>
          </div>
        </form>
      </main>
    );
  }

  if (ctrl.disbandedReason) {
    return (
      <main className="arena-shell arena-center" data-theme={ctrl.theme}>
        <div className="arena-empty-card" role="status" aria-live="polite">
          <h2>Open Room Disbanded · {ctrl.normalizedRoomId}</h2>
          <p>{ctrl.disbandedReason}</p>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center" }}>
            <Link href="/open-rooms" className="primary-cta">
              Find Another Open Room
            </Link>
            <Link href="/" className="secondary-button">
              Back to Auction Lobby
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (ctrl.loadError && !ctrl.room) {
    return (
      <main className="arena-shell arena-center" data-theme={ctrl.theme}>
        <div className="arena-empty-card">
          <h2>{!ctrl.online ? "You’re offline" : ctrl.storageUnavailable ? "Restoring auction room" : "Reconnecting to auction"}</h2>
          <p role="alert">
            {ctrl.loadError}
            {!ctrl.online ? " We’ll retry automatically when internet returns." : " We’ll retry automatically. Your seat remains subject to the room’s normal release and expiry rules."}
          </p>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center" }}>
            <button type="button" className="primary-cta" disabled={!ctrl.online} onClick={() => void ctrl.fetchRoomSnapshot()}>
              Retry Connection
            </button>
            <Link href="/open-rooms" className="secondary-button">
              Browse Open Rooms
            </Link>
            <Link href="/" className="secondary-button">
              Back to Lobby
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (ctrl.notFound || !ctrl.room) {
    return (
      <main className="arena-shell arena-center" data-theme={ctrl.theme}>
        <div className="arena-empty-card">
          <h2>Room {ctrl.normalizedRoomId} Not Found</h2>
          <p>This auction room may have expired or the room code is incorrect.</p>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center" }}>
            <button type="button" className="secondary-button" onClick={() => void ctrl.fetchRoomSnapshot()}>
              Retry
            </button>
            <Link href="/" className="primary-cta">
              Back to Auction Lobby
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if(ctrl.room.status==="complete")return <ArchivedRoomView roomId={ctrl.normalizedRoomId}/>;
  return (
    <VoiceRoomProvider roomId={ctrl.normalizedRoomId} participantId={ctrl.participantId} manager={Boolean(ctrl.myParticipant)} host={ctrl.isHost}>
      {isDesktop ? <DesktopArenaView ctrl={ctrl} /> : <MobileArenaView ctrl={ctrl} />}
      <ArenaModals ctrl={ctrl} />
    </VoiceRoomProvider>
  );
}
