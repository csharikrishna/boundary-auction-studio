import type {RoomState} from "./types";
import {formatMoney} from "./teams";
export function cashDirectionText(from:string,to:string,cash:number):string{
 return cash===0?"No cash compensation":cash>0?`${from} pays ${to} ${formatMoney(cash)}`:`${to} pays ${from} ${formatMoney(-cash)}`;
}
export function swapImpact(room:RoomState,fromCode:string,toCode:string,fromId:string,toId:string,cash:number){
 const from=room.teams.find(t=>t.code===fromCode),to=room.teams.find(t=>t.code===toCode);
 const fromPlayer=from?.squad.find(p=>p.playerId===fromId),toPlayer=to?.squad.find(p=>p.playerId===toId);
 let error="",summary="";
 const sides:Array<{code:string;manager:string;before:number;after:number;osBefore:number;osAfter:number;squadSize:number;xiRemoved:boolean}>=[];
 if(!from||!to||!fromPlayer||!toPlayer||!from.ownerParticipantId||!to.ownerParticipantId||fromCode===toCode||fromId===toId)return {fromPlayer,toPlayer,error:"Player ownership or manager changed.",summary,sides};
 if(room.status!=="active"&&room.status!=="ready")error="Trading window is closed.";
 if(!Number.isSafeInteger(cash)||Math.abs(cash)>50000||(cash!==0&&Math.abs(cash)<20))error="Cash must be zero or between ₹20 L and ₹500 Cr.";
 for(const [team,outgoing,incoming,delta] of [[from,fromPlayer,toPlayer,-cash],[to,toPlayer,fromPlayer,cash]] as const){
  const lot=room.status==="active"&&room.currentAuction?.status==="active"&&room.currentAuction.highestTeamCode===team.code?room.currentAuction:null;
  const os=team.squad.filter(p=>p.isOverseas).length,after=os-Number(outgoing.isOverseas)+Number(incoming.isOverseas);
  const available=team.purseLakh-(lot?.currentBidLakh??0);
  if(available+delta<0)error=`${team.code} has only ${formatMoney(available)} available after live bids.`;
  if(after+Number(!!lot?.player.isOverseas)>team.maxOverseasPlayers)error=`${team.code} would exceed its overseas limit.`;
  if(team.squad.length+Number(!!lot)>team.maxSquadSize)error=`${team.code} has no capacity after its active bid.`;
  sides.push({code:team.code,manager:team.ownerName??team.code,before:team.purseLakh,after:team.purseLakh+delta,osBefore:os,osAfter:after,squadSize:team.squad.length,xiRemoved:!!team.playingXI?.includes(outgoing.playerId)});
  summary+=`${team.code}: purse ${formatMoney(team.purseLakh)} to ${formatMoney(team.purseLakh+delta)}, overseas ${os} to ${after}, squad ${team.squad.length}, ${team.playingXI?.includes(outgoing.playerId)?"outgoing player removed from XI.":"XI unchanged."} `;
 }
 return {fromPlayer,toPlayer,error,summary,sides};
}
