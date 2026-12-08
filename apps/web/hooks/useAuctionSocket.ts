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
  getRoomState: () => RoomState | null;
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
  getRoomState,
  showToast,
}: UseAuctionSocketArgs) {
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const resyncRef = useRef<(() => void) | null>(null);
  const participantIdRef = useRef(participantId);
  const applyRoomStateRef = useRef(applyRoomState);
  const onViewerSeatIdRef = useRef(onViewerSeatId);
  const onSessionRevokedRef = useRef(onSessionRevoked);
  const showToastRef = useRef(showToast);

  participantIdRef.current = participantId;
  applyRoomStateRef.current = applyRoomState;
  onViewerSeatIdRef.current = onViewerSeatId;
  onSessionRevokedRef.current = onSessionRevoked;
  showToastRef.current = showToast;

  const readAccessToken = useCallback(
    () => (typeof window !== "undefined" ? window.sessionStorage.getItem(`boundary-access-${normalizedRoomId}`) || "" : ""),
    [normalizedRoomId],
  );

  useEffect(() => {
    if (!enabled) return;
    const socket = io(resolveSocketUrl(), {
      transports: ["websocket", "polling"],
      reconnectionAttempts: 20,
      reconnectionDelay: 600,
      reconnectionDelayMax: 4000,
      timeout: 10000,
      withCredentials: false,
    });
    socketRef.current = socket;

    const joinActiveRoom = () => {
      socket.emit(
        "room:join",
        { roomId: normalizedRoomId, participantId: participantIdRef.current, roomAccessToken: readAccessToken() },
        (ack?: WsAck) => {
          setConnected(Boolean(ack?.ok));
          if (ack?.viewerSeatId) onViewerSeatIdRef.current?.(ack.viewerSeatId);
          if (!ack?.ok) showToastRef.current(ack?.error || "Could not join live room.");
        },
      );
    };

    let disposed = false;
    let resyncing = false;
    let initial = true;
    const resync = () => {
      if (disposed || resyncing || !socket.connected) return;
      resyncing = true;
      socket.timeout(5000).emit("room:resync", { roomId: normalizedRoomId }, (error: Error | null, ack?: WsAck) => {
        if (disposed) return;
        if (!error && ack?.ok) { resyncing = false; return; }
        // Compatibility with an older backend during deployment; GET never repeats a mutation.
        void api.room(normalizedRoomId).then(state => {
          if (!disposed) applyRoomStateRef.current(state, true);
        }).catch(() => undefined).finally(() => { resyncing = false; });
      });
    };
    resyncRef.current = resync;
    socket.on("connect", () => {
      initial = true;
      joinActiveRoom();
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("room:state", (state: RoomState) => {
      const current = getRoomState();
      if (state.roomId !== normalizedRoomId || (current?.roomId === state.roomId && (state.version ?? 0) < (current.version ?? 0))) return;
      applyRoomStateRef.current(state, initial);
      initial = false;
    });
    socket.on("room:bid_tick", (delta: BidTickDelta) => {
      if (delta.roomId !== normalizedRoomId) return;
      const current = getRoomState();
      const version = current?.roomId === delta.roomId ? current.version ?? 0 : 0;
      if (delta.version <= version) return;
      if (!current?.currentAuction || !version || delta.version !== version + 1) {
        resync();
        return;
      }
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
          auctionBidCounts:delta.auctionBidCounts??prev.auctionBidCounts,
          stats: prev.stats ? { ...prev.stats, totalBids: delta.totalBids } : prev.stats,
        };
      });

    });
    socket.on("room:chat", (msg: ChatMessage) => {
      setRoom((prev) => {
        if (!prev || prev.roomId !== normalizedRoomId) return prev;
        const existing = prev.chat || [];
        if (existing.some((item) => item.id === msg.id)) return prev;
        return { ...prev, chat: [...existing, msg].slice(-60) };
      });
    });
    socket.on("room:error", (err: { message?: string; revoked?: boolean }) => {
      if (err?.revoked) {
        onSessionRevokedRef.current?.(err.message || "Your session was revoked.");
        return;
      }
      if (err?.message) showToastRef.current(err.message);
    });

    return () => {
      disposed = true;
      resyncRef.current = null;
      socket.disconnect();
      socketRef.current = null;
      setConnected(false);
    };
  }, [enabled, normalizedRoomId, readAccessToken, setRoom, getRoomState]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!enabled || !socket || !socket.connected) return;
    socket.emit(
      "room:join",
      { roomId: normalizedRoomId, participantId, roomAccessToken: readAccessToken() },
      (ack?: WsAck) => {
        setConnected(Boolean(ack?.ok));
        if (ack?.viewerSeatId) onViewerSeatIdRef.current?.(ack.viewerSeatId);
      },
    );
  }, [enabled, normalizedRoomId, participantId, readAccessToken]);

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
              if (!ack?.ok) reject(new Error(ack?.error || "Action confirmation missing. Refresh and check the result."));
              else resolve();
            });
          });
          return true;
        } catch (err) {
          if (err instanceof Error && err.message === "ws-timeout") {
            showToast("Action confirmation lost. Refreshing room; check the result before retrying.");
            resyncRef.current?.();
          } else showToast(err instanceof Error ? err.message : "Action failed.");
          return false;
        } finally {
          setBusy(false);
        }
      }

      setBusy(true);
      try {
        applyRoomState(await restFallback());
        return true;
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Action failed.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [applyRoomState, showToast, normalizedRoomId, participantId, connected, readAccessToken],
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
    socketRef.current?.emit(
      "room:join",
      { roomId: normalizedRoomId, participantId, roomAccessToken: readAccessToken() },
      (ack?: WsAck) => {
        if (ack?.viewerSeatId) onViewerSeatId?.(ack.viewerSeatId);
      },
    );
  }, [normalizedRoomId, participantId, onViewerSeatId, readAccessToken]);

  return { connected, busy, setBusy, emitWsOrRest, sendChatWsOrRest, emitRoomJoin };
}
