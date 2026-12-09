import type {RoomState} from "../types.js";
export function projectArchive(s:RoomState,completedAt:string|null,expiresAt:string|null){
 if(s.status!=="complete")throw new Error("Auction not completed.");
 return {roomId:s.roomId,version:s.version||0,completedAt,expiresAt,mode:s.settings.auctionMode||"mega",startingPurseLakh:s.settings.startingPurseLakh,
 teams:s.teams.map(t=>{const squad=t.squad.map(p=>({id:p.playerId,name:p.playerName,role:p.role,country:p.country,overseas:p.isOverseas,priceLakh:p.priceLakh,basePriceLakh:p.basePriceLakh as number|undefined,imageUrl:p.primaryImage?.url??null}));const lineup=(t.playingXI||[]).map(id=>squad.find(p=>p.id===id)).filter((p):p is NonNullable<typeof p>=>Boolean(p));return {code:t.code,name:t.name,color:t.color,manager:t.ownerName||"",purseLakh:t.purseLakh,spentLakh:t.spentLakh,tradeNetLakh:t.tradeNetLakh??0,purseAdjustmentLakh:t.purseAdjustmentLakh??0,maxSquadSize:t.maxSquadSize,maxOverseasPlayers:t.maxOverseasPlayers,squad,lineup,lineupStatus:t.playingXI===undefined?"Not saved":lineup.length===11?"Saved (11 selected)":"Incomplete"};}),
 rankings:(s.leaderboard||[]).map(r=>({rank:r.rank,code:r.teamCode,name:r.teamName,score:r.totalScore,grade:r.grade})),trades:[...(s.transfers||[]).filter(t=>t.status==="sold").map(t=>({id:t.id,kind:"cash" as const,player:t.playerName,from:t.sellerTeamCode,to:t.soldToTeamCode||"",cashPayer:t.soldToTeamCode||"",cashRecipient:t.sellerTeamCode,priceLakh:t.soldPriceLakh||0,at:t.updatedAt})),...(s.swaps||[]).filter(sw=>sw.status==="accepted").map(sw=>({id:sw.id,kind:"swap" as const,player:`${sw.fromPlayerName} (${sw.fromTeamCode}) exchanged for ${sw.toPlayerName} (${sw.toTeamCode})`,from:sw.fromTeamCode,to:sw.toTeamCode,cashPayer:sw.cashDeltaLakh===0?"":sw.cashDeltaLakh<0?sw.toTeamCode:sw.fromTeamCode,cashRecipient:sw.cashDeltaLakh===0?"":sw.cashDeltaLakh<0?sw.fromTeamCode:sw.toTeamCode,priceLakh:Math.abs(sw.cashDeltaLakh),at:sw.updatedAt}))]};
}
export type Archive=ReturnType<typeof projectArchive>;
export type Cell=string|number;
export function reportSheets(a:Archive):{name:string;rows:Cell[][]}[]{return [
 {name:"Summary",rows:[["Boundary IPL Auction Studio"],["Room",a.roomId],["Format",a.mode],["Completed",a.completedAt||"Not recorded"],["Expires",a.expiresAt||"Not recorded"],["Starting purse (Lakh)",a.startingPurseLakh],["Franchises",a.teams.length],["Players sold",a.teams.reduce((n,t)=>n+t.squad.length,0)]]},
 {name:"Rankings",rows:[["Rank","Franchise","Name","Score","Grade"],...a.rankings.map(r=>[r.rank,r.code,r.name,r.score,r.grade])]},
 {name:"Squads",rows:[["Franchise","Player","Role","Country","Overseas","Final price (Lakh)"],...a.teams.flatMap(t=>t.squad.map(p=>[t.code,p.name,p.role,p.country,p.overseas?"Yes":"No",p.priceLakh]))]},
 {name:"Finances",rows:[["Franchise","Manager","Net spent (Lakh)","Purse remaining (Lakh)","Net trade receipts (Lakh)","Purse adjustment (Lakh)"],...a.teams.map(t=>[t.code,t.manager,t.spentLakh,t.purseLakh,t.tradeNetLakh,t.purseAdjustmentLakh])]},
 {name:"Playing XI",rows:[["Franchise","Status","Position","Player","Role"],...a.teams.flatMap(t=>t.lineup.length?t.lineup.map((p,i)=>[t.code,t.lineupStatus,i+1,p.name,p.role]):[[t.code,t.lineupStatus,"","",""]])]},
 {name:"Trades",rows:[["Player / exchange","Cash sender","Cash recipient","Cash (Lakh)","Date","Transaction ID","Type","Player from","Player to"],...a.trades.map(t=>[t.player,t.cashPayer||"None",t.cashRecipient||"None",t.priceLakh,t.at,t.id,t.kind,t.from,t.to])]}
];}

const CORE_SHEET_NAMES=new Set(["Summary","Rankings","Squads","Finances","Playing XI","Trades"]);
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
   const xBase=x.basePriceLakh&&x.basePriceLakh>0?x.basePriceLakh:x.priceLakh||1;
   const yBase=y.basePriceLakh&&y.basePriceLakh>0?y.basePriceLakh:y.priceLakh||1;
   const diff=x.priceLakh/xBase-y.priceLakh/yBase;
   if(Math.abs(diff)>0.001)return diff;
   return y.priceLakh-x.priceLakh||x.name.localeCompare(y.name);
  });
  return {
   name:safeSheetName(t.code,used),
   rows:[
    [`${t.name} (${t.code}) - Best to Worst Purchases`,t.manager?`Manager: ${t.manager}`:"Unclaimed",`Spent: ${t.spentLakh} L`,`Left: ${t.purseLakh} L`,t.lineupStatus],
    ["Rank","Player","Role","Country","Overseas","Playing XI","Final Price (Lakh)","Base Price (Lakh)","Base Multiple"],
    ...sorted.map((p,i)=>{const base=p.basePriceLakh&&p.basePriceLakh>0?p.basePriceLakh:p.priceLakh;const mult=base>0?Number((p.priceLakh/base).toFixed(2)):1;return [i+1,p.name,p.role,p.country,p.overseas?"Yes":"No",xiSet.has(p.id)?"XI":"Bench",p.priceLakh,base,mult];})
   ]
  };
 });
 return [...reportSheets(a),...perTeam];
}
