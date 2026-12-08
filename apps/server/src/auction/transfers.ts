import { SYSTEM_ACTOR, type AuctionActor } from "./actor.js";
import { createHash, randomUUID } from "node:crypto";
import type {
  Franchise,
  PlayerPrimaryImage,
  Purchase,
  RoomState,
  TransferListing,
  TransferOffer,
} from "../types.js";

const MIN_TRADE_LAKH = 20;
const MAX_TRADE_LAKH = 50000;

export type TradeEventSpec = {
  type: string;
  message: string;
  teamCode?: string | null;
  playerName?: string;
  priceLakh?: number;
};

function formatCrore(lakh: number): string {
  return `₹${(lakh / 100).toFixed(2)} Cr`;
}

function assertTradeWindowOpen(state: RoomState): void {
  if (state.status !== "active" && state.status !== "ready") {
    throw new Error("Open player trades are only available while an auction session is active or between lots.");
  }
}

function assertTeamActor(state: RoomState, teamCode: string, participantId: AuctionActor): Franchise {
  const code = teamCode.trim().toUpperCase();
  const team = state.teams.find((t) => t.code === code);
  if (!team) throw new Error("Select a valid franchise.");
  if (participantId === SYSTEM_ACTOR) return team;
  const pid = typeof participantId === "string" ? participantId.trim() : "";
  if (team.ownerParticipantId) {
    if (!pid || team.ownerParticipantId !== pid) {
      throw new Error(`Only ${team.name} (${team.code}) manager can perform this trade action.`);
    }
  } else {
    throw new Error(`Claim or manage ${team.code} before acting on its behalf.`);
  }
  return team;
}

function assertTradePrice(lakh: number, label = "Trade price"): number {
  const clean = Math.round(Number(lakh));
  if (!Number.isFinite(clean) || clean < MIN_TRADE_LAKH || clean > MAX_TRADE_LAKH) {
    throw new Error(`${label} must be between ₹20 L and ₹500.00 Cr.`);
  }
  return clean;
}

function assertBuyerEligible(state: RoomState, buyer: Franchise, isOverseas: boolean, priceLakh: number): void {
  const lot = state.status === "active" && state.currentAuction?.status === "active" && state.currentAuction.highestTeamCode === buyer.code ? state.currentAuction : null;
  const reserved = lot?.currentBidLakh ?? 0;
  if (buyer.squad.length + (lot ? 1 : 0) >= buyer.maxSquadSize) {
    throw new Error(`${buyer.name} has already filled all ${buyer.maxSquadSize} squad slots.`);
  }
  if (isOverseas) {
    const osCount = buyer.squad.filter((p) => p.isOverseas).length + (lot?.player.isOverseas ? 1 : 0);
    if (osCount >= buyer.maxOverseasPlayers) {
      throw new Error(`${buyer.name} has reached its ${buyer.maxOverseasPlayers} overseas player limit.`);
    }
  }
  if (buyer.purseLakh - reserved < priceLakh) {
    throw new Error(`${buyer.name} only has ${formatCrore(buyer.purseLakh - reserved)} available purse after reserving the live bid.`);
  }
}

function requireOpenListing(state: RoomState, listingId: string): TransferListing {
  const listing = (state.transfers || []).find((item) => item.id === listingId);
  if (!listing) throw new Error("Transfer listing not found.");
  if (listing.status !== "open") throw new Error("This player listing is no longer open.");
  return listing;
}

function seatFingerprint(team:Franchise):string { return createHash("sha256").update(team.ownerParticipantId||"").digest("hex"); }
function requireRevision(actual:string,expected:string|undefined):void {if(expected!==actual)throw new Error("Trade terms changed or client is outdated. Review the latest terms.");}
function proposeAgreement(state:RoomState,listing:TransferListing,buyer:Franchise,priceLakh:number,offerId?:string):TradeEventSpec {
  const seller=state.teams.find(t=>t.code===listing.sellerTeamCode);
  if(!seller||!seller.ownerParticipantId||!buyer.ownerParticipantId||buyer.code===seller.code)throw new Error("Both franchises must have managers.");
  if(listing.agreement)throw new Error("An agreement is already awaiting confirmation.");
  if(!seller.squad.some(p=>p.playerId===listing.playerId))throw new Error("Seller no longer owns this player.");
  assertBuyerEligible(state,buyer,listing.isOverseas,priceLakh);
  listing.agreement={id:randomUUID(),buyerTeamCode:buyer.code,priceLakh,offerId,sellerConfirmed:false,buyerConfirmed:false,sellerSeat:seatFingerprint(seller),buyerSeat:seatFingerprint(buyer),createdAt:new Date().toISOString()};
  listing.updatedAt=listing.agreement.createdAt;
  return {type:"TRADE_AGREEMENT",message:`${seller.code} and ${buyer.code}: ${listing.playerName} at ${formatCrore(priceLakh)} awaits both confirmations.`,teamCode:buyer.code,playerName:listing.playerName,priceLakh};
}
function settleTransfer(
  state: RoomState,
  purchases: Purchase[],
  listing: TransferListing,
  buyer: Franchise,
  priceLakh: number,
  acceptedOfferId?: string,
): TradeEventSpec {
  const seller = state.teams.find((t) => t.code === listing.sellerTeamCode);
  if (!seller) throw new Error("Seller franchise not found.");
  if (buyer.code === seller.code) throw new Error("A franchise cannot buy its own listed player.");

  const squadIdx = seller.squad.findIndex((p) => p.playerId === listing.playerId);
  if (squadIdx === -1) {
    throw new Error(`${listing.playerName} is no longer in ${seller.code}'s squad.`);
  }

  assertBuyerEligible(state, buyer, listing.isOverseas, priceLakh);

  const [existingPurchase] = seller.squad.splice(squadIdx, 1);
  if (seller.playingXI) seller.playingXI=seller.playingXI.filter(id=>id!==listing.playerId);
  const transferredPurchase: Purchase = {
    ...existingPurchase,
    auctionPriceLakh: existingPurchase.auctionPriceLakh ?? listing.auctionPriceLakh,
    auctionTeamCode:existingPurchase.auctionTeamCode??(listing.auctionPriceLakh!==undefined?seller.code:undefined),
    teamCode: buyer.code,
    teamName: buyer.name,
    managerLabel: buyer.ownerName || undefined,
    priceLakh,
    priceCrore: Number((priceLakh / 100).toFixed(2)),
  };

  // Atomic purse & net trade cash flow update
  buyer.purseLakh -= priceLakh;
  buyer.spentLakh += priceLakh;
  buyer.tradeNetLakh = (buyer.tradeNetLakh || 0) - priceLakh;

  seller.purseLakh += priceLakh;
  seller.spentLakh -= priceLakh;
  seller.tradeNetLakh = (seller.tradeNetLakh || 0) + priceLakh;

  buyer.squad.push(transferredPurchase);

  // Sync flat room purchase ledger so Pool Browser, Top Sale, and Leaderboard reflect new owner & price
  const ledgerIdx = purchases.findIndex((p) => p.playerId === listing.playerId);
  if (ledgerIdx !== -1) {
    purchases[ledgerIdx] = transferredPurchase;
  }

  const nowIso = new Date().toISOString();
  listing.status = "sold";
  listing.soldToTeamCode = buyer.code;
  listing.soldPriceLakh = priceLakh;
  listing.updatedAt = nowIso;

  for (const offer of listing.offers) {
    if (acceptedOfferId && offer.id === acceptedOfferId) {
      offer.status = "accepted";
      offer.updatedAt = nowIso;
    } else if (offer.status === "pending" || offer.status === "countered") {
      offer.status = "rejected";
      offer.updatedAt = nowIso;
    }
  }

  return {
    type: "TRADE_COMPLETED",
    message: `🤝 DEAL! ${listing.playerName} sold open from ${seller.code} to ${buyer.code} for ${formatCrore(priceLakh)}.`,
    teamCode: buyer.code,
    playerName: listing.playerName,
    priceLakh,
  };
}

export function createTransferListing(
  state: RoomState,
  payload: {
    sellerTeamCode: string;
    playerId: string;
    askingPriceLakh: number;
    allowNegotiation?: boolean;
    note?: string;
    participantId: AuctionActor;
  },
  resolveImage?: (playerId: string, playerName?: string) => PlayerPrimaryImage | null,
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const seller = assertTeamActor(state, payload.sellerTeamCode, payload.participantId);
  const priceLakh = assertTradePrice(payload.askingPriceLakh, "Asking price");
  const playerId = payload.playerId.trim();
  const signed = seller.squad.find((p) => p.playerId === playerId);
  if (!signed) {
    throw new Error(`${seller.code} does not currently own that player.`);
  }

  const transfers = state.transfers || (state.transfers = []);
  if (transfers.some((item) => item.status === "open" && item.playerId === playerId)) {
    throw new Error(`${signed.playerName} is already listed on the open market.`);
  }

  const nowIso = new Date().toISOString();
  const cleanNote = payload.note?.trim().slice(0, 100) || undefined;
  const listing: TransferListing = {
    id: randomUUID(),
    playerId: signed.playerId,
    playerIndex: signed.playerIndex,
    playerName: signed.playerName,
    role: signed.role,
    country: signed.country,
    isOverseas: signed.isOverseas,
    specialization: signed.specialization,
    primaryImage: resolveImage?.(signed.playerId, signed.playerName) ?? signed.primaryImage ?? null,
    sellerTeamCode: seller.code,
    sellerTeamName: seller.name,
    sellerOwnerName: seller.ownerName || null,
    originalPriceLakh: signed.priceLakh,
    auctionPriceLakh: signed.auctionPriceLakh ?? ((state.transfers||[]).some(t=>t.playerId===signed.playerId&&t.status==="sold") ? undefined : signed.priceLakh),
    revision: randomUUID(),
    askingPriceLakh: priceLakh,
    allowNegotiation: payload.allowNegotiation !== false,
    note: cleanNote,
    status: "open",
    offers: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  transfers.unshift(listing);
  if (transfers.length > 60) {
    const open = transfers.filter((item) => item.status === "open");
    const sold = transfers.filter((item) => item.status === "sold");
    const cancelled = transfers.filter((item) => item.status === "cancelled");
    const remainingSlots = Math.max(0, 60 - open.length - sold.length);
    state.transfers = [...open, ...sold, ...cancelled.slice(0, remainingSlots)];
  }

  return {
    type: "TRADE_LISTED",
    message: `📢 ${seller.code} listed ${signed.playerName} open for sale at ${formatCrore(priceLakh)}.`,
    teamCode: seller.code,
    playerName: signed.playerName,
    priceLakh,
  };
}

export function updateTransferListingPrice(
  state: RoomState,
  payload: {
    listingId: string;
    sellerTeamCode: string;
    askingPriceLakh: number;
    allowNegotiation?: boolean;
    note?: string;
    participantId: AuctionActor;
  },
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const seller = assertTeamActor(state, payload.sellerTeamCode, payload.participantId);
  const listing = requireOpenListing(state, payload.listingId);
  if (listing.sellerTeamCode !== seller.code) {
    throw new Error("Only the listing franchise can edit the asking price.");
  }
  if(listing.agreement)throw new Error("Cancel the pending agreement before editing terms.");
  const nextPrice = assertTradePrice(payload.askingPriceLakh, "Updated asking price");
  listing.revision=randomUUID();
  listing.askingPriceLakh = nextPrice;
  if (typeof payload.allowNegotiation === "boolean") {
    listing.allowNegotiation = payload.allowNegotiation;
  }
  if (payload.note !== undefined) {
    listing.note = payload.note.trim().slice(0, 100) || undefined;
  }
  listing.updatedAt = new Date().toISOString();

  return {
    type: "TRADE_UPDATED",
    message: `✏️ ${seller.code} updated ${listing.playerName}'s open price to ${formatCrore(nextPrice)}.`,
    teamCode: seller.code,
    playerName: listing.playerName,
    priceLakh: nextPrice,
  };
}

export function cancelTransferListing(
  state: RoomState,
  payload: { listingId: string; sellerTeamCode: string; participantId: AuctionActor },
): TradeEventSpec {
  const seller = assertTeamActor(state, payload.sellerTeamCode, payload.participantId);
  const listing = requireOpenListing(state, payload.listingId);
  if (listing.sellerTeamCode !== seller.code) {
    throw new Error("Only the seller franchise can withdraw this listing.");
  }
  const nowIso = new Date().toISOString();
  listing.status = "cancelled";
  delete listing.agreement;
  listing.updatedAt = nowIso;
  for (const offer of listing.offers) {
    if (offer.status === "pending" || offer.status === "countered") {
      offer.status = "rejected";
      offer.updatedAt = nowIso;
    }
  }
  return {
    type: "TRADE_CANCELLED",
    message: `${seller.code} withdrew ${listing.playerName} from open sale.`,
    teamCode: seller.code,
    playerName: listing.playerName,
  };
}

export function buyTransferListingDirect(
  state: RoomState,
  purchases: Purchase[],
  payload: { listingId: string; buyerTeamCode: string; participantId: AuctionActor; expectedPriceLakh?:number; expectedRevision?:string },
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const buyer = assertTeamActor(state, payload.buyerTeamCode, payload.participantId);
  const listing = requireOpenListing(state, payload.listingId);
  requireRevision(listing.revision??listing.updatedAt,payload.expectedRevision);
  if(payload.expectedPriceLakh!==listing.askingPriceLakh)throw new Error("Asking price changed. Review current terms.");
  return proposeAgreement(state,listing,buyer,listing.askingPriceLakh);
}

export function submitTransferOffer(
  state: RoomState,
  payload: {
    listingId: string;
    buyerTeamCode: string;
    offerPriceLakh: number;
    note?: string;
    participantId: AuctionActor;
  },
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const buyer = assertTeamActor(state, payload.buyerTeamCode, payload.participantId);
  const listing = requireOpenListing(state, payload.listingId);
  if(listing.agreement)throw new Error("An agreement is awaiting confirmation.");
  if (buyer.code === listing.sellerTeamCode) {
    throw new Error("You cannot submit an offer for your own player.");
  }
  if (!listing.allowNegotiation) {
    throw new Error("Seller marked this listing fixed-price only (Buy Now).");
  }
  const offerPrice = assertTradePrice(payload.offerPriceLakh, "Offer price");
  assertBuyerEligible(state, buyer, listing.isOverseas, offerPrice);

  const nowIso = new Date().toISOString();
  const cleanNote = payload.note?.trim().slice(0, 100) || undefined;
  const existing = listing.offers.find(
    (item) =>
      item.buyerTeamCode === buyer.code &&
      (item.status === "pending" || item.status === "countered"),
  );

  if (existing) {
    existing.revision=randomUUID();
    existing.offerPriceLakh = offerPrice;
    existing.counterPriceLakh = null;
    existing.note = cleanNote;
    existing.status = "pending";
    existing.updatedAt = nowIso;
  } else {
    const newOffer: TransferOffer = {
      id: randomUUID(),
      revision:randomUUID(),
      buyerTeamCode: buyer.code,
      buyerTeamName: buyer.name,
      buyerOwnerName: buyer.ownerName || null,
      offerPriceLakh: offerPrice,
      counterPriceLakh: null,
      note: cleanNote,
      status: "pending",
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    listing.offers.unshift(newOffer);
  }
  listing.updatedAt = nowIso;

  return {
    type: "TRADE_OFFER",
    message: `💬 ${buyer.code} offered ${formatCrore(offerPrice)} for ${listing.playerName} (${listing.sellerTeamCode}).`,
    teamCode: buyer.code,
    playerName: listing.playerName,
    priceLakh: offerPrice,
  };
}

export function respondToTransferOffer(
  state: RoomState,
  purchases: Purchase[],
  payload: {
    listingId: string;
    offerId: string;
    actorTeamCode: string;
    action: "accept" | "counter" | "reject" | "withdraw" | "accept_counter" | "confirm" | "cancel_agreement";
    expectedPriceLakh?:number;
    expectedRevision?:string;
    counterPriceLakh?: number;
    participantId: AuctionActor;
  },
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const actor = assertTeamActor(state, payload.actorTeamCode, payload.participantId);
  const listing = requireOpenListing(state, payload.listingId);
  if(payload.action==="confirm"||payload.action==="cancel_agreement"){
    const a=listing.agreement;
    if(!a||a.id!==payload.offerId||a.priceLakh!==payload.expectedPriceLakh)throw new Error("Agreement changed. Review latest terms.");
    const seller=state.teams.find(t=>t.code===listing.sellerTeamCode)!;
    const buyer=state.teams.find(t=>t.code===a.buyerTeamCode)!;
    if(actor.code!==seller.code&&actor.code!==buyer.code)throw new Error("Only the two franchises can confirm or cancel this agreement.");
    if(payload.action==="cancel_agreement"){
      delete listing.agreement;
      listing.revision=randomUUID();
      listing.updatedAt=new Date().toISOString();
      return {type:"TRADE_AGREEMENT_CANCELLED",message:`${actor.code} cancelled the agreement for ${listing.playerName}.`,teamCode:actor.code,playerName:listing.playerName};
    }
    if(!seller.ownerParticipantId||!buyer.ownerParticipantId||seatFingerprint(seller)!==a.sellerSeat||seatFingerprint(buyer)!==a.buyerSeat)throw new Error("Manager ownership changed. Cancel and renegotiate.");
    assertBuyerEligible(state,buyer,listing.isOverseas,a.priceLakh);
    if(!seller.squad.some(p=>p.playerId===listing.playerId))throw new Error("Seller no longer owns player.");
    const sellerConfirmed=a.sellerConfirmed||actor.code===seller.code,buyerConfirmed=a.buyerConfirmed||actor.code===buyer.code;
    if(sellerConfirmed&&buyerConfirmed){
      const result=settleTransfer(state,purchases,listing,buyer,a.priceLakh,a.offerId);
      a.sellerConfirmed=true;a.buyerConfirmed=true;
      return result;
    }
    a.sellerConfirmed=sellerConfirmed;a.buyerConfirmed=buyerConfirmed;
    return {type:"TRADE_CONFIRMED",message:`${actor.code} confirmed ${listing.playerName} at ${formatCrore(a.priceLakh)}. Awaiting other manager.`,teamCode:actor.code,playerName:listing.playerName,priceLakh:a.priceLakh};
  }
  if(listing.agreement)throw new Error("Cancel the pending agreement before renegotiating.");
  const offer = listing.offers.find((item) => item.id === payload.offerId);
  if (!offer) throw new Error("Negotiation offer not found.");

  requireRevision(offer.revision??offer.updatedAt,payload.expectedRevision);
  const nowIso = new Date().toISOString();

  if (payload.action === "accept" || payload.action === "counter" || payload.action === "reject") {
    if (actor.code !== listing.sellerTeamCode) {
      throw new Error("Only the selling franchise can accept, counter, or reject this offer.");
    }
    if (offer.status !== "pending" && !(["counter","reject"].includes(payload.action) && offer.status === "countered")) {
      throw new Error("This offer has already been resolved.");
    }
    if (payload.action === "accept") {
      const buyer = state.teams.find((t) => t.code === offer.buyerTeamCode);
      if (!buyer) throw new Error("Offering franchise not found.");
      if(payload.expectedPriceLakh!==offer.offerPriceLakh)throw new Error("Offer price changed.");
      return proposeAgreement(state,listing,buyer,offer.offerPriceLakh,offer.id);
    }
    if (payload.action === "counter") {
      const counterLakh = assertTradePrice(payload.counterPriceLakh || 0, "Counter price");
      offer.revision=randomUUID();
      offer.counterPriceLakh = counterLakh;
      offer.status = "countered";
      offer.updatedAt = nowIso;
      listing.updatedAt = nowIso;
      return {
        type: "TRADE_COUNTER",
        message: `🔁 ${actor.code} countered ${offer.buyerTeamCode}'s bid on ${listing.playerName} at ${formatCrore(counterLakh)}.`,
        teamCode: actor.code,
        playerName: listing.playerName,
        priceLakh: counterLakh,
      };
    }
    offer.revision=randomUUID();
    offer.status = "rejected";
    offer.updatedAt = nowIso;
    listing.updatedAt = nowIso;
    return {
      type: "TRADE_REJECTED",
      message: `${actor.code} declined ${offer.buyerTeamCode}'s ${formatCrore(offer.offerPriceLakh)} offer for ${listing.playerName}.`,
      teamCode: actor.code,
      playerName: listing.playerName,
    };
  }

  // Buyer actions: withdraw or accept seller counter-offer
  if (actor.code !== offer.buyerTeamCode) {
    throw new Error("Only the offering franchise can modify this offer.");
  }
  if (payload.action === "accept_counter") {
    if (offer.status !== "countered" || !offer.counterPriceLakh) {
      throw new Error("No active counter-offer to accept.");
    }
    if(payload.expectedPriceLakh!==offer.counterPriceLakh)throw new Error("Counter price changed.");
    return proposeAgreement(state,listing,actor,offer.counterPriceLakh,offer.id);
  }

  if (offer.status !== "pending" && offer.status !== "countered") {
    throw new Error("This offer can no longer be withdrawn.");
  }
  offer.revision=randomUUID();
  offer.status = "withdrawn";
  offer.updatedAt = nowIso;
  listing.updatedAt = nowIso;
  return {
    type: "TRADE_WITHDRAWN",
    message: `${actor.code} withdrew their offer for ${listing.playerName}.`,
    teamCode: actor.code,
    playerName: listing.playerName,
  };
}
