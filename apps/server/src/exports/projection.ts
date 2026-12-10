import type {Purchase,RoomState} from "../types.js";

type ArchiveTelemetry = { purchases: Purchase[]; unsoldIndices: number[]; totalBids: number };
const knownMoney = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const sum = (values: number[]) => values.reduce((a,b)=>a+b,0);

/** Descriptive analytics only. Never infer original auction prices from trade prices. */
export function projectResultAnalytics(s: RoomState, telemetry?: ArchiveTelemetry) {
  const ledger=new Map((telemetry?.purchases??[]).map(p=>[p.playerId,p]));
  const sales = s.teams.flatMap(t => t.squad.map(p => {
    const original=ledger.get(p.playerId);
    const buyer=p.auctionTeamCode??original?.auctionTeamCode;
    const amount=p.auctionPriceLakh??original?.auctionPriceLakh;
    return ({
    id:p.playerId, name:p.playerName, role:p.role, currentTeam:t.code,
    originalTeam:buyer && s.teams.some(team=>team.code===buyer) ? buyer : null,
    auctionPriceLakh:knownMoney(amount) ? amount : null,
    basePriceLakh:knownMoney(p.basePriceLakh) && p.basePriceLakh>0 ? p.basePriceLakh : null,
    bidCount:knownMoney(p.bidCount) ? p.bidCount : null,
    lot:knownMoney(p.playerIndex) ? p.playerIndex : null,
  });}));
  const known = sales.filter(p=>p.auctionPriceLakh!==null && p.originalTeam!==null);
  const sorted = [...known].sort((a,b)=>b.auctionPriceLakh!-a.auctionPriceLakh! || a.id.localeCompare(b.id));
  const marked = known.filter(p=>p.basePriceLakh!==null);
  const markup = (p:typeof sales[number]) => p.auctionPriceLakh!/p.basePriceLakh!;
  const lowest = marked.length ? Math.min(...marked.map(markup)) : null;
  const topPrice = sorted[0]?.auctionPriceLakh ?? null;
  const highest = topPrice===null ? [] : sorted.filter(p=>p.auctionPriceLakh===topPrice);
  const bargains = lowest===null ? [] : marked.filter(p=>markup(p)===lowest).sort((a,b)=>a.id.localeCompare(b.id));
  const counts = s.auctionBidCounts;
  const teams = s.teams.map(t=>{
    const originals=known.filter(p=>p.originalTeam===t.code);
    const budget=s.settings.startingPurseLakh+(t.purseAdjustmentLakh??0);
    const bids=counts && Object.values(counts).every(knownMoney) && knownMoney(telemetry?.totalBids) && sum(Object.values(counts))===telemetry.totalBids && knownMoney(counts[t.code]??0) ? counts[t.code]??0 : null;
    return { code:t.code, name:t.name, knownAuctionSpendLakh:sum(originals.map(p=>p.auctionPriceLakh!)),
      knownAuctionBuys:originals.length, netSpentLakh:t.spentLakh, remainingLakh:t.purseLakh,
      adjustedBudgetLakh:budget, tradeNetLakh:t.tradeNetLakh??0,
      budgetUsedPct:budget>0?Math.round(t.spentLakh/budget*1000)/10:null,
      bids, squadSize:t.squad.length };
  });
  const allBids = teams.every(t=>t.bids!==null);
  const maxBids=allBids?Math.max(0,...teams.map(t=>t.bids!)):0;
  const trades=s.transfers?.filter(t=>t.status==="sold")??[];
  const swaps=s.swaps?.filter(t=>t.status==="accepted")??[];
  const tradeCounts=new Map(s.teams.map(t=>[t.code,0]));
  const count=(code:string|undefined|null)=>{if(code && tradeCounts.has(code))tradeCounts.set(code,tradeCounts.get(code)!+1);};
  for(const t of trades){count(t.sellerTeamCode);count(t.soldToTeamCode);}
  for(const t of swaps){count(t.fromTeamCode);count(t.toTeamCode);}
  const maxTrades=Math.max(0,...tradeCounts.values());
  const soldCount=telemetry?.purchases.length??null;
  // Completed snapshots deliberately discard unsoldIndices and the queue.
  const processed=s.result?.processedLots;
  const total=s.result?.totalLots;
  const consistent=knownMoney(processed)&&knownMoney(total)&&processed<=total&&soldCount!==null&&soldCount<=processed;
  const unsoldCount=consistent?processed!-soldCount!:null;
  return { soldCount,unsoldCount, remainingCount:consistent?total!-processed!:null,
    totalBids:knownMoney(telemetry?.totalBids)?telemetry.totalBids:null,
    knownSales:known.length, missingSales:sales.length-known.length,
    knownAuctionSpendLakh:sum(known.map(p=>p.auctionPriceLakh!)), sales:sorted, teams,
    highlights:{ highest,bargains,lowestMarkup:lowest,
      mostActive:maxBids>0?teams.filter(t=>t.bids===maxBids).map(t=>t.code):[],maxBids,
      mostTrades:maxTrades>0?[...tradeCounts].filter(([,n])=>n===maxTrades).map(([code])=>code).sort():[],maxTrades },
    cashTrades:trades.length, swaps:swaps.length };
}

export function projectArchive(s:RoomState,completedAt:string|null,expiresAt:string|null,telemetry?:ArchiveTelemetry){
 if(s.status!=="complete")throw new Error("Auction not completed.");
 return {roomId:s.roomId,version:s.version||0,completedAt,expiresAt,mode:s.settings.auctionMode||"mega",startingPurseLakh:s.settings.startingPurseLakh,result:s.result,analytics:projectResultAnalytics(s,telemetry),
 teams:s.teams.map(t=>{const squad=t.squad.map(p=>({id:p.playerId,name:p.playerName,role:p.role,country:p.country,overseas:p.isOverseas,priceLakh:p.priceLakh,basePriceLakh:p.basePriceLakh as number|undefined,imageUrl:p.primaryImage?.url??null}));const lineup=(t.playingXI||[]).map(id=>squad.find(p=>p.id===id)).filter((p):p is NonNullable<typeof p>=>Boolean(p));return {code:t.code,name:t.name,color:t.color,manager:t.ownerName||(t.isAiControlled?"AI Manager":""),purseLakh:t.purseLakh,spentLakh:t.spentLakh,tradeNetLakh:t.tradeNetLakh??0,purseAdjustmentLakh:t.purseAdjustmentLakh??0,maxSquadSize:t.maxSquadSize,maxOverseasPlayers:t.maxOverseasPlayers,squad,lineup,lineupStatus:t.playingXI===undefined?"Not saved":lineup.length===11?"Saved (11 selected)":"Incomplete"};}),
 rankings:(s.leaderboard||[]).map(r=>({rank:r.rank,code:r.teamCode,name:r.teamName,score:r.totalScore,grade:r.grade,manager:r.ownerName,playersCount:r.playersCount,verifiedPlayers:r.verifiedPlayers,breakdown:r.breakdown,scoringLineup:r.bestXI.map(p=>({id:p.playerId,name:p.playerName,role:p.role,overseas:p.isOverseas})),strengths:r.strengths,gaps:r.gaps})),trades:[...(s.transfers||[]).filter(t=>t.status==="sold").map(t=>({id:t.id,kind:"cash" as const,player:t.playerName,from:t.sellerTeamCode,to:t.soldToTeamCode||"",cashPayer:t.soldToTeamCode||"",cashRecipient:t.sellerTeamCode,priceLakh:t.soldPriceLakh||0,at:t.updatedAt})),...(s.swaps||[]).filter(sw=>sw.status==="accepted").map(sw=>({id:sw.id,kind:"swap" as const,player:`${sw.fromPlayerName} (${sw.fromTeamCode}) exchanged for ${sw.toPlayerName} (${sw.toTeamCode})`,from:sw.fromTeamCode,to:sw.toTeamCode,cashPayer:sw.cashDeltaLakh===0?"":sw.cashDeltaLakh<0?sw.toTeamCode:sw.fromTeamCode,cashRecipient:sw.cashDeltaLakh===0?"":sw.cashDeltaLakh<0?sw.fromTeamCode:sw.toTeamCode,priceLakh:Math.abs(sw.cashDeltaLakh),at:sw.updatedAt}))]};
}
export type Archive=ReturnType<typeof projectArchive>;
export type Cell=string|number;
const outcomeLabels={champion:"Auction champion",shared_champion:"Shared champions",early_finish:"Early finish - provisional leaders",no_contest:"No contest"};
const awardLabels={balance:"Best role balance",lineup:"Best projected scoring lineup",efficiency:"Best purse discipline"};
function resultRows(a:Archive):Cell[][]{
 const r=a.result;
 if(!r)return [["Scoring policy","Legacy standings (no championship declaration recorded)"]];
 return [["Outcome",outcomeLabels[r.outcome]],["Leaders",r.leaderCodes.join(", ")||"None"],["Policy",r.policy],["Lots processed",r.processedLots,r.totalLots],["Competing squads",r.competingTeams],["Squad target",r.targetSquad],["Scoring lineup target",r.targetLineup],["Role targets",`WK ${r.roleTargets.wk}, BAT ${r.roleTargets.bat}, AR ${r.roleTargets.ar}, BOWL ${r.roleTargets.bowl}`],["Score method","Depth 25 + balance 30 + lineup 30 + purse 15. Lineup quality is weighted by role coverage; unknown quality is neutral. Auction score, not a match prediction."],...r.awards.map(x=>[awardLabels[x.category],x.teamCodes.join(", "),x.points])];
}
export function reportSheets(a:Archive):{name:string;rows:Cell[][]}[]{return [
 {name:"Summary",rows:[["Boundary IPL Auction Studio"],["Room",a.roomId],["Format",a.mode],["Completed",a.completedAt||"Not recorded"],["Expires",a.expiresAt||"Not recorded"],["Starting purse (Lakh)",a.startingPurseLakh],["Franchises",a.teams.length],["Players sold",a.analytics?.soldCount??a.teams.reduce((n,t)=>n+t.squad.length,0)],...resultRows(a)]},
 {name:"Rankings",rows:[["Rank","Franchise","Name","Score","Grade","Depth /25","Balance /30","Lineup /30","Purse /15","Verified players","Squad size"],...a.rankings.map(r=>[r.rank||"Unranked",r.code,r.name,r.score,r.grade,r.breakdown?.depth??"",r.breakdown?.balance??"",r.breakdown?.starXI??"",r.breakdown?.efficiency??"",r.verifiedPlayers??"",r.playersCount??""])]},
 {name:"Squads",rows:[["Franchise","Player","Role","Country","Overseas","Final recorded price (Lakh)"],...a.teams.flatMap(t=>t.squad.map(p=>[t.code,p.name,p.role,p.country,p.overseas?"Yes":"No",p.priceLakh]))]},
 {name:"Finances",rows:[["Franchise","Manager","Net spent (Lakh)","Purse remaining (Lakh)","Net trade receipts (Lakh)","Purse adjustment (Lakh)"],...a.teams.map(t=>[t.code,t.manager,t.spentLakh,t.purseLakh,t.tradeNetLakh,t.purseAdjustmentLakh])]},
 {name:"Playing XI",rows:[["Franchise","Status","Position","Player","Role"],...a.teams.flatMap(t=>t.lineup.length?t.lineup.map((p,i)=>[t.code,t.lineupStatus,i+1,p.name,p.role]):[[t.code,t.lineupStatus,"","",""]])]},
 {name:"Trades",rows:[["Player / exchange","Cash sender","Cash recipient","Cash (Lakh)","Date","Transaction ID","Type","Player from","Player to"],...a.trades.map(t=>[t.player,t.cashPayer||"None",t.cashRecipient||"None",t.priceLakh,t.at,t.id,t.kind,t.from,t.to])]},
 ...(a.analytics?[{name:"Auction Analytics",rows:[["Known auction sales",a.analytics.knownSales],["Missing original sale provenance",a.analytics.missingSales],["Known original auction spend (Lakh)",a.analytics.knownAuctionSpendLakh],["Sold",a.analytics.soldCount??"Not recorded"],["Unsold",a.analytics.unsoldCount??"Not recorded"],["Not reached",a.analytics.remainingCount??"Not recorded"],["Bids",a.analytics.totalBids??"Not recorded"],["Cash trades",a.analytics.cashTrades],["Swaps",a.analytics.swaps],["Highest recorded sale",a.analytics.highlights.highest.map(p=>p.name).join(", "),a.analytics.highlights.highest[0]?.auctionPriceLakh??""],["Lowest recorded markup",a.analytics.highlights.bargains.map(p=>p.name).join(", "),a.analytics.highlights.lowestMarkup??""],["Most recorded bids",a.analytics.highlights.mostActive.join(", "),a.analytics.highlights.mostActive.length?a.analytics.highlights.maxBids:""],["Most recorded trade involvements",a.analytics.highlights.mostTrades.join(", "),a.analytics.highlights.mostTrades.length?a.analytics.highlights.maxTrades:""],["Franchise","Known original spend (Lakh)","Known buys","Adjusted budget (Lakh)","Net spend (Lakh)","Remaining (Lakh)","Bids"],...a.analytics.teams.map(t=>[t.code,t.knownAuctionSpendLakh,t.knownAuctionBuys,t.adjustedBudgetLakh,t.netSpentLakh,t.remainingLakh,t.bids??"Not recorded"])]},{name:"Auction Purchases",rows:[["Player","Original buyer","Final owner","Auction price (Lakh)","Base price (Lakh)","Bids","Catalogue index"],...a.analytics.sales.map(p=>[p.name,p.originalTeam??"",p.currentTeam,p.auctionPriceLakh??"",p.basePriceLakh??"",p.bidCount??"",p.lot??""])]}]:[]),
 ...(a.result?[{name:"Scoring Lineup",rows:[["Franchise","Player","Role","Overseas"],...a.rankings.flatMap(r=>(r.scoringLineup??[]).map(p=>[r.code,p.name,p.role,p.overseas?"Yes":"No"]))]}]:[])
];}

const CORE_SHEET_NAMES=new Set(["Summary","Rankings","Squads","Finances","Playing XI","Trades","Scoring Lineup","Auction Analytics","Auction Purchases"]);
function safeSheetName(raw:string,used:Set<string>):string{
 const base=raw.replace(/[\\/?*[\]:]/g,"").trim().slice(0,28)||"Team";
 let name=base,n=2;
 while(used.has(name)||CORE_SHEET_NAMES.has(name)){name=`${base.slice(0,26)}_${n++}`;}
 used.add(name);
 return name;
}
export function workbookSheets(a:Archive):{name:string;rows:Cell[][]}[]{
 const used=new Set<string>(CORE_SHEET_NAMES);
 const perTeam=a.teams.map(t=>{
  const xiSet=new Set(t.lineup.map(p=>p.id));
  const sorted=[...t.squad].sort((x,y)=>{
   const xIn=xiSet.has(x.id)?1:0,yIn=xiSet.has(y.id)?1:0;
   if(xIn!==yIn)return yIn-xIn;
   const xBase=x.basePriceLakh&&x.basePriceLakh>0?x.basePriceLakh:null;
   const yBase=y.basePriceLakh&&y.basePriceLakh>0?y.basePriceLakh:null;
   if(xBase===null&&yBase!==null)return 1;
   if(yBase===null&&xBase!==null)return -1;
   if(xBase!==null&&yBase!==null){const diff=x.priceLakh/xBase-y.priceLakh/yBase;if(Math.abs(diff)>0.001)return diff;}
   return y.priceLakh-x.priceLakh||x.name.localeCompare(y.name);
  });
  return {
   name:safeSheetName(t.code,used),
   rows:[
    [`${t.name} (${t.code}) - Squad purchase summary (saved XI first, then price/base ratio)`,t.manager?`Manager: ${t.manager}`:"Unclaimed",`Spent: ${t.spentLakh} L`,`Left: ${t.purseLakh} L`,t.lineupStatus],
    ["Order","Player","Role","Country","Overseas","Playing XI","Final Price (Lakh)","Base Price (Lakh)","Base Multiple"],
    ...sorted.map((p,i)=>{const base=p.basePriceLakh&&p.basePriceLakh>0?p.basePriceLakh:null;const mult=base!==null?Number((p.priceLakh/base).toFixed(2)):"";return [i+1,p.name,p.role,p.country,p.overseas?"Yes":"No",xiSet.has(p.id)?"XI":"Bench",p.priceLakh,base??"",mult];})
   ]
  };
 });
 return [...reportSheets(a),...perTeam];
}
