import { api } from "../../../lib/api";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";

export type PreSubmitAction =
  | { kind: "buy"; priceLakh: number; expectedRevision: string }
  | { kind: "offer"; priceLakh: number; note?: string; expectedRevision: string; expectedOfferRevision?: string; isUpdate: boolean }
  | { kind: "accept"; offerId: string; buyerTeamCode: string; priceLakh: number; expectedRevision: string }
  | { kind: "accept_counter"; offerId: string; priceLakh: number; expectedRevision: string };

export type CashCommandPort = Pick<AuctionRoomController, "normalizedRoomId" | "participantId" | "emitWsOrRest">;

/** A single payload is shared by socket and REST; transport owns acknowledgement handling. */
export function submitCashReview(port: CashCommandPort, listingId: string, teamCode: string, action: PreSubmitAction): Promise<boolean> {
  const { normalizedRoomId: roomId, participantId, emitWsOrRest } = port;
  if (action.kind === "buy") {
    const payload = { buyerTeamCode: teamCode, expectedPriceLakh: action.priceLakh, expectedRevision: action.expectedRevision, participantId };
    return emitWsOrRest("trade:buy", { roomId, listingId, ...payload }, () => api.buyTradeListing(roomId, listingId, payload));
  }
  if (action.kind === "offer") {
    const payload = { buyerTeamCode: teamCode, offerPriceLakh: action.priceLakh, expectedRevision: action.expectedRevision, expectedOfferRevision: action.expectedOfferRevision, note: action.note, participantId };
    return emitWsOrRest("trade:offer", { roomId, listingId, ...payload }, () => api.submitTradeOffer(roomId, listingId, payload));
  }
  const payload = { actorTeamCode: teamCode, action: action.kind, expectedPriceLakh: action.priceLakh, expectedRevision: action.expectedRevision, participantId };
  return emitWsOrRest("trade:respond", { roomId, listingId, offerId: action.offerId, ...payload }, () => api.respondTradeOffer(roomId, listingId, action.offerId, payload));
}

export function confirmCashAgreement(port: CashCommandPort, listingId: string, teamCode: string, agreementId: string, priceLakh: number): Promise<boolean> {
  const { normalizedRoomId: roomId, participantId, emitWsOrRest } = port;
  const payload = { actorTeamCode: teamCode, action: "confirm" as const, expectedPriceLakh: priceLakh, expectedRevision: agreementId, participantId };
  return emitWsOrRest("trade:respond", { roomId, listingId, offerId: agreementId, ...payload }, () => api.respondTradeOffer(roomId, listingId, agreementId, payload));
}
