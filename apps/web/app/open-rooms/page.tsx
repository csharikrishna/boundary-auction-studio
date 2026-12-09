"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Clock, RefreshCw, ShieldCheck, Users, Wallet } from "lucide-react";
import { ApiError, api } from "../../lib/api";
import { formatMoney } from "../../lib/teams";
import type { OpenRoomSummary } from "../../lib/types";
import "./open-rooms.css";

function formatCountdown(targetAt: number | null | undefined, nowMs: number): string | null {
  if (!targetAt) return null;
  const remainingSec = Math.max(0, Math.ceil((targetAt - nowMs) / 1000));
  if (remainingSec <= 0) return "0s";
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
}

function formatModeLabel(mode: string): string {
  const clean = mode.toLowerCase();
  if (clean === "quick") return "Quick";
  if (clean === "mini") return "Mini";
  if (clean === "mega") return "Mega";
  return mode;
}

function describeAutojoinError(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.status === 409 || cause.code === "ROOM_FULL") {
      return "That room just filled up. Pick another room or click Find me a room.";
    }
    if (cause.status === 410 || cause.disbanded || cause.code === "ROOM_DISBANDED") {
      return "That open room was disbanded before you joined. Pick another room or click Find me a room.";
    }
    if (cause.status === 404 || cause.code === "ROOM_UNAVAILABLE") {
      return "That room is no longer available. The list has been refreshed.";
    }
    if (cause.status === 503) {
      return "Room storage is temporarily unavailable. Please wait a few seconds and try again.";
    }
    if (cause.status === 429) {
      return "Too many join attempts. Please wait a few seconds before trying again.";
    }
    return cause.message;
  }
  return cause instanceof Error
    ? cause.message
    : "Could not join right now. If the server just restarted, please try again in a moment.";
}

export default function OpenRoomsPage() {
  const router = useRouter();
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [name, setName] = useState("");
  const [rooms, setRooms] = useState<OpenRoomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [joiningRoomId, setJoiningRoomId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const savedTheme = window.localStorage.getItem("boundary-theme");
    if (savedTheme === "dark" || savedTheme === "light") {
      setTheme(savedTheme);
      document.documentElement.setAttribute("data-theme", savedTheme);
    }
    setName(window.localStorage.getItem("boundary-manager-name") || "");
  }, []);

  const refreshRooms = useCallback(async (isInitial = false) => {
    if (!isInitial) setRefreshing(true);
    try {
      const result = await api.openRooms();
      setRooms(result.rooms);
      setError("");
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 503) {
        setError("Room storage is temporarily unavailable. Your existing rooms are safe — retrying shortly.");
      } else {
        setError("Could not reach the auction server. Retrying shortly.");
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refreshRooms(true);
    const pollTimer = window.setInterval(() => {
      if (!document.hidden) void refreshRooms(false);
    }, 10000);
    const tickTimer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      window.clearInterval(pollTimer);
      window.clearInterval(tickTimer);
    };
  }, [refreshRooms]);

  const join = async (roomId?: string) => {
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setError("Enter a manager name (at least 2 characters) first.");
      document.getElementById("open-manager-name")?.focus();
      return;
    }
    setJoiningRoomId(roomId || "auto");
    setError("");
    try {
      const room = await api.autoJoinOpenRoom(cleanName, roomId);
      router.push(`/room/${room.roomId}`);
    } catch (cause) {
      setError(describeAutojoinError(cause));
      setJoiningRoomId(null);
      void refreshRooms(false);
    }
  };

  const busy = joiningRoomId !== null;

  return (
    <main className="open-rooms-page" data-theme={theme}>
      <div className="open-rooms-wrap">
        <div className="open-rooms-topbar">
          <Link href="/" className="open-rooms-back">
            <ArrowLeft size={15} /> Auction home
          </Link>
          <div className="open-rooms-refresh-wrap" aria-live="polite">
            <span className="open-rooms-refresh">
              <RefreshCw size={14} className={refreshing ? "spin-icon" : ""} aria-hidden="true" />
              {refreshing ? "Refreshing…" : "Auto-updates every 10s"}
            </span>
            <button
              type="button"
              className="open-rooms-refresh-btn"
              onClick={() => void refreshRooms(false)}
              disabled={refreshing}
              aria-label="Refresh open rooms now"
            >
              Refresh
            </button>
          </div>
        </div>

        <header className="open-rooms-heading">
          <div>
            <span className="open-rooms-eyebrow">PLAY WITH OTHERS</span>
            <h1>Open Matchmaking Rooms</h1>
            <p>
              Join a public matchmaking room or click <strong>Find me a room</strong> to get seated
              immediately—or spin up a new quick-play table if none are open.
            </p>
          </div>
        </header>

        <form
          className="open-rooms-joinbar"
          onSubmit={(e) => {
            e.preventDefault();
            void join();
          }}
        >
          <div className="open-rooms-name-field">
            <label htmlFor="open-manager-name">Your manager name</label>
            <input
              id="open-manager-name"
              value={name}
              maxLength={24}
              onChange={(event) => setName(event.target.value)}
              placeholder="Enter your name (2–24 chars)"
              autoComplete="nickname"
            />
          </div>
          <button type="submit" className="open-rooms-auto-btn" disabled={busy}>
            {joiningRoomId === "auto" ? "Finding a room…" : "Find me a room"}
            <ArrowRight size={16} />
          </button>
        </form>

        <aside className="open-rooms-fairness" aria-label="Fair mid-auction purse rule">
          <ShieldCheck size={16} aria-hidden="true" />
          <p>
            <strong>Fair mid-auction purse rule:</strong> Joining a live auction matches your untouched
            team&apos;s purse to the room&apos;s average remaining purse so nobody enters with an unfair
            budget advantage. Reconnecting or switching seats never creates extra money.
          </p>
        </aside>

        {error && (
          <p className="open-rooms-error" role="alert">
            {error}
          </p>
        )}

        {loading && rooms.length === 0 ? (
          <div className="open-rooms-grid" aria-busy="true" aria-label="Loading open rooms">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="open-room-card open-room-skeleton" aria-hidden="true">
                <div className="skeleton-line wide" />
                <div className="skeleton-line" />
                <div className="skeleton-line short" />
                <div className="skeleton-btn" />
              </div>
            ))}
          </div>
        ) : rooms.length === 0 ? (
          <div className="open-rooms-empty">
            <h2>No open rooms waiting right now</h2>
            <p>
              Click <strong>Find me a room</strong> above to start a new quick-play open room
              automatically, or create a custom room from the home lobby.
            </p>
            <div className="open-rooms-empty-actions">
              <button type="button" className="open-rooms-auto-btn" disabled={busy} onClick={() => void join()}>
                {joiningRoomId === "auto" ? "Creating room…" : "Find me a room"} <ArrowRight size={16} />
              </button>
              <Link href="/" className="open-rooms-secondary-link">
                Create custom room
              </Link>
            </div>
          </div>
        ) : (
          <div className="open-rooms-grid">
            {rooms.map((room) => {
              const autoStartCountdown = formatCountdown(room.autoStartAt, nowMs);
              const disbandCountdown = formatCountdown(room.waitingExpiresAt, nowMs);
              const statusLabel =
                room.status === "waiting"
                  ? room.autoStartAt
                    ? "Starting soon"
                    : "Waiting for players"
                  : room.paused
                    ? "Paused"
                    : "Auction live";
              const purseLabel =
                room.status === "waiting"
                  ? `Starting purse ${formatMoney(room.startingPurseLakh ?? room.averagePurseLakh)}`
                  : `Avg purse ${formatMoney(room.averagePurseLakh)}`;

              return (
                <article key={room.roomId} className="open-room-card">
                  <div className="open-room-top">
                    <strong>Room {room.roomId}</strong>
                    <span className={`open-room-status ${room.status === "waiting" ? "is-waiting" : room.paused ? "is-paused" : "is-live"}`}>
                      {statusLabel}
                    </span>
                  </div>

                  <div className="open-room-facts">
                    <span>
                      <Users size={15} aria-hidden="true" />
                      {room.players}/{room.capacity} managers · {room.freeTeams} free {room.freeTeams === 1 ? "team" : "teams"}
                    </span>
                    <span>
                      <Wallet size={15} aria-hidden="true" />
                      {purseLabel}
                    </span>
                    {room.status === "waiting" && autoStartCountdown && (
                      <span className="open-room-countdown is-starting">
                        <Clock size={14} aria-hidden="true" />
                        Auto-starts in {autoStartCountdown}
                      </span>
                    )}
                    {room.status === "waiting" && !autoStartCountdown && disbandCountdown && (
                      <span className="open-room-countdown is-expiring">
                        <Clock size={14} aria-hidden="true" />
                        Needs 2nd manager ({disbandCountdown} left)
                      </span>
                    )}
                  </div>

                  <p className="open-room-mode">
                    {formatModeLabel(room.auctionMode)} auction
                    {room.status !== "waiting" ? ` · Lot ${room.currentLot}` : ""}
                  </p>

                  <button
                    type="button"
                    className="open-room-join-btn"
                    disabled={busy}
                    onClick={() => void join(room.roomId)}
                  >
                    {joiningRoomId === room.roomId ? "Joining…" : "Join this room"}
                    <ArrowRight size={15} />
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
