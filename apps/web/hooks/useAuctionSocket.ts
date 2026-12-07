"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { api, resolveSocketUrl } from "../lib/api";
import type { BidTickDelta, ChatMessage, RoomState } from "../lib/types";

type WsAck = { ok: boolean; error?: string; viewerSeatId?: string | null };

interface UseAuctionSocketArgs {
  normalizedRoomId: string;
  participantId: string;
  applyRoomState: (state: RoomState) => void;
  onViewerSeatId?: (seatId: string) => void;
  setRoom: React.Dispatch<React.SetStateAction<RoomState | null>>;
  showToast: (msg: string) => void;
}

export function useAuctionSocket({
  normalizedRoomId,
  participantId,
  applyRoomState,
  onViewerSeatId,
  setRoom,
  showToast,
}: UseAuctionSocketArgs) {
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    if (!participantId) return;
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
      setConnected(true);
      socket.emit("room:join", { roomId: normalizedRoomId, participantId }, (ack?: WsAck) => {
        if (ack?.viewerSeatId) onViewerSeatId?.(ack.viewerSeatId);
      });
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("room:state", (state: RoomState) => applyRoomState(state));
    socket.on("room:bid_tick", (delta: BidTickDelta) => {
      let needsResync = false;
      setRoom((prev) => {
        if (!prev || prev.roomId !== delta.roomId || !prev.currentAuction) {
          needsResync = true;
          return prev;
        }
        if (prev.version && delta.version <= prev.version) return prev;
        if (prev.version && delta.version !== prev.version + 1) {
          needsResync = true;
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
      if (needsResync) {
        socket.emit("room:join", { roomId: normalizedRoomId, participantId });
      }
    });
    socket.on("room:chat", (msg: ChatMessage) => {
      setRoom((prev) => {
        if (!prev) return prev;
        const existing = prev.chat || [];
        if (existing.some((item) => item.id === msg.id)) return prev;
        return { ...prev, chat: [...existing, msg].slice(-60) };
      });
    });
    socket.on("room:error", (err: { message?: string }) => {
      if (err?.message) showToast(err.message);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [normalizedRoomId, participantId, applyRoomState, onViewerSeatId, setRoom, showToast]);

  const emitWsOrRest = useCallback(
    async (eventName: string, payload: Record<string, unknown>, restFallback: () => Promise<RoomState>) => {
      const socket = socketRef.current;
      if (socket && socket.connected) {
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
          if (!(err instanceof Error && err.message === "ws-timeout")) {
            showToast(err instanceof Error ? err.message : "Action failed.");
            return;
          }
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
    [applyRoomState, showToast],
  );

  const sendChatWsOrRest = useCallback(
    async (text: string) => {
      const socket = socketRef.current;
      if (socket && socket.connected) {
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
    [normalizedRoomId, participantId, applyRoomState, showToast],
  );

  const emitRoomJoin = useCallback(() => {
    socketRef.current?.emit("room:join", { roomId: normalizedRoomId, participantId }, (ack?: WsAck) => {
      if (ack?.viewerSeatId) onViewerSeatId?.(ack.viewerSeatId);
    });
  }, [normalizedRoomId, participantId, onViewerSeatId]);

  return { connected, busy, setBusy, emitWsOrRest, sendChatWsOrRest, emitRoomJoin };
}
