"use client";

import Link from "next/link";
import { useAuctionRoom } from "../hooks/useAuctionRoom";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { ArenaModals } from "./auction/ArenaModals";
import { DesktopArenaView } from "./auction/DesktopArenaView";
import { MobileArenaView } from "./auction/MobileArenaView";

export default function AuctionRoom({ roomId }: { roomId: string }) {
  const ctrl = useAuctionRoom(roomId);
  const { matches: isDesktop, mounted } = useMediaQuery("(min-width: 1024px)");

  if (ctrl.loading || !mounted) {
    return (
      <main className="arena-shell arena-center" data-theme={ctrl.theme}>
        <div className="arena-loading-card">Loading Auction War Room {ctrl.normalizedRoomId}...</div>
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

  return (
    <>
      {isDesktop ? <DesktopArenaView ctrl={ctrl} /> : <MobileArenaView ctrl={ctrl} />}
      <ArenaModals ctrl={ctrl} />
    </>
  );
}
