import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { isAllowedWebhookDestination } from "../src/auction/rules.js";
import { issueParticipantCredential, verifyParticipantCredential } from "../src/infra/participantSession.js";
import { isPublicAddress } from "../src/infra/webhookDelivery.js";
import { createSupabaseStore } from "../src/infra/supabaseStore.js";
import type { AuctionSnapshot, RoomState } from "../src/types.js";

const snapshot = JSON.parse(await readFile(new URL("../../../data/auction-snapshot.json", import.meta.url), "utf8")) as AuctionSnapshot;

test("server credentials are unguessable, tamper evident and room bound", () => {
  const token = issueParticipantCredential("ROOM1");
  assert.equal(verifyParticipantCredential("room1", token), token);
  assert.equal(verifyParticipantCredential("ROOM2", token), "");
  assert.equal(verifyParticipantCredential("ROOM1", token.slice(0,-1) + (token.endsWith("a") ? "b" : "a")), "");
  assert.notEqual(issueParticipantCredential("ROOM1"), token);
  assert.equal(verifyParticipantCredential("ROOM1", "browser-supplied-id"), "");
});
test("webhook egress is limited to explicit provider hosts and paths", () => {
  assert.equal(isAllowedWebhookDestination("https://discord.com/api/webhooks/123/token"), true);
  assert.equal(isAllowedWebhookDestination("https://hooks.slack.com/services/T/B/token"), true);
  assert.equal(isAllowedWebhookDestination("https://example.org/api/webhooks/123/token"), false);
  assert.equal(isAllowedWebhookDestination("https://discord.com.evil.example/api/webhooks/123/token"), false);
  assert.equal(isAllowedWebhookDestination("https://discord.com/other"), false);
});
test("trade cannot consume funds or squad slots reserved by live leading bid", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", {participantId:"seller",managerName:"Seller",teamCode:"CSK"});
  engine.joinRoom("STARTER", {participantId:"buyer",managerName:"Buyer",teamCode:"MI"});
  engine.start("STARTER","seller");
  engine.bid("STARTER","CSK","seller");
  const state = (engine as unknown as {rooms:Map<string,RoomState>}).rooms.get("STARTER")!;
  state.currentAuction!.deadlineAt = Date.now() - 1;
  engine.tick();
  const signed = state.teams.find(t => t.code === "CSK")!.squad[0];
  const listing = engine.listPlayerForTrade("STARTER",{sellerTeamCode:"CSK",playerId:signed.playerId,askingPriceLakh:500,participantId:"seller"}).transfers![0];
  engine.next("STARTER","seller");
  engine.bid("STARTER","MI","buyer");
  const buyer = state.teams.find(t=>t.code==="MI")!;
  buyer.purseLakh = state.currentAuction!.currentBidLakh + 499;
  assert.throws(()=>engine.buyTradeListingDirect("STARTER",{listingId:listing.id,buyerTeamCode:"MI",participantId:"buyer",expectedPriceLakh:listing.askingPriceLakh,expectedRevision:listing.revision??listing.updatedAt}), /available purse/);
  buyer.purseLakh = 12000;
  buyer.maxSquadSize = 1;
  assert.throws(()=>engine.buyTradeListingDirect("STARTER",{listingId:listing.id,buyerTeamCode:"MI",participantId:"buyer",expectedPriceLakh:listing.askingPriceLakh,expectedRevision:listing.revision??listing.updatedAt}), /squad slots/);
  assert.equal(state.transfers![0].status,"open");
});
test("persistence HTTP failure is observable rather than silently successful", async (t) => {
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:403}));
  const db=createSupabaseStore("https://example.invalid","test-key");
  await assert.rejects(db.saveRoomSnapshot("ROOM1",{},"ready"), /403/);
  assert.ok(db.health().lastErrorAt);
  assert.equal(db.health().lastSuccessAt,null);
});

test("webhook DNS validation rejects nonpublic IPv4 and IPv6", () => {
  for (const address of ["127.0.0.1","169.254.169.254","10.0.0.1","::1","::ffff:127.0.0.1","fc00::1","2001:db8::1","192.0.2.1"]) assert.equal(isPublicAddress(address),false,address);
  assert.equal(isPublicAddress("8.8.8.8"),true);
  assert.equal(isPublicAddress("2606:4700::1111"),true);
});
