"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { ApiError, api, resolveSocketUrl } from "../lib/api";
import { isBrowserOffline, shouldResyncAfterWake } from "../lib/roomRecovery";
import type { BidTickDelta, ChatMessage, LotStateDelta, PresenceDelta, RoomState } from "../lib/types";

type WsAck = {
  ok: boolean;
  error?: string;
  roomId?: string;
  version?: number;
  viewerSeatId?: string | null;
  disbanded?: boolean;
  requiresPasscode?: boolean;
};

interface UseAuctionSocketArgs {
  normalizedRoomId: string;
  participantId: string;
  enabled: boolean;
  applyRoomState: (state: RoomState, reset?: boolean) => void;
  onViewerSeatId?: (seatId: string) => void;
  onSessionRevoked?: (message: string) => void;
  onRoomDisbanded?: (reason: string) => void;
  onRoomAccessLost?: () => void;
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
  onRoomDisbanded,
  onRoomAccessLost,
  setRoom,
  getRoomState,
  showToast,
}: UseAuctionSocketArgs) {
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const staleRef = useRef(false);
  const resyncRef = useRef<(() => void) | null>(null);
  const joinRef = useRef<(() => void) | null>(null);
  const participantIdRef = useRef(participantId);
  const applyRoomStateRef = useRef(applyRoomState);
  const onViewerSeatIdRef = useRef(onViewerSeatId);
  const onSessionRevokedRef = useRef(onSessionRevoked);
  const onRoomDisbandedRef = useRef(onRoomDisbanded);
  const showToastRef = useRef(showToast);
  const onRoomAccessLostRef = useRef(onRoomAccessLost);

  participantIdRef.current = participantId;
  applyRoomStateRef.current = applyRoomState;
  onViewerSeatIdRef.current = onViewerSeatId;
  onSessionRevokedRef.current = onSessionRevoked;
  onRoomDisbandedRef.current = onRoomDisbanded;
  showToastRef.current = showToast;
  onRoomAccessLostRef.current = onRoomAccessLost;

  const readAccessToken = useCallback(
    () => (typeof window !== "undefined" ? window.sessionStorage.getItem(`boundary-access-${normalizedRoomId}`) || "" : ""),
    [normalizedRoomId],
  );

  useEffect(() => {
    if (!enabled) return;
    const socket = io(resolveSocketUrl(), {
      autoConnect: false,
      transports: ["websocket", "polling"],
      tryAllTransports: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 800,
      reconnectionDelayMax: 15000,
      randomizationFactor: 0.5,
      timeout: 10000,
      withCredentials: false,
    });
    socketRef.current = socket;

    let disposed = false;
    let resyncing = false;
    let initial = true;
    let generation = 0;
    let acceptedSnapshots = 0;
    let lastSnapshotRoomId = "";
    let lastSnapshotVersion = -1;
    let lastSnapshotViewerSeatId: string | null = null;
    let joinTimer: number | undefined;
    let recoveryTimer: number | undefined;
    let recoveryAttempts = 0;
    let pendingIdentity: string | null = null;
    let joinedIdentity: string | null = null;
    const isCorrelatedSnapshot = (baseline: number, ack?: WsAck) => {
      if (acceptedSnapshots <= baseline) return false;
      if (lastSnapshotRoomId !== normalizedRoomId) return false;
      if (ack?.roomId && ack.roomId !== normalizedRoomId) return false;
      if (typeof ack?.version === "number" && lastSnapshotVersion < ack.version) return false;
      if (ack && "viewerSeatId" in ack && (ack.viewerSeatId ?? null) !== lastSnapshotViewerSeatId) return false;
      return true;
    };
    const joinActiveRoom = () => {
      if (disposed || isBrowserOffline() || !socket.connected) return;
      const pid = participantIdRef.current;
      const access = readAccessToken();
      const identity = JSON.stringify([pid, access]);
      if (pendingIdentity === identity || joinedIdentity === identity) return;
      window.clearTimeout(joinTimer);
      window.clearTimeout(recoveryTimer);
      const snapshotAtJoin = acceptedSnapshots;
      const attempt = ++generation;
      pendingIdentity = identity;
      joinedIdentity = null;
      resyncing = false;
      staleRef.current = true;
      setConnected(false);
      socket.timeout(8000).emit("room:join",
        { roomId: normalizedRoomId, participantId: pid, roomAccessToken: access },
        (error: Error | null, ack?: WsAck) => {
          if (disposed || attempt !== generation || !socket.connected) return;
          pendingIdentity = null;
          if (!error && ack?.ok && isCorrelatedSnapshot(snapshotAtJoin, ack)) {
            joinedIdentity = identity;
            staleRef.current = false;
            setConnected(true);
            onViewerSeatIdRef.current?.(ack.viewerSeatId ?? "");
            return;
          }
          // Retry lost acknowledgements only, not authorization failures.
          if (error || ack?.ok) joinTimer = window.setTimeout(joinActiveRoom, 1500 + Math.random() * 1000);
          else if (ack?.requiresPasscode) onRoomAccessLostRef.current?.();
          else if (ack?.disbanded) onRoomDisbandedRef.current?.(ack.error || "This open room was disbanded.");
          else showToastRef.current(ack?.error || "Could not join live room.");
        });
    };
    joinRef.current = () => {
      if (disposed || isBrowserOffline()) return;
      if (!socket.connected && !socket.active) socket.connect();
      else joinActiveRoom();
    };
    const resync = () => {
      if (disposed || isBrowserOffline() || resyncing || !socket.connected || !joinedIdentity || pendingIdentity) return;
      resyncing = true;
      staleRef.current = true;
      setConnected(false);
      window.clearTimeout(recoveryTimer);
      const attempt = generation;
      const snapshotAtRequest = acceptedSnapshots;
      socket.timeout(5000).emit("room:resync", { roomId: normalizedRoomId }, (error: Error | null, ack?: WsAck) => {
        if (disposed || attempt !== generation) return;
        if (!error && ack?.ok && socket.connected && isCorrelatedSnapshot(snapshotAtRequest, ack)) {
          resyncing = false;
          recoveryAttempts = 0;
          staleRef.current = false;
          setConnected(true);
          return;
        }
        // GET never repeats a mutation. On failure resume polling and retry live recovery.
        void api.room(normalizedRoomId).then(state => {
          if (disposed || attempt !== generation) return;
          const current = getRoomState();
          if (state.roomId !== normalizedRoomId || (current?.version ?? 0) > (state.version ?? 0)) throw new Error("Stale recovery snapshot");
          applyRoomStateRef.current(state, true);
          // REST proves a usable snapshot, not a healthy live subscription.
          staleRef.current = false;
          setConnected(false);
          recoveryAttempts++;
          recoveryTimer = window.setTimeout(resync, Math.min(15000, 1000 * 2 ** Math.min(recoveryAttempts, 4)));
        }).catch(error => {
          if (disposed || attempt !== generation) return;
          if (error instanceof ApiError && (error.disbanded || error.status === 410)) { onRoomDisbandedRef.current?.(error.message); return; }
          if (error instanceof ApiError && error.requiresPasscode) { onRoomAccessLostRef.current?.(); return; }
          if (error instanceof ApiError && error.revoked) { onSessionRevokedRef.current?.(error.message); return; }
          setConnected(false);
          recoveryAttempts++;
          recoveryTimer = window.setTimeout(resync, Math.min(15000, 1000 * 2 ** Math.min(recoveryAttempts, 4)));
        }).finally(() => { if (attempt === generation) resyncing = false; });
      });
    };
    resyncRef.current = resync;
    socket.on("connect", () => {
      initial = true;
      joinActiveRoom();
    });
    socket.on("disconnect", () => {
      generation++;
      window.clearTimeout(joinTimer);
      window.clearTimeout(recoveryTimer);
      recoveryAttempts = 0;
      pendingIdentity = joinedIdentity = null;
      resyncing = false;
      staleRef.current = true;
      if (!disposed) setConnected(false);
    });
    socket.on("room:state", (state: RoomState) => {
      const current = getRoomState();
      if (state.roomId !== normalizedRoomId || (current?.roomId === state.roomId && (state.version ?? 0) < (current.version ?? 0))) return;
      applyRoomStateRef.current(state, initial);
      acceptedSnapshots++;
      lastSnapshotRoomId = state.roomId;
      lastSnapshotVersion = state.version ?? 0;
      lastSnapshotViewerSeatId = state.viewerSeatId ?? null;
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
          ...(delta.lastMeaningfulActivityAt !== undefined ? { lastMeaningfulActivityAt: delta.lastMeaningfulActivityAt ?? undefined } : {}),
          ...(delta.inactivityWarningAt !== undefined ? { inactivityWarningAt: delta.inactivityWarningAt } : {}),
          ...(delta.inactivityPauseAt !== undefined ? { inactivityPauseAt: delta.inactivityPauseAt } : {}),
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
    socket.on("room:lot_delta", (delta: LotStateDelta) => {
      if (delta.roomId !== normalizedRoomId) return;
      const current = getRoomState();
      const version = current?.roomId === delta.roomId ? current.version ?? 0 : 0;
      if (delta.version <= version) return;
      if (!version || delta.version !== version + 1) {
        resync();
        return;
      }
      setRoom((prev) => {
        if (!prev || prev.roomId !== delta.roomId) return prev;
        if (prev.version && delta.version <= prev.version) return prev;
        if (prev.version && delta.version !== prev.version + 1) return prev;
        const nextEvents =
          delta.topEvent && prev.events[0]?.id !== delta.topEvent.id
            ? [delta.topEvent, ...prev.events].slice(0, 40)
            : prev.events;
        const nextTeams = delta.soldPurchase
          ? prev.teams.map((t) =>
              t.code === delta.soldPurchase!.teamCode
                ? {
                    ...t,
                    purseLakh: delta.soldPurchase!.purseLakh,
                    spentLakh: delta.soldPurchase!.spentLakh,
                    squad: [...t.squad, delta.soldPurchase!.purchase],
                  }
                : t,
            )
          : prev.teams;
        return {
          ...prev,
          version: delta.version,
          poolVersion: delta.poolVersion,
          serverNow: delta.serverNow,
          status: delta.status,
          paused: delta.paused,
          pausedRemainingMs: delta.pausedRemainingMs,
          ...(delta.lastMeaningfulActivityAt !== undefined ? { lastMeaningfulActivityAt: delta.lastMeaningfulActivityAt ?? undefined } : {}),
          ...(delta.pausedReason !== undefined ? { pausedReason: delta.pausedReason } : {}),
          ...(delta.inactivityWarningAt !== undefined ? { inactivityWarningAt: delta.inactivityWarningAt } : {}),
          ...(delta.inactivityPauseAt !== undefined ? { inactivityPauseAt: delta.inactivityPauseAt } : {}),
          ...(delta.disbandAt !== undefined ? { disbandAt: delta.disbandAt } : {}),
          readyAdvanceAt: delta.readyAdvanceAt,
          currentPlayerIndex: delta.currentPlayerIndex,
          currentAuction: delta.currentAuction,
          lastLot: delta.lastLot,
          ...(delta.upcomingPlayers !== undefined ? { upcomingPlayers: delta.upcomingPlayers } : {}),
          ...(delta.bidTimerSeconds !== undefined ? { settings: { ...prev.settings, bidTimerSeconds: delta.bidTimerSeconds } } : {}),
          teams: nextTeams,
          events: nextEvents,
          ...(delta.stats ? { stats: delta.stats } : {}),
        };
      });
    });
    socket.on("room:presence", (delta: PresenceDelta) => {
      if (delta.roomId !== normalizedRoomId) return;
      const current = getRoomState();
      const version = current?.roomId === delta.roomId ? current.version ?? 0 : 0;
      if (delta.version <= version) return;
      if (!version || delta.version !== version + 1) {
        resync();
        return;
      }
      setRoom((prev) => {
        if (!prev || prev.roomId !== delta.roomId) return prev;
        if (prev.version && delta.version <= prev.version) return prev;
        if (prev.version && delta.version !== prev.version + 1) return prev;
        return {
          ...prev,
          version: delta.version,
          serverNow: delta.serverNow,
          participants: delta.participants,
          hostParticipantId: delta.hostParticipantId,
          ...(delta.allDisconnectedAt !== undefined ? { allDisconnectedAt: delta.allDisconnectedAt } : {}),
          ...(delta.disbandAt !== undefined ? { disbandAt: delta.disbandAt } : {}),
          ...(delta.autoStartAt !== undefined ? { autoStartAt: delta.autoStartAt } : {}),
          ...(delta.waitingExpiresAt !== undefined ? { waitingExpiresAt: delta.waitingExpiresAt } : {}),
        };
      });
    });
    socket.on("room:chat", (msg: ChatMessage) => {
      if (msg.roomId && msg.roomId !== normalizedRoomId) return;
      const current = getRoomState();
      if (msg.roomVersion !== undefined && (!current?.version || msg.roomVersion > current.version + 1)) {
        resync();
        return;
      }
      setRoom((prev) => {
        if (!prev || prev.roomId !== normalizedRoomId) return prev;
        if (msg.roomVersion !== undefined && prev.version && msg.roomVersion <= prev.version) return prev;
        if (msg.roomVersion !== undefined && msg.roomVersion !== (prev.version ?? 0) + 1) return prev;
        const existing = prev.chat || [];
        const chat = existing.some(item => item.id === msg.id) ? existing : [...existing, msg].slice(-60);
        return { ...prev, chat, ...(msg.roomVersion !== undefined ? { version: msg.roomVersion, poolVersion: msg.roomPoolVersion ?? prev.poolVersion } : {}) };
      });
    });
    socket.on("room:spectators", (payload: { roomId?: string; spectatorCount?: number }) => {
      if (payload?.roomId !== normalizedRoomId || typeof payload.spectatorCount !== "number") return;
      setRoom((prev) => (prev && prev.roomId === normalizedRoomId ? { ...prev, spectatorCount: payload.spectatorCount } : prev));
    });
    socket.on("room:error", (err: { message?: string; revoked?: boolean; rotated?: boolean; requiresPasscode?: boolean }) => {
      if (err?.requiresPasscode) { staleRef.current = true; setConnected(false); onRoomAccessLostRef.current?.(); return; }
      if (err?.rotated) {
        // Rotation explicitly disconnects the old socket. Resolve the saved or
        // prepared identity before binding again; never rejoin with the old key.
        staleRef.current = true;
        setConnected(false);
        onSessionRevokedRef.current?.("Session refreshed. Reconnecting your seat.");
        return;
      }
      if (err?.revoked) {
        onSessionRevokedRef.current?.(err.message || "Your session was revoked.");
        return;
      }
      if (err?.message) showToastRef.current(err.message);
    });
    socket.on("room:disbanded", (payload: { roomId?: string; reason?: string }) => {
      if (payload?.roomId && payload.roomId !== normalizedRoomId) return;
      onRoomDisbandedRef.current?.(payload?.reason || "This open room was disbanded because not enough managers remained.");
    });

    // A sleeping browser may miss events while its transport still looks connected.
    let hiddenAt: number | null = document.hidden ? Date.now() : null;
    const wake = () => {
      if (disposed || isBrowserOffline()) return;
      if (!socket.connected) socket.connect();
      else if (joinedIdentity) resync();
      else joinActiveRoom();
    };
    const offline = () => {
      staleRef.current = true;
      setConnected(false);
      socket.disconnect();
    };
    const visible = () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      const refresh = shouldResyncAfterWake(hiddenAt, Date.now());
      hiddenAt = null;
      if (refresh || !socket.connected) wake();
    };
    const pageShown = (event: PageTransitionEvent) => { if (event.persisted) wake(); };
    window.addEventListener("online", wake);
    window.addEventListener("offline", offline);
    window.addEventListener("pageshow", pageShown);
    document.addEventListener("visibilitychange", visible);
    if (!isBrowserOffline()) socket.connect();
    else staleRef.current = true;

    return () => {
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", offline);
      window.removeEventListener("pageshow", pageShown);
      document.removeEventListener("visibilitychange", visible);
      disposed = true;
      generation++;
      window.clearTimeout(joinTimer);
      window.clearTimeout(recoveryTimer);
      joinRef.current = null;
      resyncRef.current = null;
      socket.disconnect();
      socketRef.current = null;
      setConnected(false);
    };
  }, [enabled, normalizedRoomId, readAccessToken, setRoom, getRoomState]);

  useEffect(() => {
    if (enabled) joinRef.current?.();
  }, [enabled, normalizedRoomId, participantId, readAccessToken]);

  const emitWsOrRest = useCallback(
    async (eventName: string, payload: Record<string, unknown>, restFallback: () => Promise<RoomState>) => {
      const socket = socketRef.current;
      if (isBrowserOffline()) { showToast("You are offline. Reconnect before performing an action."); return false; }
      if (staleRef.current) {
        if (socket?.connected) resyncRef.current?.();
        else {
          try {
            const state = await api.room(normalizedRoomId);
            const current = getRoomState();
            if (state.roomId !== normalizedRoomId || (current?.roomId === state.roomId && (state.version ?? 0) < (current.version ?? 0))) throw new Error("Stale recovery snapshot");
            applyRoomState(state, true);
          }
          catch { showToast("Room state unavailable. Reconnect before retrying."); return false; }
          staleRef.current = false;
        }
        showToast("Room state refreshed or refreshing. Review the latest state before retrying.");
        return false;
      }
      if (socket && socket.connected && connected) {
        setBusy(true);
        try {
          await new Promise<void>((resolve, reject) => {
            // Do not buffer gameplay commands for automatic replay on reconnect.
            socket.volatile.timeout(2500).emit(eventName, payload, (error: Error | null, ack?: WsAck) => {
              if (error) return reject(new Error("ws-timeout"));
              if (!ack?.ok) reject(new Error(ack?.error || "Action confirmation missing. Refresh and check the result."));
              else resolve();
            });
          });
          return true;
        } catch (err) {
          if (err instanceof Error && err.message === "ws-timeout") {
            staleRef.current = true;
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
        if (err instanceof ApiError) {
          if (err.revoked) {
            onSessionRevokedRef.current?.(err.message || "Your session was revoked.");
            return false;
          }
          if (err.disbanded) {
            onRoomDisbandedRef.current?.(err.message || "This open room was disbanded.");
            return false;
          }
        }
        if (!(err instanceof ApiError) || err.status >= 500) {
          staleRef.current = true;
          resyncRef.current?.();
        }
        showToast(err instanceof Error ? err.message : "Action failed.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [applyRoomState, showToast, normalizedRoomId, participantId, connected, readAccessToken, getRoomState],
  );

  const sendChatWsOrRest = useCallback(
    async (text: string) => {
      const socket = socketRef.current;
      if (isBrowserOffline()) { showToast("You are offline. Chat was not sent."); return; }
      if (staleRef.current) { resyncRef.current?.(); showToast("Room is recovering. Review the latest state before sending."); return; }
      if (socket && socket.connected && connected) {
        socket.volatile.timeout(2500).emit("room:chat", { roomId: normalizedRoomId, participantId, message: text }, (error: Error | null, ack?: WsAck) => {
          if (error) { staleRef.current = true; resyncRef.current?.(); showToast("Chat confirmation lost. Check the conversation before retrying."); }
          else if (!ack?.ok) showToast(ack?.error || "Could not confirm message.");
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
    joinRef.current?.();
  }, []);

  return { connected, busy, setBusy, emitWsOrRest, sendChatWsOrRest, emitRoomJoin };
}
