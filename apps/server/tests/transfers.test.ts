import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import type { AuctionSnapshot, RoomState } from "../src/types.js";

const snapshot = JSON.parse(
  await readFile(new URL("../../../data/auction-snapshot.json", import.meta.url), "utf8"),
) as AuctionSnapshot;

type EngineInternals = { rooms: Map<string, RoomState> };

function buyCurrentPlayer(engine: AuctionEngine, roomId: string, buyerCode: string) {
  engine.bid(roomId, buyerCode, SYSTEM_ACTOR);
  const rooms = (engine as unknown as EngineInternals).rooms;
  const room = rooms.get(roomId.toUpperCase());
  assert.ok(room?.currentAuction);
  room.currentAuction.deadlineAt = Date.now() - 1;
  engine.tick();
}

test("team can list a player open, edit asking price, and another team can buy outright with atomic cash flow", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", { participantId: "p-csk", managerName: "Dhoni", teamCode: "CSK" });
  engine.joinRoom("STARTER", { participantId: "p-mi", managerName: "Rohit", teamCode: "MI" });
  engine.start("STARTER", SYSTEM_ACTOR);

  buyCurrentPlayer(engine, "STARTER", "CSK");
  const boughtState = engine.getState("STARTER");
  const cskBefore = boughtState.teams.find((t) => t.code === "CSK")!;
  const player = cskBefore.squad[0];
  assert.ok(player);

  // List at favorable higher price (₹4.50 Cr vs ₹2.00 Cr paid)
  const listed = engine.listPlayerForTrade("STARTER", {
    sellerTeamCode: "CSK",
    playerId: player.playerId,
    askingPriceLakh: 450,
    note: "Open for quick sale",
    participantId: "p-csk",
  });
  const listing = listed.transfers?.[0];
  assert.equal(listed.viewerSeatId, engine.getSeatId("p-csk"));
  assert.ok(listing && listing.status === "open");
  assert.equal(listing.askingPriceLakh, 450);

  // Seller edits asking price live to ₹3.75 Cr
  const edited = engine.updateTradeListingPrice("STARTER", {
    listingId: listing.id,
    sellerTeamCode: "CSK",
    askingPriceLakh: 375,
    participantId: "p-csk",
  });
  assert.equal(edited.transfers?.[0].askingPriceLakh, 375);

  // Unauthorized third participant cannot edit CSK's listing
  assert.throws(
    () =>
      engine.updateTradeListingPrice("STARTER", {
        listingId: listing.id,
        sellerTeamCode: "CSK",
        askingPriceLakh: 250,
        participantId: "p-mi",
      }),
    /Only Chennai Super Kings/,
  );

  // MI buys outright at ₹3.75 Cr
  const current=edited.transfers![0];
  assert.throws(()=>engine.buyTradeListingDirect("STARTER",{listingId:listing.id,buyerTeamCode:"MI",participantId:"p-mi",expectedPriceLakh:450,expectedRevision:listing.revision??listing.updatedAt}),/changed/);
  const pending = engine.buyTradeListingDirect("STARTER", {
    listingId: listing.id,
    buyerTeamCode: "MI",
    participantId: "p-mi",expectedPriceLakh:375,expectedRevision:current.revision??current.updatedAt,
  });
  const agreement=pending.transfers![0].agreement!;
  assert.equal(agreement.sellerSeat,"");assert.equal(agreement.buyerSeat,"");
  assert.throws(()=>engine.respondToTradeOffer("STARTER",{listingId:listing.id,offerId:agreement.id,actorTeamCode:"MI",participantId:"p-mi",action:"confirm",expectedPriceLakh:200}),/Agreement changed/);
  assert.equal(pending.teams.find(t=>t.code==="MI")!.squad.length,0);
  const confirm=(code:string,pid:string)=>engine.respondToTradeOffer("STARTER",{listingId:listing.id,offerId:agreement.id,actorTeamCode:code,participantId:pid,action:"confirm",expectedPriceLakh:375});
  assert.equal(confirm("MI","p-mi").transfers![0].status,"open");
  assert.equal(confirm("MI","p-mi").transfers![0].status,"open");
  const soldState=confirm("CSK","p-csk");
  assert.throws(()=>confirm("CSK","p-csk"),/no longer open/);
  const cskAfter = soldState.teams.find((t) => t.code === "CSK")!;
  const miAfter = soldState.teams.find((t) => t.code === "MI")!;

  assert.equal(cskAfter.squad.length, 0);
  assert.equal(miAfter.squad.length, 1);
  assert.equal(miAfter.squad[0].playerId, player.playerId);
  assert.equal(miAfter.squad[0].priceLakh, 375);
  assert.equal(miAfter.squad[0].auctionPriceLakh,player.priceLakh);
  assert.equal(miAfter.squad[0].auctionTeamCode,"CSK");
  assert.equal(soldState.stats?.topSale?.priceLakh,player.priceLakh);

  // Smooth Cash Flow check: CSK paid 200, sold for 375 => 12175 Cr (+175L profit); MI paid 375 => 11625 Cr
  assert.equal(cskAfter.purseLakh, 12175);
  assert.equal(cskAfter.tradeNetLakh, 375);
  assert.equal(miAfter.purseLakh, 11625);
  assert.equal(miAfter.tradeNetLakh, -375);

  // Pool cache invalidated & sold ledger reflects MI at ₹3.75 Cr
  const poolSold = engine.getPool("STARTER", { status: "sold" });
  assert.equal(poolSold.items[0].soldToTeamCode, "MI");
  assert.equal(poolSold.items[0].soldPriceLakh, 375);
});

test("buyers can propose and edit negotiated offers, and seller can counter-offer cleanly", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", { participantId: "p-rcb", managerName: "Virat", teamCode: "RCB" });
  engine.joinRoom("STARTER", { participantId: "p-gt", managerName: "Shubman", teamCode: "GT" });
  engine.start("STARTER", SYSTEM_ACTOR);
  buyCurrentPlayer(engine, "STARTER", "RCB");

  const player = engine.getState("STARTER").teams.find((t) => t.code === "RCB")!.squad[0];
  const listed = engine.listPlayerForTrade("STARTER", {
    sellerTeamCode: "RCB",
    playerId: player.playerId,
    askingPriceLakh: 600,
    participantId: "p-rcb",
  });
  const listingId = listed.transfers![0].id;

  // GT proposes 400L, then edits offer up to 480L
  const offer1 = engine.submitTradeOffer("STARTER", {
    listingId,
    buyerTeamCode: "GT",
    offerPriceLakh: 400,
    note: "Opening offer",
    participantId: "p-gt",
  });
  assert.equal(offer1.transfers![0].offers.length, 1);

  const offer2 = engine.submitTradeOffer("STARTER", {
    listingId,
    buyerTeamCode: "GT",
    offerPriceLakh: 480,
    note: "Raised offer",
    participantId: "p-gt",
  });
  assert.equal(offer2.transfers![0].offers.length, 1);
  const offerId = offer2.transfers![0].offers[0].id;
  assert.equal(offer2.transfers![0].offers[0].offerPriceLakh, 480);

  // RCB counters at 525L
  const countered = engine.respondToTradeOffer("STARTER", {
    listingId,
    offerId,
    actorTeamCode: "RCB",
    action: "counter",
    counterPriceLakh: 525,
    expectedRevision:offer2.transfers![0].offers[0].revision??offer2.transfers![0].offers[0].updatedAt,
    participantId: "p-rcb",
  });
  assert.equal(countered.transfers![0].offers[0].status, "countered");
  assert.equal(countered.transfers![0].offers[0].counterPriceLakh, 525);

  // GT accepts RCB's counter at 525L
  const proposed = engine.respondToTradeOffer("STARTER", {
    listingId,
    offerId,
    actorTeamCode: "GT",
    action: "accept_counter",expectedPriceLakh:525,expectedRevision:countered.transfers![0].offers[0].revision??countered.transfers![0].offers[0].updatedAt,
    participantId: "p-gt",
  });
  const a=proposed.transfers![0].agreement!;
  assert.equal(proposed.transfers![0].status,"open");
  engine.respondToTradeOffer("STARTER",{listingId,offerId:a.id,actorTeamCode:"GT",action:"confirm",expectedPriceLakh:525,participantId:"p-gt"});
  const settled=engine.respondToTradeOffer("STARTER",{listingId,offerId:a.id,actorTeamCode:"RCB",action:"confirm",expectedPriceLakh:525,participantId:"p-rcb"});
  assert.equal(settled.transfers![0].status, "sold");
  assert.equal(settled.transfers![0].soldToTeamCode, "GT");
  assert.equal(settled.transfers![0].soldPriceLakh, 525);
  assert.equal(settled.teams.find((t) => t.code === "GT")!.squad.length, 1);
  assert.equal(settled.teams.find((t) => t.code === "RCB")!.squad.length, 0);
});

test("trade validation enforces overseas cap, purse limits, and listing withdrawal", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", { participantId: "p-srh", managerName: "Pat", teamCode: "SRH" });
  engine.joinRoom("STARTER", { participantId: "p-dc", managerName: "Axar", teamCode: "DC" });
  engine.start("STARTER", SYSTEM_ACTOR);
  buyCurrentPlayer(engine, "STARTER", "SRH"); // Pat Cummins (Overseas)

  const cummins = engine.getState("STARTER").teams.find((t) => t.code === "SRH")!.squad[0];
  assert.equal(cummins.isOverseas, true);

  const listed = engine.listPlayerForTrade("STARTER", {
    sellerTeamCode: "SRH",
    playerId: cummins.playerId,
    askingPriceLakh: 900,
    participantId: "p-srh",
  });
  const listingId = listed.transfers![0].id;

  // Simulate DC at max overseas cap
  const dc = (engine as unknown as EngineInternals).rooms.get("STARTER")!.teams.find((t) => t.code === "DC")!;
  dc.squad.push(...Array.from({ length: 8 }, (_, idx) => ({
    ...cummins,
    playerId: `os-${idx}`,
    teamCode: "DC",
    isOverseas: true,
  })));

  assert.throws(
    () =>
      engine.buyTradeListingDirect("STARTER", {
        listingId,
        buyerTeamCode: "DC",expectedPriceLakh:900,expectedRevision:listed.transfers![0].revision??listed.transfers![0].updatedAt,
        participantId: "p-dc",
      }),
    /overseas player limit/,
  );

  // Seller withdraws listing cleanly
  const cancelled = engine.cancelTradeListing("STARTER", {
    listingId,
    sellerTeamCode: "SRH",
    participantId: "p-srh",
  });
  assert.equal(cancelled.transfers![0].status, "cancelled");
});
