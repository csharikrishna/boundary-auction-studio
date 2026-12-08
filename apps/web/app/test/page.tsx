"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import AuctionRoom from "../../components/AuctionRoom";
import { api } from "../../lib/api";
import { rememberCreatedRoom } from "../../lib/roomBootstrap";

const STORAGE_KEY = "boundary-test-room-id";

async function createQuickTestRoom(preferredId?: string) {
  return api.createRoom({
    ...(preferredId ? { roomId: preferredId } : {}),
    bidTimerSeconds: 10,
    startingPurseLakh: 12000,
    bidIncrementLakh: 20,
    maxSquadSize: 25,
    maxOverseasPlayers: 8,
    auctionMode: "quick",
    bidIncrementMode: "ipl",
    autoAdvanceSeconds: 3,
    aiBotsEnabled: false,
    isPrivate: false,
    isTestRoom: true,
  });
}

export default function TestRoomPage() {
  const [roomId, setRoomId] = useState<string>("");
  const [error, setError] = useState<string>("");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const remembered = typeof window !== "undefined" ? window.sessionStorage.getItem(STORAGE_KEY) || "TEST" : "TEST";
        try {
          const existing = await api.room(remembered);
          if (existing.status !== "complete" && !existing.settings.aiBotsEnabled) {
            rememberCreatedRoom(existing);
            if (alive) setRoomId(existing.roomId);
            return;
          }
        } catch {
          /* Not found or expired; provision a fresh test room below. */
        }

        let created;
        try {
          created = await createQuickTestRoom("TEST");
        } catch {
          created = await createQuickTestRoom();
        }
        if (typeof window !== "undefined") window.sessionStorage.setItem(STORAGE_KEY, created.roomId);
        rememberCreatedRoom(created);
        if (alive) setRoomId(created.roomId);
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Could not initialize test room.");
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (error) {
    return (
      <main className="arena-shell arena-center">
        <div className="arena-empty-card">
          <h2>Test Room Unavailable</h2>
          <p role="alert">{error}</p>
          <Link href="/" className="primary-cta">
            Back to Auction Lobby
          </Link>
        </div>
      </main>
    );
  }

  if (!roomId) {
    return (
      <main className="arena-shell arena-center">
        <div className="arena-empty-card">
          <h2>Preparing Test Auction Room…</h2>
          <p role="status">Spinning up a 10-team Quick Auction with AI rivals.</p>
        </div>
      </main>
    );
  }

  return <AuctionRoom roomId={roomId} />;
}
