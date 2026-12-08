import type {RoomState} from "../types.js";
export function projectArchive(s:RoomState,completedAt:string|null,expiresAt:string|null){
 if(s.status!=="complete")throw new Error("Auction not completed.");
 return {roomId:s.roomId,version:s.version||0,completedAt,expiresAt,mode:s.settings.auctionMode||"mega",startingPurseLakh:s.settings.startingPurseLakh,
 teams:s.teams.map(t=>{const squad=t.squad.map(p=>({id:p.playerId,name:p.playerName,role:p.role,country:p.country,overseas:p.isOverseas,priceLakh:p.priceLakh,imageUrl:p.primaryImage?.url??null}));const lineup=(t.playingXI||[]).map(id=>squad.find(p=>p.id===id)).filter((p):p is NonNullable<typeof p>=>Boolean(p));return {code:t.code,name:t.name,color:t.color,manager:t.ownerName||"",purseLakh:t.purseLakh,spentLakh:t.spentLakh,maxSquadSize:t.maxSquadSize,maxOverseasPlayers:t.maxOverseasPlayers,squad,lineup,lineupStatus:t.playingXI===undefined?"Not saved":lineup.length===11?"Saved (11 selected)":"Incomplete"};}),
 rankings:(s.leaderboard||[]).map(r=>({rank:r.rank,code:r.teamCode,name:r.teamName,score:r.totalScore,grade:r.grade})),trades:(s.transfers||[]).filter(t=>t.status==="sold").map(t=>({player:t.playerName,from:t.sellerTeamCode,to:t.soldToTeamCode||"",priceLakh:t.soldPriceLakh||0,at:t.updatedAt}))};
}
export type Archive=ReturnType<typeof projectArchive>;
export type Cell=string|number;
export function reportSheets(a:Archive):{name:string;rows:Cell[][]}[]{return [
 {name:"Summary",rows:[["Boundary IPL Auction Studio"],["Room",a.roomId],["Format",a.mode],["Completed",a.completedAt||"Not recorded"],["Expires",a.expiresAt||"Not recorded"],["Starting purse (Lakh)",a.startingPurseLakh],["Franchises",a.teams.length],["Players sold",a.teams.reduce((n,t)=>n+t.squad.length,0)]]},
 {name:"Rankings",rows:[["Rank","Franchise","Name","Score","Grade"],...a.rankings.map(r=>[r.rank,r.code,r.name,r.score,r.grade])]},
 {name:"Squads",rows:[["Franchise","Player","Role","Country","Overseas","Final price (Lakh)"],...a.teams.flatMap(t=>t.squad.map(p=>[t.code,p.name,p.role,p.country,p.overseas?"Yes":"No",p.priceLakh]))]},
 {name:"Finances",rows:[["Franchise","Manager","Net spent (Lakh)","Purse remaining (Lakh)"],...a.teams.map(t=>[t.code,t.manager,t.spentLakh,t.purseLakh])]},
 {name:"Playing XI",rows:[["Franchise","Status","Position","Player","Role"],...a.teams.flatMap(t=>t.lineup.length?t.lineup.map((p,i)=>[t.code,t.lineupStatus,i+1,p.name,p.role]):[[t.code,t.lineupStatus,"","",""]])]},
 {name:"Trades",rows:[["Player","From","To","Price (Lakh)","Date"],...a.trades.map(t=>[t.player,t.from,t.to,t.priceLakh,t.at])]}
];}
