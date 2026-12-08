import { SYSTEM_ACTOR, type AuctionActor } from "./actor.js";
import { createHash, randomUUID } from "node:crypto";
import type {
  Franchise,
  PlayerPrimaryImage,
  Purchase,
  RoomState,
  SwapProposal,
  TransferListing,
  TransferOffer,
} from "../types.js";

const MIN_TRADE_LAKH = 20;
const MAX_TRADE_LAKH = 50000;

export type TradeEventSpec = {
  noop?:boolean;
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
  const clean = lakh;
  if (!Number.isSafeInteger(clean) || clean < MIN_TRADE_LAKH || clean > MAX_TRADE_LAKH) {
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
  listing.agreement={id:randomUUID(),sellerManagerName:seller.ownerName??seller.code,buyerManagerName:buyer.ownerName??buyer.code,buyerTeamCode:buyer.code,priceLakh,offerId,sellerConfirmed:false,buyerConfirmed:false,sellerSeat:seatFingerprint(seller),buyerSeat:seatFingerprint(buyer),createdAt:new Date().toISOString()};
  listing.updatedAt=listing.agreement.createdAt;
  return {type:"TRADE_AGREEMENT",message:`${seller.code} and ${buyer.code}: ${listing.playerName} at ${formatCrore(priceLakh)} awaits both confirmations.`,teamCode:buyer.code,playerName:listing.playerName,priceLakh};
}
function moveCash(payer:Franchise,recipient:Franchise,amount:number):void {
  payer.purseLakh-=amount; payer.spentLakh+=amount; payer.tradeNetLakh=(payer.tradeNetLakh??0)-amount;
  recipient.purseLakh+=amount; recipient.spentLakh-=amount; recipient.tradeNetLakh=(recipient.tradeNetLakh??0)+amount;
}
function assertLedger(purchases:Purchase[],player:Purchase,team:Franchise):number {
  const matches=purchases.map((p,i)=>({p,i})).filter(x=>x.p.playerId===player.playerId);
  if(matches.length!==1||matches[0].p.teamCode!==team.code)throw new Error("Player ownership ledger is inconsistent; refresh room before trading.");
  return matches[0].i;
}
function wasTraded(state:RoomState,id:string):boolean{
  return (state.transfers??[]).some(t=>t.playerId===id&&t.status==="sold")||(state.swaps??[]).some(s=>s.status==="accepted"&&(s.fromPlayerId===id||s.toPlayerId===id));
}
function invalidateConflicts(state:RoomState,players:Set<string>,now:string,exceptId?:string):void{
  for(const l of state.transfers??[]){
    if(l.id===exceptId||l.status!=="open"||!players.has(l.playerId))continue;
    l.status="cancelled";l.resolutionReason="Player transferred in another transaction.";l.revision=randomUUID();l.updatedAt=now;delete l.agreement;
    for(const o of l.offers)if(o.status==="pending"||o.status==="countered"){o.status="rejected";o.revision=randomUUID();o.updatedAt=now;}
  }
  for(const sw of state.swaps??[]){
    if(sw.id===exceptId||sw.status!=="pending"||(!players.has(sw.fromPlayerId)&&!players.has(sw.toPlayerId)))continue;
    sw.status="rejected";sw.resolutionReason="Player transferred in another transaction.";sw.revision=randomUUID();sw.updatedAt=now;
  }
}
export function invalidateTeamTrades(state:RoomState,code:string):void {
  const now=new Date().toISOString();
  for(const l of state.transfers??[]){
    if(l.status!=="open")continue;
    if(l.sellerTeamCode===code){l.status="cancelled";l.resolutionReason="Seller manager seat changed or was revoked.";delete l.agreement;}
    else if(l.agreement?.buyerTeamCode===code)delete l.agreement;
    else if(!l.offers.some(o=>o.buyerTeamCode===code&&(o.status==="pending"||o.status==="countered")))continue;
    l.revision=randomUUID();l.updatedAt=now;
    for(const o of l.offers)if((l.status==="cancelled"||o.buyerTeamCode===code)&&(o.status==="pending"||o.status==="countered")){o.status="rejected";o.revision=randomUUID();o.updatedAt=now;}
  }
  for(const sw of state.swaps??[])if(sw.status==="pending"&&(sw.fromTeamCode===code||sw.toTeamCode===code)){sw.status="cancelled";sw.resolutionReason="Manager seat changed or was revoked.";sw.revision=randomUUID();sw.updatedAt=now;}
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

  const ledgerIdx=assertLedger(purchases,seller.squad[squadIdx],seller);
  const [existingPurchase] = seller.squad.splice(squadIdx, 1);
  if (seller.playingXI) seller.playingXI=seller.playingXI.filter(id=>id!==listing.playerId);
  const transferredPurchase: Purchase = {
    ...existingPurchase,
    auctionPriceLakh: existingPurchase.auctionPriceLakh ?? listing.auctionPriceLakh,
    auctionTeamCode:existingPurchase.auctionTeamCode??(!wasTraded(state,listing.playerId)&&listing.auctionPriceLakh!==undefined?seller.code:undefined),
    teamCode: buyer.code,
    teamName: buyer.name,
    managerLabel: buyer.ownerName || undefined,
    priceLakh,
    priceCrore: Number((priceLakh / 100).toFixed(2)),
  };

  moveCash(buyer,seller,priceLakh);
  buyer.squad.push(transferredPurchase);
  purchases[ledgerIdx]=transferredPurchase;
  const nowIso = new Date().toISOString();
  listing.status = "sold";
  listing.soldToTeamCode = buyer.code;
  listing.soldPriceLakh = priceLakh;
  listing.updatedAt = nowIso;
  invalidateConflicts(state,new Set([listing.playerId]),nowIso,listing.id);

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
  if(transfers.length>=2000)throw new Error("Room trade history capacity reached.");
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
    auctionPriceLakh: signed.auctionPriceLakh ?? (wasTraded(state,signed.playerId)?undefined:signed.priceLakh),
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
  // Previous offers cannot be accepted against changed listing terms.
  for(const o of listing.offers)if(o.status==="pending"||o.status==="countered"){o.status="rejected";o.revision=randomUUID();o.updatedAt=new Date().toISOString();}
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
    if(listing.offers.length>=200)throw new Error("Listing negotiation history capacity reached; create a new listing.");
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
  if(!["accept","counter","reject","withdraw","accept_counter","confirm","cancel_agreement"].includes(payload.action))throw new Error("Invalid trade action.");
  const actor = assertTeamActor(state, payload.actorTeamCode, payload.participantId);
  const existing=(state.transfers??[]).find(l=>l.id===payload.listingId);
  if(existing?.status==="sold"&&payload.action==="confirm"){
    const a=existing.agreement;
    if(a&&a.id===payload.offerId&&a.id===payload.expectedRevision&&a.priceLakh===payload.expectedPriceLakh&&((actor.code===existing.sellerTeamCode&&seatFingerprint(actor)===a.sellerSeat)||(actor.code===a.buyerTeamCode&&seatFingerprint(actor)===a.buyerSeat)))return {type:"TRADE_COMPLETED",message:"Trade already completed.",noop:true};
  }
  const listing = requireOpenListing(state, payload.listingId);
  if(payload.action==="confirm"||payload.action==="cancel_agreement"){
    const a=listing.agreement;
    if(!a||a.id!==payload.offerId||a.id!==payload.expectedRevision||a.priceLakh!==payload.expectedPriceLakh)throw new Error("Agreement changed. Review latest terms.");
    const seller=state.teams.find(t=>t.code===listing.sellerTeamCode)!;
    const buyer=state.teams.find(t=>t.code===a.buyerTeamCode)!;
    if(actor.code!==seller.code&&actor.code!==buyer.code)throw new Error("Only the two franchises can confirm or cancel this agreement.");
    if(payload.action==="cancel_agreement"){
      const offer=listing.offers.find(o=>o.id===a.offerId);
      if(offer){offer.status="withdrawn";offer.revision=randomUUID();offer.updatedAt=new Date().toISOString();}
      delete listing.agreement;
      listing.revision=randomUUID();
      listing.updatedAt=new Date().toISOString();
      return {type:"TRADE_AGREEMENT_CANCELLED",message:`${actor.code} cancelled the agreement for ${listing.playerName}.`,teamCode:actor.code,playerName:listing.playerName};
    }
    if(!seller.ownerParticipantId||!buyer.ownerParticipantId||seatFingerprint(seller)!==a.sellerSeat||seatFingerprint(buyer)!==a.buyerSeat)throw new Error("Manager ownership changed. Cancel and renegotiate.");
    assertBuyerEligible(state,buyer,listing.isOverseas,a.priceLakh);
    if(!seller.squad.some(p=>p.playerId===listing.playerId))throw new Error("Seller no longer owns player.");
    if(actor.code===seller.code?a.sellerConfirmed:a.buyerConfirmed)return {type:"TRADE_CONFIRMED",message:"Confirmation already recorded.",noop:true};
    const sellerConfirmed=a.sellerConfirmed||actor.code===seller.code,buyerConfirmed=a.buyerConfirmed||actor.code===buyer.code;
    const at=new Date().toISOString();
    if(sellerConfirmed&&buyerConfirmed){
      const result=settleTransfer(state,purchases,listing,buyer,a.priceLakh,a.offerId);
      a.sellerConfirmed=true;a.buyerConfirmed=true;
      a.sellerConfirmedAt??=at;a.buyerConfirmedAt??=at;
      return result;
    }
    a.sellerConfirmed=sellerConfirmed;a.buyerConfirmed=buyerConfirmed;
    if(actor.code===seller.code)a.sellerConfirmedAt=at;else a.buyerConfirmedAt=at;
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

function assertSwapFeasible(
  state: RoomState,
  fromTeam: Franchise,
  toTeam: Franchise,
  fromPlayer: Purchase,
  toPlayer: Purchase,
  cashDeltaLakh: number,
): void {
  const liveAuction = state.status==="active"&&state.currentAuction?.status==="active"?state.currentAuction:null;
  for(const team of [fromTeam,toTeam])if(team.squad.length+(liveAuction?.highestTeamCode===team.code?1:0)>team.maxSquadSize)throw new Error(`${team.code} would exceed their squad limit.`);
  const fromLiveOs = liveAuction?.highestTeamCode === fromTeam.code && liveAuction.player.isOverseas ? 1 : 0;
  const toLiveOs = liveAuction?.highestTeamCode === toTeam.code && liveAuction.player.isOverseas ? 1 : 0;
  const fromOsCount = fromTeam.squad.filter((p) => p.isOverseas).length;
  const toOsCount = toTeam.squad.filter((p) => p.isOverseas).length;
  const fromOsAfter = fromOsCount - (fromPlayer.isOverseas ? 1 : 0) + (toPlayer.isOverseas ? 1 : 0) + fromLiveOs;
  const toOsAfter = toOsCount - (toPlayer.isOverseas ? 1 : 0) + (fromPlayer.isOverseas ? 1 : 0) + toLiveOs;

  if (fromOsAfter > fromTeam.maxOverseasPlayers) {
    throw new Error(`${fromTeam.code} would exceed their ${fromTeam.maxOverseasPlayers} overseas limit.`);
  }
  if (toOsAfter > toTeam.maxOverseasPlayers) {
    throw new Error(`${toTeam.code} would exceed their ${toTeam.maxOverseasPlayers} overseas limit.`);
  }

  const fromReserved = liveAuction?.highestTeamCode === fromTeam.code ? liveAuction.currentBidLakh : 0;
  const toReserved = liveAuction?.highestTeamCode === toTeam.code ? liveAuction.currentBidLakh : 0;
  if (cashDeltaLakh > 0 && fromTeam.purseLakh - fromReserved < cashDeltaLakh) {
    throw new Error(`${fromTeam.code} only has ${formatCrore(Math.max(0, fromTeam.purseLakh - fromReserved))} available after live bids.`);
  }
  if (cashDeltaLakh < 0 && toTeam.purseLakh - toReserved < Math.abs(cashDeltaLakh)) {
    throw new Error(`${toTeam.code} only has ${formatCrore(Math.max(0, toTeam.purseLakh - toReserved))} available after live bids.`);
  }
}

export function proposePlayerSwap(
  state: RoomState,
  payload: {
    fromTeamCode: string;
    fromPlayerId: string;
    toTeamCode: string;
    toPlayerId: string;
    cashDeltaLakh?: number;
      reviewedTerms?:boolean;
    note?: string;
    participantId?: AuctionActor;
  },
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const fromTeam = assertTeamActor(state, payload.fromTeamCode, payload.participantId ?? "");
  const toCode = payload.toTeamCode.trim().toUpperCase();
  if (toCode === fromTeam.code) throw new Error("Cannot swap with your own franchise.");
  const toTeam = state.teams.find((t) => t.code === toCode);
  if (!toTeam || !toTeam.ownerParticipantId) {
    throw new Error("Target franchise must have an active human manager to propose a swap.");
  }

  const fromPlayer = fromTeam.squad.find((p) => p.playerId === payload.fromPlayerId);
  if (!fromPlayer) throw new Error("You can only offer a player currently in your squad.");
  const toPlayer = toTeam.squad.find((p) => p.playerId === payload.toPlayerId);
  if (!toPlayer) throw new Error(`${toTeam.code} does not own the requested player.`);
  if (fromPlayer.playerId === toPlayer.playerId) throw new Error("Select two distinct players.");

  const locked = (state.transfers || []).some(
    (l) => l.status === "open" && l.agreement && (l.playerId === fromPlayer.playerId || l.playerId === toPlayer.playerId),
  );
  if (locked) throw new Error("One of these players already has a locked cash trade agreement.");

  const cashDeltaLakh = payload.cashDeltaLakh ?? 0;
  if (!Number.isSafeInteger(cashDeltaLakh) || Math.abs(cashDeltaLakh) > MAX_TRADE_LAKH || (cashDeltaLakh!==0&&Math.abs(cashDeltaLakh)<MIN_TRADE_LAKH)) {
    throw new Error("Cash add-on is out of bounds.");
  }

  const swaps = state.swaps || (state.swaps = []);
  if(swaps.length>=2000)throw new Error("Room swap history capacity reached.");
  const dup = swaps.some(
    (s) =>
      s.status === "pending" &&
      ((s.fromPlayerId === fromPlayer.playerId && s.toPlayerId === toPlayer.playerId) ||
        (s.fromPlayerId === toPlayer.playerId && s.toPlayerId === fromPlayer.playerId)),
  );
  if (dup) throw new Error("A pending swap proposal already exists for these two players.");

  assertSwapFeasible(state, fromTeam, toTeam, fromPlayer, toPlayer, cashDeltaLakh);

  const nowIso = new Date().toISOString();
  const swap: SwapProposal = {
    proposerConfirmed:payload.reviewedTerms===true,
    proposerConfirmedAt:payload.reviewedTerms===true?nowIso:undefined,
    id: randomUUID(),
    revision: randomUUID(),
    fromTeamCode: fromTeam.code,
    fromTeamName: fromTeam.name,
    fromManagerName: fromTeam.ownerName || fromTeam.code,
    fromSeat: seatFingerprint(fromTeam),
    fromPlayerId: fromPlayer.playerId,
    fromPlayerName: fromPlayer.playerName,
    fromPlayerRole: fromPlayer.role,
    fromPlayerNationality: fromPlayer.country,
    fromPlayerIsOverseas: fromPlayer.isOverseas,
    fromPlayerImage: fromPlayer.primaryImage ?? undefined,
    fromPlayerPriceLakh: fromPlayer.priceLakh,
    toTeamCode: toTeam.code,
    toTeamName: toTeam.name,
    toManagerName: toTeam.ownerName || toTeam.code,
    toSeat: seatFingerprint(toTeam),
    toPlayerId: toPlayer.playerId,
    toPlayerName: toPlayer.playerName,
    toPlayerRole: toPlayer.role,
    toPlayerNationality: toPlayer.country,
    toPlayerIsOverseas: toPlayer.isOverseas,
    toPlayerImage: toPlayer.primaryImage ?? undefined,
    toPlayerPriceLakh: toPlayer.priceLakh,
    cashDeltaLakh,
    note: payload.note?.trim().slice(0, 100) || undefined,
    status: "pending",
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  swaps.unshift(swap);
  // Preserve all pending and completed transactions; room retention owns their lifetime.

  const cashText =
    cashDeltaLakh > 0
      ? ` + ${formatCrore(cashDeltaLakh)} cash`
      : cashDeltaLakh < 0
        ? ` (requesting +${formatCrore(Math.abs(cashDeltaLakh))} cash)`
        : "";
  return {
    type: "SWAP_PROPOSED",
    message: `🔄 ${fromTeam.code} proposed a swap with ${toTeam.code}: ${fromPlayer.playerName} ↔ ${toPlayer.playerName}${cashText}.`,
    teamCode: fromTeam.code,
    playerName: `${fromPlayer.playerName} ↔ ${toPlayer.playerName}`,
    priceLakh: Math.abs(cashDeltaLakh) || undefined,
  };
}

export function respondToPlayerSwap(
  state: RoomState,
  purchases: Purchase[],
  payload: {
    swapId: string;
    actorTeamCode: string;
    action: "accept" | "reject" | "cancel";
    expectedRevision?: string;
    participantId?: AuctionActor;
  },
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const swap = (state.swaps || []).find((s) => s.id === payload.swapId);
  if(swap?.status==="accepted"&&payload.action==="accept"&&swap.acceptedRevision===payload.expectedRevision){
    const actor=assertTeamActor(state,payload.actorTeamCode,payload.participantId??"");
    if(actor.code===swap.toTeamCode&&seatFingerprint(actor)===swap.toSeat)return {type:"SWAP_ACCEPTED",message:"Swap already completed.",noop:true};
  }
  if (!swap || swap.status !== "pending") {
    throw new Error("This swap proposal is no longer pending.");
  }
  if (!["accept","reject","cancel"].includes(payload.action))throw new Error("Invalid swap action.");
  if (payload.expectedRevision !== swap.revision) {
    throw new Error("Swap proposal changed; refresh and retry.");
  }
  const actor = assertTeamActor(state, payload.actorTeamCode, payload.participantId ?? "");
  const nowIso = new Date().toISOString();

  if (payload.action === "cancel") {
    if (actor.code !== swap.fromTeamCode) throw new Error("Only the proposing franchise can cancel this swap.");
    swap.status = "cancelled";
    swap.revision = randomUUID();
    swap.updatedAt = nowIso;
    return {
      type: "SWAP_CANCELLED",
      message: `${actor.code} cancelled their swap proposal (${swap.fromPlayerName} ↔ ${swap.toPlayerName}).`,
      teamCode: actor.code,
      playerName: `${swap.fromPlayerName} ↔ ${swap.toPlayerName}`,
    };
  }

  if (actor.code !== swap.toTeamCode) {
    throw new Error("Only the receiving franchise can accept or decline this swap.");
  }

  if (payload.action === "reject") {
    swap.status = "rejected";
    swap.revision = randomUUID();
    swap.updatedAt = nowIso;
    return {
      type: "SWAP_REJECTED",
      message: `${actor.code} declined ${swap.fromTeamCode}'s swap (${swap.fromPlayerName} ↔ ${swap.toPlayerName}).`,
      teamCode: actor.code,
      playerName: `${swap.fromPlayerName} ↔ ${swap.toPlayerName}`,
    };
  }

  if(payload.action!=="accept")throw new Error("Invalid swap action.");
  if(!swap.proposerConfirmed)throw new Error("Legacy proposal has no verified proposer consent. Cancel and submit reviewed terms again.");
  if(!Number.isSafeInteger(swap.cashDeltaLakh)||Math.abs(swap.cashDeltaLakh)>MAX_TRADE_LAKH||(swap.cashDeltaLakh!==0&&Math.abs(swap.cashDeltaLakh)<MIN_TRADE_LAKH))throw new Error("Invalid legacy cash compensation; cancel and propose again.");
  // Accept & settle swap atomically
  const fromTeam = state.teams.find((t) => t.code === swap.fromTeamCode);
  const toTeam = state.teams.find((t) => t.code === swap.toTeamCode);
  if (!fromTeam || !toTeam) throw new Error("Franchise not found.");
  if (!fromTeam.ownerParticipantId || seatFingerprint(fromTeam) !== swap.fromSeat) {
    throw new Error("Proposing franchise seat changed; swap cancelled.");
  }
  if (!toTeam.ownerParticipantId || seatFingerprint(toTeam) !== swap.toSeat) {
    throw new Error("Receiving franchise seat changed; swap cancelled.");
  }

  const fromIdx = fromTeam.squad.findIndex((p) => p.playerId === swap.fromPlayerId);
  const toIdx = toTeam.squad.findIndex((p) => p.playerId === swap.toPlayerId);
  if (fromIdx === -1 || toIdx === -1) {
    throw new Error("One of the players is no longer in the expected squad.");
  }

  const locked = (state.transfers || []).some(
    (l) => l.status === "open" && l.agreement && (l.playerId === swap.fromPlayerId || l.playerId === swap.toPlayerId),
  );
  if (locked) throw new Error("One of these players has an active locked cash trade agreement.");

  const fromPlayer = fromTeam.squad[fromIdx];
  const toPlayer = toTeam.squad[toIdx];
  assertSwapFeasible(state, fromTeam, toTeam, fromPlayer, toPlayer, swap.cashDeltaLakh);

  const fromLedger=assertLedger(purchases,fromPlayer,fromTeam),toLedger=assertLedger(purchases,toPlayer,toTeam);
  fromTeam.squad.splice(fromIdx, 1);
  toTeam.squad.splice(toIdx, 1);
  if (fromTeam.playingXI) fromTeam.playingXI = fromTeam.playingXI.filter((id) => id !== fromPlayer.playerId);
  if (toTeam.playingXI) toTeam.playingXI = toTeam.playingXI.filter((id) => id !== toPlayer.playerId);

  const settledFromPlayer: Purchase = {
    ...fromPlayer,
    teamCode: toTeam.code,
    teamName: toTeam.name,
    managerLabel: toTeam.ownerName || toTeam.code,
    auctionPriceLakh: fromPlayer.auctionPriceLakh ?? (wasTraded(state,fromPlayer.playerId)?undefined:fromPlayer.priceLakh),
    auctionTeamCode: fromPlayer.auctionTeamCode ?? (wasTraded(state,fromPlayer.playerId)?undefined:fromTeam.code),
  };
  const settledToPlayer: Purchase = {
    ...toPlayer,
    teamCode: fromTeam.code,
    teamName: fromTeam.name,
    managerLabel: fromTeam.ownerName || fromTeam.code,
    auctionPriceLakh: toPlayer.auctionPriceLakh ?? (wasTraded(state,toPlayer.playerId)?undefined:toPlayer.priceLakh),
    auctionTeamCode: toPlayer.auctionTeamCode ?? (wasTraded(state,toPlayer.playerId)?undefined:toTeam.code),
  };

  fromTeam.squad.push(settledToPlayer);
  toTeam.squad.push(settledFromPlayer);

  if(swap.cashDeltaLakh>0)moveCash(fromTeam,toTeam,swap.cashDeltaLakh);
  if(swap.cashDeltaLakh<0)moveCash(toTeam,fromTeam,-swap.cashDeltaLakh);
  purchases[fromLedger]=settledFromPlayer;
  purchases[toLedger]=settledToPlayer;
  invalidateConflicts(state,new Set([fromPlayer.playerId,toPlayer.playerId]),nowIso,swap.id);

  swap.status = "accepted";
  swap.acceptedRevision=swap.revision;
  swap.recipientConfirmedAt=nowIso;
  swap.revision = randomUUID();
  swap.updatedAt = nowIso;

  const cashText =
    swap.cashDeltaLakh > 0
      ? ` + ${formatCrore(swap.cashDeltaLakh)} (${fromTeam.code} → ${toTeam.code})`
      : swap.cashDeltaLakh < 0
        ? ` + ${formatCrore(Math.abs(swap.cashDeltaLakh))} (${toTeam.code} → ${fromTeam.code})`
        : "";
  return {
    type: "SWAP_ACCEPTED",
    message: `🤝 SWAP DONE! ${fromTeam.code} (${fromPlayer.playerName}) ↔ ${toTeam.code} (${toPlayer.playerName})${cashText}.`,
    teamCode: toTeam.code,
    playerName: `${fromPlayer.playerName} ↔ ${toPlayer.playerName}`,
    priceLakh: Math.abs(swap.cashDeltaLakh) || undefined,
  };
}
