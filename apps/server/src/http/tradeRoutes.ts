import type { Express } from "express";
import { z } from "zod";
import { verifyParticipantCredential } from "../infra/participantSession.js";
import type { RoomCoordinator } from "../infra/roomCoordinator.js";
import type { AuctionEngine } from "../auction/engine.js";
import { asyncRoute, getErrorMessage } from "./utils.js";

export const listSchema = z.object({
  sellerTeamCode: z.string().min(2).max(5).toUpperCase(),
  playerId: z.string().min(1).max(120),
  askingPriceLakh: z.number().int().min(20).max(50000),
  allowNegotiation: z.boolean().optional(),
  note: z.string().max(100).optional(),
  participantId: z.string().max(80).optional(),
});

export const updatePriceSchema = z.object({
  sellerTeamCode: z.string().min(2).max(5).toUpperCase(),
  askingPriceLakh: z.number().int().min(20).max(50000),
  allowNegotiation: z.boolean().optional(),
  note: z.string().max(100).optional(),
  participantId: z.string().max(80).optional(),
});

export const cancelSchema = z.object({
  sellerTeamCode: z.string().min(2).max(5).toUpperCase(),
  participantId: z.string().max(80).optional(),
});

export const buySchema = z.object({
  expectedPriceLakh:z.number().int().min(20).max(50000),
  expectedRevision:z.string().min(1).max(100),
  buyerTeamCode: z.string().min(2).max(5).toUpperCase(),
  participantId: z.string().max(80).optional(),
});

export const offerSchema = z.object({
  buyerTeamCode: z.string().min(2).max(5).toUpperCase(),
  offerPriceLakh: z.number().int().min(20).max(50000),
  note: z.string().max(100).optional(),
  participantId: z.string().max(80).optional(),
});

export const respondSchema = z.object({
  actorTeamCode: z.string().min(2).max(5).toUpperCase(),
  action: z.enum(["accept", "counter", "reject", "withdraw", "accept_counter","confirm","cancel_agreement"]),
  expectedPriceLakh:z.number().int().min(20).max(50000).optional(),
  expectedRevision:z.string().min(1).max(100).optional(),
  counterPriceLakh: z.number().int().min(20).max(50000).optional(),
  participantId: z.string().max(80).optional(),
});

export const swapProposeSchema = z.object({
  reviewedTerms:z.literal(true),
  fromTeamCode: z.string().min(2).max(5).toUpperCase(),
  fromPlayerId: z.string().min(1).max(80),
  toTeamCode: z.string().min(2).max(5).toUpperCase(),
  toPlayerId: z.string().min(1).max(80),
  cashDeltaLakh: z.number().int().min(-50000).max(50000).refine(n=>n===0||Math.abs(n)>=20).optional(),
  note: z.string().max(100).optional(),
  participantId: z.string().max(80).optional(),
});

export const swapRespondSchema = z.object({
  actorTeamCode: z.string().min(2).max(5).toUpperCase(),
  action: z.enum(["accept", "reject", "cancel"]),
  expectedRevision: z.string().min(1).max(100),
  participantId: z.string().max(80).optional(),
});

export function registerTradeRoutes(
  app: Express,
  deps: {
    engine: AuctionEngine;
    restoreRoom: (roomId: string) => Promise<void>;
    coordinator?: RoomCoordinator;
  },
): void {
  const { engine, restoreRoom, coordinator } = deps;
  const runMutate = async <T>(roomId: string, fn: () => T|Promise<T>): Promise<T> =>
    coordinator ? coordinator.withRoomMutation(roomId, fn) : fn();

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
    try { res.status(201).json(await runMutate(roomId, async () => engine.listPlayerForTrade(roomId, { ...parsed.data, participantId: await readPid(req, parsed.data.participantId) }))); }
    catch (error) { res.status(409).json({ error: getErrorMessage(error) }); }
  }));

  app.patch("/api/rooms/:roomId/transfers/:listingId", asyncRoute(async (req, res) => {
    const parsed = updatePriceSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide valid sellerTeamCode and askingPriceLakh." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(await runMutate(roomId, async () => engine.updateTradeListingPrice(roomId, { ...parsed.data, participantId: await readPid(req, parsed.data.participantId), listingId: String(req.params.listingId || "") })));
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.delete("/api/rooms/:roomId/transfers/:listingId", asyncRoute(async (req, res) => {
    const parsed = cancelSchema.safeParse(req.body || req.query || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide sellerTeamCode to withdraw listing." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(await runMutate(roomId, async () => engine.cancelTradeListing(roomId, { ...parsed.data, participantId: await readPid(req, parsed.data.participantId), listingId: String(req.params.listingId || "") })));
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/rooms/:roomId/transfers/:listingId/buy", asyncRoute(async (req, res) => {
    const parsed = buySchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide buyerTeamCode." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(await runMutate(roomId, async () => engine.buyTradeListingDirect(roomId, { ...parsed.data, participantId: await readPid(req, parsed.data.participantId), listingId: String(req.params.listingId || "") })));
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));

  app.post("/api/rooms/:roomId/transfers/:listingId/offer", asyncRoute(async (req, res) => {
    const parsed = offerSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: "Provide buyerTeamCode and offerPriceLakh." });
    const roomId = await ensureRoom(req.params.roomId);
    try {
      res.json(await runMutate(roomId, async () => engine.submitTradeOffer(roomId, { ...parsed.data, participantId: await readPid(req, parsed.data.participantId), listingId: String(req.params.listingId || "") })));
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
        await runMutate(roomId, async () =>
          engine.respondToTradeOffer(roomId, {
            ...parsed.data,
            participantId: await readPid(req, parsed.data.participantId),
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
        await runMutate(roomId, async () =>
          engine.proposeSwap(roomId, {
            ...parsed.data,
            participantId: await readPid(req, parsed.data.participantId),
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
        await runMutate(roomId, async () =>
          engine.respondToSwap(roomId, {
            ...parsed.data,
            participantId: await readPid(req, parsed.data.participantId),
            swapId: String(req.params.swapId || ""),
          }),
        ),
      );
    } catch (error) {
      res.status(409).json({ error: getErrorMessage(error) });
    }
  }));
}
