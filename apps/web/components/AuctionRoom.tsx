"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useAuctionRoom } from "../hooks/useAuctionRoom";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { ArenaModals } from "./auction/ArenaModals";
import { ArchivedRoomView } from "./archive/ArchivedRoomView";
import { VoiceRoomProvider } from "./voice/VoiceControls";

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

  if (ctrl.loading || !mounted) {
    return (
      <main className="arena-shell arena-center" data-theme={ctrl.theme}>
        <div className="arena-loading-card"><div role="status" aria-live="polite">Opening auction room {ctrl.normalizedRoomId}…</div></div>
      </main>
    );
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

  if (ctrl.loadError && !ctrl.room) {
    return <main className="arena-shell arena-center" data-theme={ctrl.theme}><div className="arena-empty-card"><h2>Could not connect to the room</h2><p role="alert">{ctrl.loadError}</p><button type="button" className="primary-cta" onClick={() => void ctrl.fetchRoomSnapshot()}>Retry connection</button><Link href="/" className="secondary-button">Back to Lobby</Link></div></main>;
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
