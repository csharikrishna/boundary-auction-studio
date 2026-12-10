"use client";

import { Gavel } from "lucide-react";

export function RoomOpeningScreen({
  roomId,
  theme,
}: {
  roomId?: string;
  theme?: "light" | "dark";
}) {
  const label = roomId ? `Opening auction room ${roomId}…` : "Opening auction room…";

  return (
    <main className="arena-shell arena-center arena-opening-shell" data-theme={theme}>
      <div className="arena-opening-backdrop" aria-hidden="true">
        <span className="arena-opening-beam arena-opening-beam-left" />
        <span className="arena-opening-beam arena-opening-beam-right" />
        <span className="arena-opening-ring arena-opening-ring-outer" />
        <span className="arena-opening-ring arena-opening-ring-inner" />
      </div>

      <section className="arena-opening-card" aria-label="Loading auction room">
        <div className="arena-opening-emblem" aria-hidden="true">
          <span className="arena-opening-pulse" />
          <div className="arena-opening-crest">
            <Gavel size={24} strokeWidth={2.2} />
          </div>
        </div>

        {roomId && (
          <div className="arena-opening-room-pill">
            <span className="arena-opening-dot" aria-hidden="true" />
            <span>ROOM · {roomId}</span>
          </div>
        )}

        <h1 className="arena-opening-title" role="status" aria-live="polite">
          {label}
        </h1>
        <p className="arena-opening-subtitle">
          Syncing auction floor, verifying franchise seats, and warming the player pool.
        </p>

        <div className="arena-opening-progress" aria-hidden="true">
          <span className="arena-opening-progress-bar" />
        </div>

        <div className="arena-opening-stages" aria-hidden="true">
          <span>Floor Sync</span>
          <span>Seat Lock</span>
          <span>Live Feed</span>
        </div>
      </section>
    </main>
  );
}
