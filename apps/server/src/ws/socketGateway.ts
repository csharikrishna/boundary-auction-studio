import type { Server, Socket } from "socket.io";
import { getParticipantTokenId, verifyParticipantCredential, verifyRoomAccessToken } from "../infra/participantSession.js";
import type { RoomCoordinator } from "../infra/roomCoordinator.js";
import type { AuctionEngine } from "../auction/engine.js";
import { getErrorMessage } from "../http/utils.js";
import {listSchema,updatePriceSchema,cancelSchema,buySchema,offerSchema,respondSchema,swapProposeSchema,swapRespondSchema} from "../auction/trading/schemas.js";

type SocketAck = (res: { ok: boolean; error?: string; requiresPasscode?: boolean; roomId?: string; version?: number; viewerSeatId?: string | null; disbanded?: boolean }) => void;

export function registerSocketGateway(
  io: Server,
  engine: AuctionEngine,
  restoreRoom?: (roomId: string) => Promise<void>,
  coordinator?: RoomCoordinator,
  onBroadcastBytes?: (bytes: number) => void,
): void {
  const roomCount = (roomId: string) => io.sockets.adapter.rooms.get(roomId)?.size || 0;
  const socketsByTokenId = new Map<string, Set<Socket>>();

  coordinator?.onTokenRevoked((tokenId, reason) => {
    const victims = socketsByTokenId.get(tokenId);
    if (!victims) return;
    const rotated = reason === "Session rotated";
    for (const victim of [...victims]) {
      victim.emit("room:error", rotated ? { message: "Session refreshed.", rotated: true } : { message: reason || "Session revoked.", revoked: true });
      victim.disconnect(true);
    }
    socketsByTokenId.delete(tokenId);
  });

  engine.on("update", (roomId: string, state: unknown) => {
    const count = roomCount(roomId);
    if (count > 0) {
      io.to(roomId).emit("room:state", state);
      if (onBroadcastBytes) onBroadcastBytes(Buffer.byteLength(JSON.stringify(state)) * count);
    }
    if (coordinator) void coordinator.publishFanout("update", roomId, state);
  });

  engine.on("bidTick", (roomId: string, delta: unknown) => {
    const count = roomCount(roomId);
    if (count > 0) {
      io.to(roomId).emit("room:bid_tick", delta);
      if (onBroadcastBytes) onBroadcastBytes(Buffer.byteLength(JSON.stringify(delta)) * count);
    }
    if (coordinator) void coordinator.publishFanout("bidTick", roomId, delta);
  });

  engine.on("lotDelta", (roomId: string, delta: unknown) => {
    const count = roomCount(roomId);
    if (count > 0) {
      io.to(roomId).emit("room:lot_delta", delta);
      if (onBroadcastBytes) onBroadcastBytes(Buffer.byteLength(JSON.stringify(delta)) * count);
    }
    if (coordinator) void coordinator.publishFanout("lotDelta", roomId, delta);
  });

  engine.on("presence", (roomId: string, delta: unknown) => {
    const count = roomCount(roomId);
    if (count > 0) {
      io.to(roomId).emit("room:presence", delta);
      if (onBroadcastBytes) onBroadcastBytes(Buffer.byteLength(JSON.stringify(delta)) * count);
    }
    if (coordinator) void coordinator.publishFanout("presence", roomId, delta);
  });

  engine.on("chat", (roomId: string, message: unknown) => {
    const count = roomCount(roomId);
    if (count > 0) {
      io.to(roomId).emit("room:chat", message);
      if (onBroadcastBytes) onBroadcastBytes(Buffer.byteLength(JSON.stringify(message)) * count);
    }
    if (coordinator) void coordinator.publishFanout("chat", roomId, message);
  });

  engine.on("disbanded", (roomId: string, payload: unknown) => {
    const count = roomCount(roomId);
    if (count > 0) {
      io.to(roomId).emit("room:disbanded", payload);
      if (onBroadcastBytes) onBroadcastBytes(Buffer.byteLength(JSON.stringify(payload)) * count);
    }
    if (coordinator) void coordinator.publishFanout("disbanded", roomId, payload);
  });

  const presence = new Map<string, Set<string>>();
  const spectators = new Map<string, Set<string>>();
  const emitSpectators = (roomId: string) => {
    io.to(roomId).emit("room:spectators", { roomId, spectatorCount: spectators.get(roomId)?.size || 0 });
  };
  const trackSpectator = (roomId: string, socketId: string) => {
    const set = spectators.get(roomId) || new Set<string>();
    if (!set.has(socketId)) {
      set.add(socketId);
      spectators.set(roomId, set);
      emitSpectators(roomId);
    }
  };
  const untrackSpectator = (roomId: string, socketId: string) => {
    const set = spectators.get(roomId);
    if (!set?.delete(socketId)) return;
    if (!set.size) spectators.delete(roomId);
    emitSpectators(roomId);
  };
  const participantWindows = new Map<string,{count:number;until:number}>();
  function allowParticipant(key:string):boolean {
    const now=Date.now();let entry=participantWindows.get(key);
    if(!entry||entry.until<=now){
      if(participantWindows.size>=2000)for(const [k,v] of participantWindows)if(v.until<=now)participantWindows.delete(k);
      if(!participantWindows.has(key)&&participantWindows.size>=2000)return false;
      entry={count:0,until:now+5000};participantWindows.set(key,entry);
    }
    if(entry.count>=30)return false;entry.count++;return true;
  }
  io.on("connection", (socket) => {
    if (io.engine.clientsCount > 1500) { socket.disconnect(true); return; }
    let boundRoomId = "";
    let boundParticipantId = "";
    let boundTokenId = "";
    let boundRoomAccessToken = "";
    let accessExpiryTimer: ReturnType<typeof setTimeout> | null = null;
    const stopAccessExpiry = () => { if (accessExpiryTimer) clearTimeout(accessExpiryTimer); accessExpiryTimer = null; };
    const expireSpectator = () => {
      socket.emit("room:error", { message: "Room access expired. Enter the passcode again.", requiresPasscode: true });
      socket.disconnect(true);
    };
    const armAccessExpiry = () => {
      stopAccessExpiry();
      const room = boundRoomId, token = boundRoomAccessToken;
      if (!token || boundParticipantId) return;
      const expiry = /^r2\.(\d{9,12})\./.exec(token);
      if (!expiry) return; // Legacy r1 retains its existing non-expiring semantics.
      const remaining = Number(expiry[1]) * 1000 - Date.now();
      if (remaining <= 0) { expireSpectator(); return; }
      accessExpiryTimer = setTimeout(() => {
        if (boundRoomId !== room || boundRoomAccessToken !== token || boundParticipantId) return;
        if (!verifyRoomAccessToken(room, token)) expireSpectator(); else armAccessExpiry();
      }, Math.min(remaining, 2_147_483_647));
      accessExpiryTimer.unref?.();
    };
    let joinGeneration = 0;
    let presenceHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
    const stopPresenceHeartbeat = () => {
      if (presenceHeartbeatTimer) {
        clearInterval(presenceHeartbeatTimer);
        presenceHeartbeatTimer = null;
      }
    };
    const actionTimestamps: number[] = [];
    const joinTimestamps: number[] = [];
    const presenceKey = (room: string, pid: string) => JSON.stringify([room, pid]);
    const untrackToken = () => {
      if (!boundTokenId) return;
      const set = socketsByTokenId.get(boundTokenId);
      set?.delete(socket);
      if (set && !set.size) socketsByTokenId.delete(boundTokenId);
      boundTokenId = "";
    };
    const setPresence=(room:string,pid:string,connected:boolean,releasedSocketId?:string)=>{
      const key = presenceKey(room,pid);
      const apply=()=>{const count=presence.get(key)?.size??0;if(connected?count>0:count===0)engine.setParticipantConnection(room,pid,connected);};
      const reconcile = async (attempt = 0): Promise<void> => {
        if (!engine.hasRoom(room) || Boolean(presence.get(key)?.size) !== connected) return;
        try {
          if (coordinator) {
            if (connected) {
              await coordinator.renewPresenceLease(room, pid, socket.id, 45_000);
              const seatId = engine.getSeatId(pid);
              const cur = (engine.getState(room).participants ?? []).find((p) => p.id === seatId);
              if (cur && !cur.connected) await coordinator.withRoomMutation(room, apply);
            } else {
              const remaining = releasedSocketId
                ? await coordinator.releasePresenceLease(room, pid, releasedSocketId)
                : await coordinator.countActivePresence(room, pid);
              if (remaining > 0 || Boolean(presence.get(key)?.size)) return;
              await coordinator.withRoomMutation(room, apply, {
                authorize: async () => {
                  if (Boolean(presence.get(key)?.size) || (await coordinator.countActivePresence(room, pid)) > 0) {
                    throw new Error("Presence still active.");
                  }
                },
              });
            }
          } else {
            apply();
          }
        } catch {
          if (attempt >= 5) { console.error("Room presence reconciliation exhausted:", room); return; }
          const timer = setTimeout(() => void reconcile(attempt + 1), Math.min(5000, 200 * 2 ** attempt));
          timer.unref();
        }
      };
      void reconcile();
    };
    const detach = () => {
      stopPresenceHeartbeat();
      stopAccessExpiry();
      boundRoomAccessToken = "";
      untrackToken();
      if (!boundRoomId) return;
      if (boundParticipantId) {
        const key = presenceKey(boundRoomId, boundParticipantId);
        const sockets = presence.get(key);
        sockets?.delete(socket.id);
        if (!sockets?.size) {
          presence.delete(key);
          setPresence(boundRoomId,boundParticipantId,false,socket.id);
        } else {
          void coordinator?.releasePresenceLease(boundRoomId, boundParticipantId, socket.id).catch(() => {});
        }
      } else {
        untrackSpectator(boundRoomId, socket.id);
      }
      void socket.leave(boundRoomId);
      boundRoomId = "";
      boundParticipantId = "";
    };
    const bidTimestamps: number[] = [];
    const chatTimestamps: number[] = [];

    const allowBurst = (bucket: number[], maxCount: number, windowMs: number) => {
      const now = Date.now();
      while (bucket.length && now - bucket[0] > windowMs) bucket.shift();
      if (bucket.length >= maxCount) return false;
      bucket.push(now);
      return true;
    };

    socket.on("room:join", async (payload: { roomId?: string; participantId?: string; roomAccessToken?: string }, ack?: SocketAck) => {
      if (!allowBurst(joinTimestamps, 10, 10000)) { ack?.({ ok: false, error: "Too many room joins." }); return; }
      const roomId = String(payload?.roomId || "STARTER").trim().toUpperCase();
      const rawPid = verifyParticipantCredential(roomId, payload?.participantId);
      const generation = ++joinGeneration;
      try {
        if (restoreRoom && !engine.hasRoom(roomId)) {
          await restoreRoom(roomId);
        }
        if (!engine.hasRoom(roomId) && coordinator && (await coordinator.isRoomDisbanded(roomId))) {
          const msg = "This open room was disbanded.";
          socket.emit("room:disbanded", { roomId, reason: msg, at: Date.now() });
          ack?.({ ok: false, error: msg, disbanded: true });
          return;
        }
        const member = () => engine.hasParticipant(roomId, rawPid);
        const participantId = rawPid && !(await coordinator?.isTokenRevoked(rawPid)) && (coordinator ? await coordinator.withRoomRead(roomId, member) : member()) ? rawPid : "";
        if (rawPid && !participantId) {
          const msg = "Your session has been revoked. Please rejoin the room.";
          socket.emit("room:error", { message: msg, revoked: true });
          ack?.({ ok: false, error: msg });
          return;
        }
        if (engine.hasRoom(roomId) && engine.isPrivateRoom(roomId) && !participantId && !verifyRoomAccessToken(roomId, payload?.roomAccessToken)) {
          const msg = "This room is private. Enter the room passcode first.";
          socket.emit("room:error", { message: msg, requiresPasscode: true });
          ack?.({ ok: false, error: msg, requiresPasscode: true });
          return;
        }
        if (generation !== joinGeneration || !socket.connected) return;
        // Existence is sufficient here; project the full state once, after binding.
        if (!engine.hasRoom(roomId)) throw new Error("Room not found.");
        if (boundRoomId !== roomId || boundParticipantId !== participantId) detach();
        boundRoomId = roomId;
        boundParticipantId = participantId;
        stopAccessExpiry();
        boundRoomAccessToken = !participantId && engine.isPrivateRoom(roomId) && typeof payload?.roomAccessToken === "string" ? payload.roomAccessToken : "";
        if (participantId) {
          boundTokenId = getParticipantTokenId(participantId);
          const set = socketsByTokenId.get(boundTokenId) || new Set<Socket>();
          set.add(socket);
          socketsByTokenId.set(boundTokenId, set);
        }
        await socket.join(roomId);
        if (generation !== joinGeneration || !socket.connected) return;
        if (participantId) {
          untrackSpectator(roomId, socket.id);
          const key = presenceKey(roomId, participantId);
          const sockets = presence.get(key) || new Set<string>();
          sockets.add(socket.id);
          presence.set(key, sockets);
          setPresence(roomId,participantId,true);
          stopPresenceHeartbeat();
          presenceHeartbeatTimer = setInterval(() => {
            if (!boundRoomId || !boundParticipantId) return;
            const activeRoom = boundRoomId;
            const activePid = boundParticipantId;
            void (async () => {
              const expired = !verifyParticipantCredential(activeRoom, activePid);
              const revoked = !expired && coordinator ? await coordinator.isTokenRevoked(activePid).catch(() => false) : false;
              const missing = !expired && !revoked && engine.hasRoom(activeRoom) && !engine.hasParticipant(activeRoom, activePid);
              if (expired || revoked || missing) {
                if (boundRoomId === activeRoom && boundParticipantId === activePid) {
                  socket.emit("room:error", { message: "Your session has expired or been revoked. Please rejoin the room.", revoked: true });
                  socket.disconnect(true);
                }
                return;
              }
              if (coordinator) {
                await coordinator.renewPresenceLease(activeRoom, activePid, socket.id, 45_000).catch(() => {});
              }
            })();
          }, 20_000);
          presenceHeartbeatTimer.unref?.();
        } else {
          if (engine.isPrivateRoom(roomId) && !verifyRoomAccessToken(roomId, boundRoomAccessToken)) { expireSpectator(); return; }
          trackSpectator(roomId, socket.id);
          armAccessExpiry();
          if (!socket.connected) return;
        }
        const fullState = { ...engine.getState(roomId, participantId || undefined), spectatorCount: spectators.get(roomId)?.size || 0 };
        socket.emit("room:state", fullState);
        ack?.({ ok: true, roomId: fullState.roomId, version: fullState.version, viewerSeatId: fullState.viewerSeatId ?? null });
      } catch (error) {
        const msg = getErrorMessage(error);
        socket.emit("room:error", { message: msg });
        ack?.({ ok: false, error: msg });
      }
    });

    // A resync is a read of the already-authorized binding, not another presence join.
    let resyncInFlight = false;
    const resyncTimestamps: number[] = [];
    socket.on("room:resync", async (_payload: { roomId?: string }, ack?: SocketAck) => {
      const room = boundRoomId, pid = boundParticipantId, generation = joinGeneration;
      if (!room || resyncInFlight || !allowBurst(resyncTimestamps, 5, 10000)) {
        ack?.({ ok: false, error: "Room resynchronization unavailable; retry shortly." });
        return;
      }
      resyncInFlight = true;
      try {
        const authorize = async () => {
          if (!socket.connected || generation !== joinGeneration || boundRoomId !== room || boundParticipantId !== pid) throw new Error("Socket binding changed.");
          if (pid && !verifyParticipantCredential(room, pid)) {
            socket.emit("room:error", { message: "Session expired. Please rejoin the room.", revoked: true });
            socket.disconnect(true);
            throw new Error("Session expired.");
          }
          if (pid && (!engine.hasParticipant(room,pid) || (coordinator && await coordinator.isTokenRevoked(pid)))) throw new Error("Session revoked.");
          if (!pid && engine.isPrivateRoom(room) && !verifyRoomAccessToken(room, boundRoomAccessToken)) throw new Error("Room access expired.");
          if (!socket.connected || generation !== joinGeneration || boundRoomId !== room || boundParticipantId !== pid) throw new Error("Socket binding changed.");
        };
        const read = () => ({ ...engine.getState(room, pid || undefined), spectatorCount: spectators.get(room)?.size || 0 });
        const state = coordinator ? await coordinator.withRoomRead(room, read, authorize) : (await authorize(), read());
        if (!socket.connected || generation !== joinGeneration || boundRoomId !== room || boundParticipantId !== pid) return;
        if (!pid && engine.isPrivateRoom(room) && !verifyRoomAccessToken(room, boundRoomAccessToken)) { expireSpectator(); return; }
        socket.emit("room:state", state);
        ack?.({ ok: true, roomId: state.roomId, version: state.version, viewerSeatId: state.viewerSeatId ?? null });
      } catch (error) {
        if (socket.connected && generation === joinGeneration && boundRoomId === room && !pid && engine.hasRoom(room) && engine.isPrivateRoom(room) && !verifyRoomAccessToken(room, boundRoomAccessToken)) {
          ack?.({ ok: false, error: "Room access expired.", requiresPasscode: true });
          expireSpectator();
        } else ack?.({ ok: false, error: getErrorMessage(error) });
      } finally {
        resyncInFlight = false;
      }
    });

    const runWsAction = (fn: () => void, ack?: SocketAck,trade=false,bid=false) => {
      const room=boundRoomId,pid=boundParticipantId,generation=joinGeneration;
      const checkBinding=()=>{if(!room||!pid||room!==boundRoomId||pid!==boundParticipantId||generation!==joinGeneration||!socket.connected)throw new Error("Socket room or session changed.");};
      void (async () => {
        try {
          if (!boundRoomId || !boundParticipantId) throw new Error("Join a team before performing this action.");
          if (!verifyParticipantCredential(boundRoomId, boundParticipantId) || (coordinator && (await coordinator.isTokenRevoked(boundParticipantId)))) {
            const msg = "Session expired or revoked.";
            socket.emit("room:error", { message: msg, revoked: true });
            ack?.({ ok: false, error: msg });
            setTimeout(() => socket.disconnect(true), 20).unref?.();
            return;
          }
          if (!allowBurst(actionTimestamps, 30, 5000) || !allowParticipant(presenceKey(boundRoomId, boundParticipantId))) throw new Error("Too many room actions.");
          const authorize=async()=>{checkBinding();if(!verifyParticipantCredential(room,pid)||(coordinator&&await coordinator.isTokenRevoked(pid)))throw new Error("Session revoked.");};
          const act=()=>{checkBinding();if(!engine.hasParticipant(room,pid))throw new Error("Session revoked.");fn();};
          if(coordinator){if(trade)await coordinator.withTradeMutation(room,act,authorize);else await coordinator.withRoomMutation(room,act,{authorize,bid});}
          else act();
          ack?.({ ok: true });
        } catch (error) {
          const msg = getErrorMessage(error);
          socket.emit("room:error", { message: msg });
          ack?.({ ok: false, error: msg });
        }
      })();
    };

    socket.on("auction:bid", (payload: { roomId?: string; teamCode?: string; participantId?: string; playerId?: string; amountLakh?: number }, ack?: SocketAck) => {
      if (!allowBurst(bidTimestamps, 12, 2000)) {
        ack?.({ ok: false, error: "Slow down — too many rapid bids." });
        return;
      }
      const actorPid = boundParticipantId;
      runWsAction(() => {
        if (typeof payload?.playerId !== "string" || typeof payload?.amountLakh !== "number" || !Number.isSafeInteger(payload.amountLakh)) throw new Error("Provide the current lot and bid price.");
        engine.bidRealtime(boundRoomId, String(payload?.teamCode || "").toUpperCase(), actorPid, {playerId:payload.playerId,amountLakh:payload.amountLakh});
      }, ack,false,true);
    });

    socket.on("room:chat", (payload: { roomId?: string; participantId?: string; message?: string }, ack?: SocketAck) => {
      if (!allowBurst(chatTimestamps, 5, 5000)) {
        ack?.({ ok: false, error: "Slow down — chat rate limit reached." });
        return;
      }
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.postChat(
          boundRoomId,
          actorPid,
          String(payload?.message || ""),
        );
      }, ack);
    });

    socket.on("room:start", (payload: { roomId?: string; participantId?: string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => { engine.start(boundRoomId, actorPid); }, ack);
    });
    socket.on("room:pause", (payload: { roomId?: string; participantId?: string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => { engine.pause(boundRoomId, actorPid); }, ack);
    });
    socket.on("room:resume", (payload: { roomId?: string; participantId?: string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => { engine.resume(boundRoomId, actorPid); }, ack);
    });
    socket.on("room:next", (payload: { roomId?: string; participantId?: string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => { engine.next(boundRoomId, actorPid); }, ack);
    });
    socket.on("room:skip", (payload: { roomId?: string; participantId?: string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => { engine.skip(boundRoomId, actorPid); }, ack);
    });
    socket.on("room:end", (payload: { roomId?: string; participantId?: string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => { engine.endAuction(boundRoomId, actorPid); }, ack);
    });
    socket.on("room:update_settings", (payload: { roomId?: string; bidTimerSeconds?: number; participantId?: string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.updateSettings(boundRoomId, {
          bidTimerSeconds: Number(payload?.bidTimerSeconds || 10),
          participantId: actorPid,
        });
      }, ack);
    });
    socket.on("room:add_team", (payload: { roomId?: string; code?: string; name?: string; color?: string; participantId?: string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.addExpansionTeam(boundRoomId, {
          code: String(payload?.code || ""),
          name: String(payload?.name || ""),
          color: payload?.color,
          participantId: actorPid,
        });
      }, ack);
    });

    socket.on("trade:list", (payload: {
      roomId?: string;
      sellerTeamCode?: string;
      playerId?: string;
      askingPriceLakh?: number;
      allowNegotiation?: boolean;
      note?: string;
      participantId?: string;
    }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.listPlayerForTrade(boundRoomId, {
          sellerTeamCode: String(payload?.sellerTeamCode || ""),
          playerId: String(payload?.playerId || ""),
          askingPriceLakh: Number(payload?.askingPriceLakh || 0),
          allowNegotiation: payload?.allowNegotiation,
          note: payload?.note,
          participantId: actorPid,
        });
      }, ack,true);
    });

    socket.on("trade:update_price", (payload: {
      roomId?: string;
      listingId?: string;
      sellerTeamCode?: string;
      expectedRevision?:string;
      askingPriceLakh?: number;
      allowNegotiation?: boolean;
      note?: string;
      participantId?: string;
    }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.updateTradeListingPrice(boundRoomId, {
          expectedRevision:payload?.expectedRevision,
          listingId: String(payload?.listingId || ""),
          sellerTeamCode: String(payload?.sellerTeamCode || ""),
          askingPriceLakh: Number(payload?.askingPriceLakh || 0),
          allowNegotiation: payload?.allowNegotiation,
          note: payload?.note,
          participantId: actorPid,
        });
      }, ack,true);
    });

    socket.on("trade:cancel", (payload: { roomId?: string; listingId?: string; sellerTeamCode?: string; participantId?: string;expectedRevision?:string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.cancelTradeListing(boundRoomId, {
          expectedRevision:payload?.expectedRevision,
          listingId: String(payload?.listingId || ""),
          sellerTeamCode: String(payload?.sellerTeamCode || ""),
          participantId: actorPid,
        });
      }, ack,true);
    });

    socket.on("trade:buy", (payload: { roomId?: string; listingId?: string; buyerTeamCode?: string; participantId?: string; expectedPriceLakh?:number; expectedRevision?:string }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.buyTradeListingDirect(boundRoomId, {
          expectedPriceLakh:payload?.expectedPriceLakh,expectedRevision:payload?.expectedRevision,
          listingId: String(payload?.listingId || ""),
          buyerTeamCode: String(payload?.buyerTeamCode || ""),
          participantId: actorPid,
        });
      }, ack,true);
    });

    socket.on("trade:offer", (payload: {
      roomId?: string;
      listingId?: string;
      buyerTeamCode?: string;
      expectedRevision?:string;
      expectedOfferRevision?:string;
      offerPriceLakh?: number;
      note?: string;
      participantId?: string;
    }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.submitTradeOffer(boundRoomId, {
          expectedRevision:payload?.expectedRevision,expectedOfferRevision:payload?.expectedOfferRevision,
          listingId: String(payload?.listingId || ""),
          buyerTeamCode: String(payload?.buyerTeamCode || ""),
          offerPriceLakh: Number(payload?.offerPriceLakh || 0),
          note: payload?.note,
          participantId: actorPid,
        });
      }, ack,true);
    });

    socket.on("trade:respond", (payload: {
      roomId?: string;
      listingId?: string;
      offerId?: string;
      actorTeamCode?: string;
      action?: "accept" | "counter" | "reject" | "withdraw" | "accept_counter" | "confirm" | "cancel_agreement";
      expectedPriceLakh?:number;expectedRevision?:string;
      counterPriceLakh?: number;
      participantId?: string;
    }, ack?: SocketAck) => {
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.respondToTradeOffer(boundRoomId, {
          expectedPriceLakh:payload?.expectedPriceLakh,expectedRevision:payload?.expectedRevision,
          listingId: String(payload?.listingId || ""),
          offerId: String(payload?.offerId || ""),
          actorTeamCode: String(payload?.actorTeamCode || ""),
          action: payload?.action || "reject",
          counterPriceLakh: payload?.counterPriceLakh !== undefined ? Number(payload.counterPriceLakh) : undefined,
          participantId: actorPid,
        });
      }, ack,true);
    });

    socket.on("swap:propose", (payload: { fromTeamCode?: string; fromPlayerId?: string; toTeamCode?: string; toPlayerId?: string; cashDeltaLakh?: number; reviewedTerms?:boolean; note?: string }, ack?: SocketAck) => {
      if (!boundRoomId) return ack?.({ ok: false, error: "Join a room first." });
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.proposeSwap(boundRoomId, {
          fromTeamCode: String(payload?.fromTeamCode || ""),
          fromPlayerId: String(payload?.fromPlayerId || ""),
          toTeamCode: String(payload?.toTeamCode || ""),
          toPlayerId: String(payload?.toPlayerId || ""),
          reviewedTerms:payload?.reviewedTerms===true,
          cashDeltaLakh: payload?.cashDeltaLakh ?? 0,
          note: payload?.note,
          participantId: actorPid,
        });
      }, ack,true);
    });

    socket.on("swap:respond", (payload: { swapId?: string; actorTeamCode?: string; action?: "accept" | "reject" | "cancel"; expectedRevision?: string }, ack?: SocketAck) => {
      if (!boundRoomId) return ack?.({ ok: false, error: "Join a room first." });
      const actorPid = boundParticipantId;
      runWsAction(() => {
        engine.respondToSwap(boundRoomId, {
          swapId: String(payload?.swapId || ""),
          actorTeamCode: String(payload?.actorTeamCode || ""),
          action: payload?.action || "reject",
          expectedRevision: payload?.expectedRevision,
          participantId: actorPid,
        });
      }, ack,true);
    });

    socket.use(([event, payload, ack], next) => {
      const reject = (message: string) => {
        if (typeof ack === "function") ack({ ok: false, error: message });
        else socket.emit("room:error", { message });
      };
      if (ack !== undefined && typeof ack !== "function") return reject("Invalid acknowledgement.");
      if (payload !== undefined && (typeof payload !== "object" || payload === null || Array.isArray(payload))) return reject("Invalid event payload.");
      if (event !== "room:join" && payload?.roomId && String(payload.roomId).trim().toUpperCase() !== boundRoomId) {
        return reject("Socket is bound to another room.");
      }
      const schemas:Record<string,{safeParse(input:unknown):{success:boolean}}>={"trade:list":listSchema,"trade:update_price":updatePriceSchema,"trade:cancel":cancelSchema,"trade:buy":buySchema,"trade:offer":offerSchema,"trade:respond":respondSchema,"swap:propose":swapProposeSchema,"swap:respond":swapRespondSchema};
      const schema=schemas[event];
      if(schema&&!schema.safeParse({...payload,participantId:undefined}).success)return reject("Invalid trade request or missing revision.");
      if(["trade:update_price","trade:cancel","trade:buy","trade:offer","trade:respond"].includes(event)&&(typeof payload?.listingId!=="string"||!payload.listingId||payload.listingId.length>120))return reject("Invalid listing ID.");
      if(event==="trade:respond"&&(typeof payload?.offerId!=="string"||!payload.offerId||payload.offerId.length>120))return reject("Invalid offer ID.");
      if(event==="swap:respond"&&(typeof payload?.swapId!=="string"||!payload.swapId||payload.swapId.length>120))return reject("Invalid swap ID.");
      next();
    });
    socket.on("error", (error) => { socket.emit("room:error", { message: getErrorMessage(error) }); });
    socket.on("disconnect", () => { joinGeneration++; detach(); });
  });
}
