import {z} from "zod";
export const listSchema = z.object({
  sellerTeamCode: z.string().min(2).max(5).toUpperCase(),
  playerId: z.string().min(1).max(120),
  askingPriceLakh: z.number().int().min(20).max(50000),
  allowNegotiation: z.boolean().optional(),
  note: z.string().max(100).optional(),
  participantId: z.string().max(80).optional(),
});

export const updatePriceSchema = z.object({
  expectedRevision:z.string().min(1).max(100),
  sellerTeamCode: z.string().min(2).max(5).toUpperCase(),
  askingPriceLakh: z.number().int().min(20).max(50000),
  allowNegotiation: z.boolean().optional(),
  note: z.string().max(100).optional(),
  participantId: z.string().max(80).optional(),
});

export const cancelSchema = z.object({
  expectedRevision:z.string().min(1).max(100),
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
  expectedOfferRevision:z.string().min(1).max(100).optional(),
  expectedRevision:z.string().min(1).max(100),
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

