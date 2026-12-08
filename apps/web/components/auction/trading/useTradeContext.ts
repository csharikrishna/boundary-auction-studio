import type {AuctionRoomController} from "../../../hooks/useAuctionRoom";
export function useTradeContext(ctrl:AuctionRoomController){
 const {room,myTeam}=ctrl;
 const liveReservation=room?.status==="active"&&room.currentAuction?.status==="active"&&room.currentAuction.highestTeamCode===myTeam?.code?room.currentAuction:null;
 return {isTradeWindow:room?.status==="active"||room?.status==="ready",liveReservation,availablePurse:(myTeam?.purseLakh??0)-(liveReservation?.currentBidLakh??0),myOverseas:(myTeam?.squad.filter(p=>p.isOverseas).length??0)+Number(!!liveReservation?.player.isOverseas)};
}
