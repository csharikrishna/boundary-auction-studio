"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { api, resolveSocketUrl } from "../lib/api";
import type { BidTickDelta, ChatMessage, RoomState } from "../lib/types";

type WsAck = { ok: boolean; error?: string; viewerSeatId?: string | null };

interface UseAuctionSocketArgs {
  normalizedRoomId: string;
  participantId: string;
  enabled: boolean;
  applyRoomState: (state: RoomState, reset?: boolean) => void;
  onViewerSeatId?: (seatId: string) => void;
  onSessionRevoked?: (message: string) => void;
  setRoom: React.Dispatch<React.SetStateAction<RoomState | null>>;
  showToast: (msg: string) => void;
}

export function useAuctionSocket({
  normalizedRoomId,
  participantId,
  enabled,
  applyRoomState,
  onViewerSeatId,
  onSessionRevoked,
  setRoom,
  showToast,
}: UseAuctionSocketArgs) {
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const versionRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const readAccessToken = () =>
      typeof window !== "undefined" ? window.sessionStorage.getItem(`boundary-access-${normalizedRoomId}`) || "" : "";

    const socket = io(resolveSocketUrl(), {
      transports: ["websocket", "polling"],
      reconnectionAttempts: 20,
      reconnectionDelay: 600,
      reconnectionDelayMax: 4000,
      timeout: 10000,
      withCredentials: false,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      versionRef.current = 0;
      socket.emit("room:join", { roomId: normalizedRoomId, participantId, roomAccessToken: readAccessToken() }, (ack?: WsAck) => {
        setConnected(Boolean(ack?.ok));
        if (ack?.viewerSeatId) onViewerSeatId?.(ack.viewerSeatId);
        if (!ack?.ok) showToast(ack?.error || "Could not join live room.");
      });
    });
    socket.on("disconnect", () => setConnected(false));
    versionRef.current = 0;
    socket.on("room:state", (state: RoomState) => {
      if (state.roomId !== normalizedRoomId || (state.version ?? 0) < versionRef.current) return;
      const initial=versionRef.current===0;
      versionRef.current = state.version ?? 0;
      applyRoomState(state, initial);
    });
    socket.on("room:bid_tick", (delta: BidTickDelta) => {
      if (delta.roomId !== normalizedRoomId || delta.version <= versionRef.current) return;
      if (!versionRef.current || delta.version !== versionRef.current + 1) {
        socket.emit("room:join", { roomId: normalizedRoomId, participantId, roomAccessToken: readAccessToken() });
        return;
      }
      versionRef.current = delta.version;
      setRoom((prev) => {
        if (!prev || prev.roomId !== delta.roomId || !prev.currentAuction) {
          return prev;
        }
        if (prev.version && delta.version <= prev.version) return prev;
        if (prev.version && delta.version !== prev.version + 1) {
          return prev;
        }
        const nextEvents =
          delta.topEvent && prev.events[0]?.id !== delta.topEvent.id
            ? [delta.topEvent, ...prev.events].slice(0, 40)
            : prev.events;
        return {
          ...prev,
          version: delta.version,
          serverNow: delta.serverNow,
          currentAuction: {
            ...prev.currentAuction,
            currentBidLakh: delta.currentBidLakh,
            nextBidLakh: delta.nextBidLakh,
            highestTeamCode: delta.highestTeamCode,
            bidCount: delta.bidCount,
            deadlineAt: delta.deadlineAt,
          },
          events: nextEvents,
          stats: prev.stats ? { ...prev.stats, totalBids: delta.totalBids } : prev.stats,
        };
      });

    });
    socket.on("room:chat", (msg: ChatMessage) => {
      setRoom((prev) => {
        if (!prev) return prev;
        const existing = prev.chat || [];
        if (existing.some((item) => item.id === msg.id)) return prev;
        return { ...prev, chat: [...existing, msg].slice(-60) };
      });
    });
    socket.on("room:error", (err: { message?: string; revoked?: boolean }) => {
      if (err?.revoked) {
        onSessionRevoked?.(err.message || "Your session was revoked.");
        return;
      }
      if (err?.message) showToast(err.message);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
      setConnected(false);
    };
  }, [enabled, normalizedRoomId, participantId, applyRoomState, onViewerSeatId, onSessionRevoked, setRoom, showToast]);

  const emitWsOrRest = useCallback(
    async (eventName: string, payload: Record<string, unknown>, restFallback: () => Promise<RoomState>) => {
      const socket = socketRef.current;
      if (socket && socket.connected && connected) {
        setBusy(true);
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => reject(new Error("ws-timeout")), 2500);
            socket.emit(eventName, payload, (ack?: WsAck) => {
              window.clearTimeout(timeout);
              if (ack && !ack.ok) reject(new Error(ack.error || "Action failed."));
              else resolve();
            });
          });
          return;
        } catch (err) {
          if (err instanceof Error && err.message === "ws-timeout") {
            showToast("Action confirmation lost. Refreshing room; check the result before retrying.");
            socket.emit("room:join", { roomId: normalizedRoomId, participantId, roomAccessToken: window.sessionStorage.getItem(`boundary-access-${normalizedRoomId}`) || "" });
          } else showToast(err instanceof Error ? err.message : "Action failed.");
          return;
        } finally {
          setBusy(false);
        }
      }

      setBusy(true);
      try {
        applyRoomState(await restFallback());
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Action failed.");
      } finally {
        setBusy(false);
      }
    },
    [applyRoomState, showToast, normalizedRoomId, participantId, connected],
  );

  const sendChatWsOrRest = useCallback(
    async (text: string) => {
      const socket = socketRef.current;
      if (socket && socket.connected && connected) {
        socket.emit("room:chat", { roomId: normalizedRoomId, participantId, message: text }, (ack?: WsAck) => {
          if (ack && !ack.ok) showToast(ack.error || "Could not send message.");
        });
        return;
      }
      try {
        const updated = await api.postChat(normalizedRoomId, { participantId, message: text });
        applyRoomState(updated);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Could not send message.");
      }
    },
    [normalizedRoomId, participantId, connected, applyRoomState, showToast],
  );

  const emitRoomJoin = useCallback(() => {
    socketRef.current?.emit("room:join", { roomId: normalizedRoomId, participantId }, (ack?: WsAck) => {
      if (ack?.viewerSeatId) onViewerSeatId?.(ack.viewerSeatId);
    });
  }, [normalizedRoomId, participantId, onViewerSeatId]);

  return { connected, busy, setBusy, emitWsOrRest, sendChatWsOrRest, emitRoomJoin };
}
