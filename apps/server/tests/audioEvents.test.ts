import assert from "node:assert/strict";
import test from "node:test";
import {audioBaseline,auctionCue} from "../../web/lib/auctionAudioEvents.js";
import type {RoomState} from "../../web/lib/types.js";
function room(version=1,type="PLAYER_ANNOUNCED",status="active",bidCount=0,set="Set A",id="p1"):RoomState{
 return {roomId:"QA",version,events:[{id:"e"+version,type}],teams:[{code:"CSK",ownerParticipantId:"seat-a"}],currentAuction:{player:{id,set},status,bidCount,highestTeamCode:"CSK"}} as unknown as RoomState;
}
test("audio transitions distinguish bid, outbid, sale, unsold, set, lot, counter and trade without snapshot replay",()=>{
 const first=room(),prev=audioBaseline(first);
 assert.equal(auctionCue(null,first),null);
 assert.equal(auctionCue(prev,first),null);
 assert.equal(auctionCue(prev,room(2,"BID_PLACED","active",1),"seat-a"),"myBid");
 assert.equal(auctionCue(prev,room(2,"BID_PLACED","active",1),"spectator"),"bid");
 const miRoom = room(2,"BID_PLACED","active",2,"Set A","p1");
 (miRoom.currentAuction as {highestTeamCode:string}).highestTeamCode = "MI";
 assert.equal(auctionCue(prev, miRoom, "seat-a"), "outbid");
 assert.equal(auctionCue(prev,room(2,"PLAYER_SOLD","sold",1)),"sold");
 assert.equal(auctionCue(prev,room(2,"PLAYER_UNSOLD","unsold")),"unsold");
 assert.equal(auctionCue(prev,room(2,"PLAYER_ANNOUNCED","active",0,"Set A","p2")),"newLot");
 assert.equal(auctionCue(prev,room(2,"PLAYER_ANNOUNCED","active",0,"Set B","p2")),"set");
 assert.equal(auctionCue(prev,room(2,"TRADE_COMPLETED")),"trade");
 assert.equal(auctionCue(prev,room(2,"SWAP_ACCEPTED")),"swapCompleted");
 assert.equal(auctionCue(prev,room(2,"TRADE_COUNTER")),"counterOffer");
 for(const kind of ["TRADE_LISTED","TRADE_OFFER","TRADE_AGREEMENT","SWAP_PROPOSED"])assert.equal(auctionCue(prev,room(2,kind)),"tradeAlert");
 const joined=room(100,"TRADE_COMPLETED");
 assert.equal(auctionCue(audioBaseline(joined),joined),null);
});
