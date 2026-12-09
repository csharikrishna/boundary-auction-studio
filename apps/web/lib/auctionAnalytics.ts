import type {RoomState} from "./types";
export function buildAuctionAnalytics(room:RoomState){
 const completedTrades=(room.transfers??[]).filter(t=>t.status==="sold");
 const completedSwaps=(room.swaps??[]).filter(s=>s.status==="accepted");
 const traded=new Set([...completedTrades.map(t=>t.playerId),...completedSwaps.flatMap(s=>[s.fromPlayerId,s.toPlayerId])]);
 const players=room.teams.flatMap(team=>team.squad.map(p=>{
   const known=p.auctionPriceLakh??(!traded.has(p.playerId)?p.priceLakh:undefined);
   return {id:p.playerId,name:p.playerName,team:team.code,originalTeam:p.auctionTeamCode??(!traded.has(p.playerId)?team.code:undefined),auctionPrice:known,price:p.priceLakh,base:p.basePriceLakh,bids:p.bidCount,role:p.role,lot:p.playerIndex};
 }));
 const known=players.filter((p):p is typeof p & {auctionPrice:number}=>p.auctionPrice!==undefined);
 const sorted=[...known].sort((a,b)=>b.auctionPrice-a.auctionPrice);
 const sum=(ns:number[])=>ns.reduce((a,b)=>a+b,0);
 const roleMap=new Map<string,number>();for(const p of known)roleMap.set(p.role,(roleMap.get(p.role)||0)+p.auctionPrice);
 const flow=new Map<string,{paid:number;received:number}>();
 const addFlow=(from:string,to:string,amount:number)=>{if(!from||!to||!Number.isSafeInteger(amount)||amount<0)return;const a=flow.get(from)??{paid:0,received:0},b=flow.get(to)??{paid:0,received:0};a.paid+=amount;b.received+=amount;flow.set(from,a);flow.set(to,b);};
 for(const t of completedTrades)if(t.soldToTeamCode)addFlow(t.soldToTeamCode,t.sellerTeamCode,t.soldPriceLakh??0);
 for(const s of completedSwaps)if(s.cashDeltaLakh>0)addFlow(s.fromTeamCode,s.toTeamCode,s.cashDeltaLakh);else if(s.cashDeltaLakh<0)addFlow(s.toTeamCode,s.fromTeamCode,-s.cashDeltaLakh);
 const teams=room.teams.map(t=>{
   const signed=known.filter(p=>p.originalTeam===t.code);
   const prices=signed.map(p=>p.auctionPrice);
   const purseAdjustment=t.purseAdjustmentLakh??0;
   const effectiveBudget=room.settings.startingPurseLakh+purseAdjustment;
   return {purseAdjustment,effectiveBudget,budgetUsedPct:effectiveBudget>0?t.spentLakh/effectiveBudget*100:null,reconciliationDelta:effectiveBudget-t.spentLakh-t.purseLakh,code:t.code,manager:t.ownerName??"",net:t.spentLakh,tradeNet:t.tradeNetLakh??0,tradePaid:flow.get(t.code)?.paid??0,tradeReceived:flow.get(t.code)?.received??0,purse:t.purseLakh,count:t.squad.length,auctionCount:prices.length,auctionSpend:sum(prices),average:prices.length?sum(prices)/prices.length:null,highest:prices.length?Math.max(...prices):null,lowest:prices.length?Math.min(...prices):null,bids:room.auctionBidCounts?.[t.code]??room.events.filter(e=>e.type==="BID_PLACED"&&e.teamCode===t.code).length};
 });
 const total=room.stats?.totalBids??sum(players.map(p=>p.bids));
 const processed=room.stats?.processedCount??players.length;
 const started=processed+(room.currentAuction?.status==="active"?1:0);
 return {players,known,sorted,teams,roles:[...roleMap.entries()].sort((a,b)=>b[1]-a[1]),mostContested:[...players].sort((a,b)=>b.bids-a.bids),bestValue:[...known].filter(p=>p.base>0).sort((a,b)=>a.auctionPrice/a.base-b.auctionPrice/b.base),trend:[...known].sort((a,b)=>a.lot-b.lot),avgBids:started?total/started:null,total,processed,completeBidCounts:!!room.auctionBidCounts,tradeCount:completedTrades.length+completedSwaps.length,cashTradeCount:completedTrades.length,swapCount:completedSwaps.length,straightSwapCount:completedSwaps.filter(s=>s.cashDeltaLakh===0).length,swapCashVolume:sum(completedSwaps.map(s=>Math.abs(s.cashDeltaLakh))),tradeVolume:sum(completedTrades.map(t=>t.soldPriceLakh||0))+sum(completedSwaps.map(s=>Math.abs(s.cashDeltaLakh))),auctionSpend:sum(known.map(p=>p.auctionPrice)),missing:players.length-known.length};
}
