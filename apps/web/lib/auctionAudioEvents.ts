import type {RoomState} from "./types";
import type {AuctionSoundKind} from "./sound";
export type AudioBaseline={roomId:string;version:number;bidCount:number;playerId?:string;auctionStatus?:string;lastEventId?:string;set?:string};
export function audioBaseline(room:RoomState):AudioBaseline{
 const lot=room.currentAuction;
 return {roomId:room.roomId,version:room.version??0,bidCount:lot?.bidCount??0,playerId:lot?.player.id,auctionStatus:lot?.status,lastEventId:room.events[0]?.id,set:lot?.player.set};
}
/** Only genuinely new events make noise. Initial joins and reconnect snapshots establish a silent baseline. */
export function auctionCue(previous:AudioBaseline|null,room:RoomState,viewerSeatId?:string):AuctionSoundKind|null{
 if(!previous||previous.roomId!==room.roomId||(room.version??0)<=previous.version)return null;
 const lot=room.currentAuction;
 const index=previous.lastEventId?room.events.findIndex(e=>e.id===previous.lastEventId):-1;
 // If the retained window no longer overlaps, do not replay arbitrary historical notifications.
 const fresh=index>=0?room.events.slice(0,index):(room.version??0)===previous.version+1?room.events.slice(0,1):[];
 if(fresh.some(e=>e.type==="TRADE_COMPLETED"||e.type==="SWAP_ACCEPTED"))return "trade";
 if(fresh.some(e=>e.type==="PLAYER_SOLD")||lot?.status==="sold"&&(previous.auctionStatus!=="sold"||previous.playerId!==lot.player.id))return "sold";
 if(fresh.some(e=>e.type==="PLAYER_UNSOLD")||lot?.status==="unsold"&&(previous.auctionStatus!=="unsold"||previous.playerId!==lot.player.id))return "unsold";
 if(fresh.some(e=>["TRADE_LISTED","TRADE_OFFER","TRADE_COUNTER","TRADE_AGREEMENT","SWAP_PROPOSED"].includes(e.type)))return "tradeAlert";
 if(lot?.status==="active"&&previous.set&&lot.player.set!==previous.set)return "set";
 if(lot&&lot.player.id===previous.playerId&&lot.bidCount>previous.bidCount){
  const own=room.teams.some(t=>t.ownerParticipantId&&t.ownerParticipantId===viewerSeatId&&t.code===lot.highestTeamCode);
  return own?"myBid":"bid";
 }
 return null;
}
