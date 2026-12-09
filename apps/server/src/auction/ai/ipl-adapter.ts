import type { Player, Purchase, RoomState } from "../../types.js";
import { normalizeRole } from "../ranking.js";
import { computeNextBidLakh } from "../rules.js";
import { createPolicy, decide, type Observation, type Opportunity, type Bidder } from "../../auction-intelligence/decision.js";

function opportunity(p:Player):Opportunity {
  return {id:p.id,category:normalizeRole(p.role),minimum:p.basePrice,scarceSlot:p.isOverseas};
}

/** This adapter exposes only public pool, team and completed-sale information. */
export function observeIpl(state:RoomState,queue:readonly Player[],sales:readonly Purchase[],seed:number,now:number):Observation|null {
  const auction=state.currentAuction;
  if(!auction||auction.status!=="active"||state.paused||state.status!=="active")return null;
  // Quick/mini pools cannot support a 15-player minimum per team.
  const fairShare=Math.max(1,Math.floor(queue.length/Math.max(1,state.teams.length)));
  const future=queue.slice(state.currentPlayerIndex+1).map(opportunity);
  const market:Record<string,number[]>={};
  for(const p of sales){
    const role=normalizeRole(p.role),price=p.auctionPriceLakh??p.priceLakh;
    if(Number.isFinite(price)&&price>0)(market[role]??=[]).push(price);
  }
  const bidders:Bidder[]=[];
  for(const team of state.teams){
    if(!team.isAiControlled||team.ownerParticipantId)continue;
    const target=Math.min(team.maxSquadSize,18,fairShare);
    const desired={wk:Math.max(1,Math.floor(target*2/18)),bat:Math.floor(target*5/18),ar:Math.floor(target*4/18),bowl:Math.floor(target*5/18)};
    // Use the actual squad, including transfers. No fixed franchise strategy.
    const needs={...desired};
    let overseas=0;
    for(const p of team.squad){needs[normalizeRole(p.role)]--;if(p.isOverseas)overseas++;}
    for(const key of ["wk","bat","ar","bowl"] as const)needs[key]=Math.max(0,needs[key]);
    bidders.push({id:team.code,budget:team.purseLakh,slots:team.maxSquadSize-team.squad.length,scarceSlots:team.maxOverseasPlayers-overseas,
      holdings:team.squad.length,target,needs,policy:createPolicy(seed,team.code)});
  }
  return {seed,lot:opportunity(auction.player),bid:computeNextBidLakh(auction,state.settings),bidCount:auction.bidCount,leader:auction.highestTeamCode,
    openedAt:auction.deadlineAt-state.settings.bidTimerSeconds*1000,deadline:auction.deadlineAt,now,future,market,bidders};
}
export function decideIpl(state:RoomState,queue:readonly Player[],sales:readonly Purchase[],seed:number,now:number) {
  const observation=observeIpl(state,queue,sales,seed,now);
  return observation?decide(observation):{kind:"withdraw" as const};
}
