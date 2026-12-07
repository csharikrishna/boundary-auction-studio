import type { Server } from "socket.io";
import type { AuctionEngine } from "../auction/engine.js";
import { getErrorMessage } from "../http/utils.js";

type SocketAck = (res: { ok: boolean; error?: string }) => void;

export function registerSocketGateway(
  io: Server,
  engine: AuctionEngine,
  restoreRoom?: (roomId: string) => Promise<void>,
): void {
  const hasListeners = (roomId: string) => (io.sockets.adapter.rooms.get(roomId)?.size || 0) > 0;

  engine.on("update", (roomId: string, state: unknown) => {
    if (hasListeners(roomId)) io.to(roomId).emit("room:state", state);
  });

  engine.on("bidTick", (roomId: string, delta: unknown) => {
    if (hasListeners(roomId)) io.to(roomId).emit("room:bid_tick", delta);
  });

  engine.on("chat", (roomId: string, message: unknown) => {
    if (hasListeners(roomId)) io.to(roomId).emit("room:chat", message);
  });

  io.on("connection", (socket) => {
    let boundRoomId = "";
    let boundParticipantId = "";
    const bidTimestamps: number[] = [];
    const chatTimestamps: number[] = [];

    const allowBurst = (bucket: number[], maxCount: number, windowMs: number) => {
      const now = Date.now();
      while (bucket.length && now - bucket[0] > windowMs) bucket.shift();
      if (bucket.length >= maxCount) return false;
      bucket.push(now);
      return true;
    };

    socket.on("room:join", async (payload: { roomId?: string; participantId?: string }, ack?: SocketAck) => {
      const roomId = String(payload?.roomId || "STARTER").toUpperCase();
      const participantId = String(payload?.participantId || "").trim();
      try {
        if (restoreRoom && !engine.hasRoom(roomId)) {
          await restoreRoom(roomId);
        }
        if (boundRoomId && boundRoomId !== roomId) socket.leave(boundRoomId);
        boundRoomId = roomId;
        boundParticipantId = participantId;
        socket.join(roomId);
        if (participantId) engine.setParticipantConnection(roomId, participantId, true);
        socket.emit("room:state", engine.getState(roomId));
        ack?.({ ok: true });
      } catch (error) {
        const msg = getErrorMessage(error);
        socket.emit("room:error", { message: msg });
        ack?.({ ok: false, error: msg });
      }
    });

    const runWsAction = (fn: () => void, ack?: SocketAck) => {
      try {
        fn();
        ack?.({ ok: true });
      } catch (error) {
        const msg = getErrorMessage(error);
        socket.emit("room:error", { message: msg });
        ack?.({ ok: false, error: msg });
      }
    };

    socket.on("auction:bid", (payload: { roomId?: string; teamCode?: string }, ack?: SocketAck) => {
      if (!allowBurst(bidTimestamps, 12, 2000)) {
        ack?.({ ok: false, error: "Slow down — too many rapid bids." });
        return;
      }
      runWsAction(() => {
        engine.bid(String(payload?.roomId || boundRoomId || "STARTER"), String(payload?.teamCode || ""));
      }, ack);
    });

    socket.on("room:chat", (payload: { roomId?: string; participantId?: string; message?: string }, ack?: SocketAck) => {
      if (!allowBurst(chatTimestamps, 5, 5000)) {
        ack?.({ ok: false, error: "Slow down — chat rate limit reached." });
        return;
      }
      runWsAction(() => {
        engine.postChat(
          String(payload?.roomId || boundRoomId || "STARTER"),
          String(payload?.participantId || boundParticipantId || ""),
          String(payload?.message || ""),
        );
      }, ack);
    });

    socket.on("room:start", (payload: { roomId?: string }, ack?: SocketAck) => {
      runWsAction(() => { engine.start(String(payload?.roomId || boundRoomId || "STARTER")); }, ack);
    });
    socket.on("room:pause", (payload: { roomId?: string }, ack?: SocketAck) => {
      runWsAction(() => { engine.pause(String(payload?.roomId || boundRoomId || "STARTER")); }, ack);
    });
    socket.on("room:resume", (payload: { roomId?: string }, ack?: SocketAck) => {
      runWsAction(() => { engine.resume(String(payload?.roomId || boundRoomId || "STARTER")); }, ack);
    });
    socket.on("room:next", (payload: { roomId?: string }, ack?: SocketAck) => {
      runWsAction(() => { engine.next(String(payload?.roomId || boundRoomId || "STARTER")); }, ack);
    });
    socket.on("room:skip", (payload: { roomId?: string }, ack?: SocketAck) => {
      runWsAction(() => { engine.skip(String(payload?.roomId || boundRoomId || "STARTER")); }, ack);
    });
    socket.on("room:end", (payload: { roomId?: string }, ack?: SocketAck) => {
      runWsAction(() => { engine.endAuction(String(payload?.roomId || boundRoomId || "STARTER")); }, ack);
    });
    socket.on("room:update_settings", (payload: { roomId?: string; bidTimerSeconds?: number; participantId?: string }, ack?: SocketAck) => {
      runWsAction(() => {
        engine.updateSettings(String(payload?.roomId || boundRoomId || "STARTER"), {
          bidTimerSeconds: Number(payload?.bidTimerSeconds || 10),
          participantId: String(payload?.participantId || boundParticipantId || ""),
        });
      }, ack);
    });
    socket.on("room:add_team", (payload: { roomId?: string; code?: string; name?: string; color?: string }, ack?: SocketAck) => {
      runWsAction(() => {
        engine.addExpansionTeam(String(payload?.roomId || boundRoomId || "STARTER"), {
          code: String(payload?.code || ""),
          name: String(payload?.name || ""),
          color: payload?.color,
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
      runWsAction(() => {
        engine.listPlayerForTrade(String(payload?.roomId || boundRoomId || "STARTER"), {
          sellerTeamCode: String(payload?.sellerTeamCode || ""),
          playerId: String(payload?.playerId || ""),
          askingPriceLakh: Number(payload?.askingPriceLakh || 0),
          allowNegotiation: payload?.allowNegotiation,
          note: payload?.note,
          participantId: String(payload?.participantId || boundParticipantId || ""),
        });
      }, ack);
    });

    socket.on("trade:update_price", (payload: {
      roomId?: string;
      listingId?: string;
      sellerTeamCode?: string;
      askingPriceLakh?: number;
      allowNegotiation?: boolean;
      note?: string;
      participantId?: string;
    }, ack?: SocketAck) => {
      runWsAction(() => {
        engine.updateTradeListingPrice(String(payload?.roomId || boundRoomId || "STARTER"), {
          listingId: String(payload?.listingId || ""),
          sellerTeamCode: String(payload?.sellerTeamCode || ""),
          askingPriceLakh: Number(payload?.askingPriceLakh || 0),
          allowNegotiation: payload?.allowNegotiation,
          note: payload?.note,
          participantId: String(payload?.participantId || boundParticipantId || ""),
        });
      }, ack);
    });

    socket.on("trade:cancel", (payload: { roomId?: string; listingId?: string; sellerTeamCode?: string; participantId?: string }, ack?: SocketAck) => {
      runWsAction(() => {
        engine.cancelTradeListing(String(payload?.roomId || boundRoomId || "STARTER"), {
          listingId: String(payload?.listingId || ""),
          sellerTeamCode: String(payload?.sellerTeamCode || ""),
          participantId: String(payload?.participantId || boundParticipantId || ""),
        });
      }, ack);
    });

    socket.on("trade:buy", (payload: { roomId?: string; listingId?: string; buyerTeamCode?: string; participantId?: string }, ack?: SocketAck) => {
      runWsAction(() => {
        engine.buyTradeListingDirect(String(payload?.roomId || boundRoomId || "STARTER"), {
          listingId: String(payload?.listingId || ""),
          buyerTeamCode: String(payload?.buyerTeamCode || ""),
          participantId: String(payload?.participantId || boundParticipantId || ""),
        });
      }, ack);
    });

    socket.on("trade:offer", (payload: {
      roomId?: string;
      listingId?: string;
      buyerTeamCode?: string;
      offerPriceLakh?: number;
      note?: string;
      participantId?: string;
    }, ack?: SocketAck) => {
      runWsAction(() => {
        engine.submitTradeOffer(String(payload?.roomId || boundRoomId || "STARTER"), {
          listingId: String(payload?.listingId || ""),
          buyerTeamCode: String(payload?.buyerTeamCode || ""),
          offerPriceLakh: Number(payload?.offerPriceLakh || 0),
          note: payload?.note,
          participantId: String(payload?.participantId || boundParticipantId || ""),
        });
      }, ack);
    });

    socket.on("trade:respond", (payload: {
      roomId?: string;
      listingId?: string;
      offerId?: string;
      actorTeamCode?: string;
      action?: "accept" | "counter" | "reject" | "withdraw" | "accept_counter";
      counterPriceLakh?: number;
      participantId?: string;
    }, ack?: SocketAck) => {
      runWsAction(() => {
        engine.respondToTradeOffer(String(payload?.roomId || boundRoomId || "STARTER"), {
          listingId: String(payload?.listingId || ""),
          offerId: String(payload?.offerId || ""),
          actorTeamCode: String(payload?.actorTeamCode || ""),
          action: payload?.action || "reject",
          counterPriceLakh: payload?.counterPriceLakh !== undefined ? Number(payload.counterPriceLakh) : undefined,
          participantId: String(payload?.participantId || boundParticipantId || ""),
        });
      }, ack);
    });

    socket.on("disconnect", () => {
      if (boundRoomId && boundParticipantId) {
        engine.setParticipantConnection(boundRoomId, boundParticipantId, false);
      }
    });
  });
}
