import type { Express } from "express";
import { verifyParticipantCredential } from "../infra/participantSession.js";
import type { RoomCoordinator } from "../infra/roomCoordinator.js";
import type { AuctionEngine } from "../auction/engine.js";
import { asyncRoute, getErrorMessage } from "./utils.js";

import {listSchema,updatePriceSchema,cancelSchema,buySchema,offerSchema,respondSchema,swapProposeSchema,swapRespondSchema} from "../auction/trading/schemas.js";

export function registerTradeRoutes(
  app: Express,
  deps: {
    engine: AuctionEngine;
    restoreRoom: (roomId: string) => Promise<void>;
    coordinator?: RoomCoordinator;
  },
): void {
  const { engine, restoreRoom, coordinator } = deps;
  const runMutate=async<T>(roomId:string,req:{headers?:Record<string,unknown>;params:Record<string,unknown>},fn:(pid:string)=>T):Promise<T>=>{
    let pid="";
    const authorize=async()=>{pid=await readPid(req);if(!pid)throw new Error("Join a franchise before trading.");};
    if(coordinator)return coordinator.withTradeMutation(roomId,()=>fn(pid),authorize);
    await authorize();return fn(pid);
  };

  const ensureRoom = async (rawRoomId: string | string[] | undefined) => {
    const roomId = String(rawRoomId || "");
    if (!engine.hasRoom(roomId)) await restoreRoom(roomId);
    return roomId;
  };

  const readPid = async (req: { headers?: Record<string, unknown>; params: Record<string, unknown> }, _fallback?: string) => {
    const pid=verifyParticipantCredential(String(req.params.roomId || ""),req.headers?.["x-participant-id"]);
    if(pid&&await coordinator?.isTokenRevoked(pid))throw new Error("Session revoked.");
    return pid;
  };

  app.post("/api/rooms/:roomId/transfers", asyncRoute(async (req, res) => {
    const parsed = listSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide valid sellerTeamCode, playerId, and askingPriceLakh." });
    const roomId = await ensureRoom(req.params.roomId);
    try { res.status(201).json(await runMutate(roomId, req, (pid) => engine.listPlayerForTrade(roomId, { ...parsed.data, participantId: pid }))); }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));

  app.patch("/api/rooms/:roomId/transfers/:listingId", asyncRoute(async (req, res) => {
    const parsed = updatePriceSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide valid sellerTeamCode and askingPriceLakh." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(await runMutate(roomId, req, (pid) => engine.updateTradeListingPrice(roomId, { ...parsed.data, participantId: pid, listingId: String(req.params.listingId || "") })));
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.delete("/api/rooms/:roomId/transfers/:listingId", asyncRoute(async (req, res) => {
    const parsed = cancelSchema.safeParse(req.body || req.query || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide sellerTeamCode to withdraw listing." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(await runMutate(roomId, req, (pid) => engine.cancelTradeListing(roomId, { ...parsed.data, participantId: pid, listingId: String(req.params.listingId || "") })));
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/rooms/:roomId/transfers/:listingId/buy", asyncRoute(async (req, res) => {
    const parsed = buySchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide buyerTeamCode." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(await runMutate(roomId, req, (pid) => engine.buyTradeListingDirect(roomId, { ...parsed.data, participantId: pid, listingId: String(req.params.listingId || "") })));
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/rooms/:roomId/transfers/:listingId/offer", asyncRoute(async (req, res) => {
    const parsed = offerSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide buyerTeamCode and offerPriceLakh." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(await runMutate(roomId, req, (pid) => engine.submitTradeOffer(roomId, { ...parsed.data, participantId: pid, listingId: String(req.params.listingId || "") })));
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/rooms/:roomId/transfers/:listingId/offers/:offerId/respond", asyncRoute(async (req, res) => {
    const parsed = respondSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide valid actorTeamCode and response action." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(
        await runMutate(roomId, req, (pid) =>
          engine.respondToTradeOffer(roomId, {
            ...parsed.data,
            participantId: pid,
            listingId: String(req.params.listingId || ""),
            offerId: String(req.params.offerId || ""),
          }),
        ),
      );
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/rooms/:roomId/swaps", asyncRoute(async (req, res) => {
    const parsed = swapProposeSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide valid fromTeamCode, toTeamCode, and player IDs." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(
        await runMutate(roomId, req, (pid) =>
          engine.proposeSwap(roomId, {
            ...parsed.data,
            participantId: pid,
          }),
        ),
      );
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/rooms/:roomId/swaps/:swapId/respond", asyncRoute(async (req, res) => {
    const parsed = swapRespondSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide valid actorTeamCode and swap action." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(
        await runMutate(roomId, req, (pid) =>
          engine.respondToSwap(roomId, {
            ...parsed.data,
            participantId: pid,
            swapId: String(req.params.swapId || ""),
          }),
        ),
      );
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));
}
