import assert from "node:assert/strict";
import test from "node:test";
import { submitCashReview, confirmCashAgreement, type CashCommandPort, type PreSubmitAction } from "../../web/components/auction/trading/cashTradeCommands.js";

test("review commands preserve exact price, actor, revision and offer identity",async()=>{
  const calls: Array<{event:string;payload:Record<string,unknown>}>=[];
  const port:CashCommandPort={normalizedRoomId:"ROOM",participantId:"token",emitWsOrRest:async(event,payload)=>{calls.push({event,payload});return true;}};
  const actions:PreSubmitAction[]=[
    {kind:"buy",priceLakh:400,expectedRevision:"r1"},
    {kind:"offer",priceLakh:300,expectedRevision:"r2",expectedOfferRevision:"o2",note:"test",isUpdate:true},
    {kind:"accept",offerId:"offer3",buyerTeamCode:"MI",priceLakh:500,expectedRevision:"r3"},
    {kind:"accept_counter",offerId:"offer4",priceLakh:600,expectedRevision:"r4"},
  ];
  for(const a of actions)assert.equal(await submitCashReview(port,"listing","CSK",a),true);
  await confirmCashAgreement(port,"listing","CSK","agreement",700);
  assert.deepEqual(calls.map(c=>c.event),["trade:buy","trade:offer","trade:respond","trade:respond","trade:respond"]);
  assert.equal(calls[0].payload.expectedPriceLakh,400);
  assert.equal(calls[1].payload.expectedOfferRevision,"o2");
  assert.equal(calls[2].payload.offerId,"offer3");
  assert.equal(calls[2].payload.actorTeamCode,"CSK");
  assert.equal(calls[3].payload.action,"accept_counter");
  assert.equal(calls[4].payload.expectedRevision,"agreement");
  assert.equal(calls[4].payload.expectedPriceLakh,700);
  for(const call of calls){assert.equal(call.payload.roomId,"ROOM");assert.equal(call.payload.listingId,"listing");assert.equal(call.payload.participantId,"token");}
});
