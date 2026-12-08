import { SYSTEM_ACTOR, type AuctionActor } from "../actor.js";
import { createHash, randomUUID } from "node:crypto";
import type { Franchise, Purchase, RoomState, TransferListing } from "../../types.js";
export const MIN_TRADE_LAKH = 20;
export const MAX_TRADE_LAKH = 50000;

export type TradeEventSpec = {
  noop?:boolean;
  type: string;
  message: string;
  teamCode?: string | null;
  playerName?: string;
  priceLakh?: number;
};

export function formatCrore(lakh: number): string {
  return `₹${(lakh / 100).toFixed(2)} Cr`;
}

export function assertTradeWindowOpen(state: RoomState): void {
  if (state.status !== "active" && state.status !== "ready") {
    throw new Error("Open player trades are only available while an auction session is active or between lots.");
  }
}

export function assertTeamActor(state: RoomState, teamCode: string, participantId: AuctionActor): Franchise {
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

export function assertTradePrice(lakh: number, label = "Trade price"): number {
  const clean = lakh;
  if (!Number.isSafeInteger(clean) || clean < MIN_TRADE_LAKH || clean > MAX_TRADE_LAKH) {
    throw new Error(`${label} must be between ₹20 L and ₹500.00 Cr.`);
  }
  return clean;
}

export function assertBuyerEligible(state: RoomState, buyer: Franchise, isOverseas: boolean, priceLakh: number): void {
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

export function requireOpenListing(state: RoomState, listingId: string): TransferListing {
  const listing = (state.transfers || []).find((item) => item.id === listingId);
  if (!listing) throw new Error("Transfer listing not found.");
  if (listing.status !== "open") throw new Error("This player listing is no longer open.");
  return listing;
}

export function seatFingerprint(team:Franchise):string { return createHash("sha256").update(team.ownerParticipantId||"").digest("hex"); }
export function requireRevision(actual:string,expected:string|undefined):void {if(expected!==actual)throw new Error("Trade terms changed or client is outdated. Review the latest terms.");}
export function assertLedger(purchases:Purchase[],player:Purchase,team:Franchise):number {
  let index=-1;
  for(let i=0;i<purchases.length;i++){
    const p=purchases[i];
    if(p.playerId!==player.playerId)continue;
    if(index!==-1||p.teamCode!==team.code)throw new Error("Player ownership ledger is inconsistent; refresh room before trading.");
    index=i;
  }
  if(index===-1)throw new Error("Player ownership ledger is inconsistent; refresh room before trading.");
  return index;
}
export function wasTraded(state:RoomState,id:string):boolean{
  return (state.transfers??[]).some(t=>t.playerId===id&&t.status==="sold")||(state.swaps??[]).some(s=>s.status==="accepted"&&(s.fromPlayerId===id||s.toPlayerId===id));
}
export function invalidateConflicts(state:RoomState,players:Set<string>,now:string,exceptId?:string):void{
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
export function assertSwapFeasible(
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

