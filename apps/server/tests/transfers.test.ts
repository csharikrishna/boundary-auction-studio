import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { projectArchive } from "../src/exports/projection.js";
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
    askingPriceLakh: 375,expectedRevision:listing.revision??listing.updatedAt,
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
  assert.throws(()=>engine.respondToTradeOffer("STARTER",{listingId:listing.id,offerId:agreement.id,actorTeamCode:"MI",participantId:"p-mi",action:"confirm",expectedRevision:agreement.id,expectedPriceLakh:200}),/Agreement changed/);
  assert.equal(pending.teams.find(t=>t.code==="MI")!.squad.length,0);
  const confirm=(code:string,pid:string)=>engine.respondToTradeOffer("STARTER",{listingId:listing.id,offerId:agreement.id,actorTeamCode:code,participantId:pid,action:"confirm",expectedRevision:agreement.id,expectedPriceLakh:375});
  assert.equal(confirm("MI","p-mi").transfers![0].status,"open");
  assert.equal(confirm("MI","p-mi").transfers![0].status,"open");
  const soldState=confirm("CSK","p-csk");
  assert.deepEqual(confirm("CSK","p-csk").teams,soldState.teams);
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
    offerPriceLakh: 400,expectedRevision:listed.transfers![0].revision??listed.transfers![0].updatedAt,
    note: "Opening offer",
    participantId: "p-gt",
  });
  assert.equal(offer1.transfers![0].offers.length, 1);

  const offer2 = engine.submitTradeOffer("STARTER", {
    listingId,
    buyerTeamCode: "GT",
    offerPriceLakh: 480,expectedRevision:offer1.transfers![0].revision??offer1.transfers![0].updatedAt,expectedOfferRevision:offer1.transfers![0].offers[0].revision??offer1.transfers![0].offers[0].updatedAt,
    note: "Raised offer",
    participantId: "p-gt",
  });
  assert.equal(offer2.transfers![0].offers.length, 1);
  assert.throws(()=>engine.submitTradeOffer("STARTER",{listingId,buyerTeamCode:"GT",offerPriceLakh:490,expectedRevision:listed.transfers![0].revision??listed.transfers![0].updatedAt,expectedOfferRevision:offer1.transfers![0].offers[0].revision??offer1.transfers![0].offers[0].updatedAt,participantId:"p-gt"}),/changed/);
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
  engine.respondToTradeOffer("STARTER",{listingId,offerId:a.id,actorTeamCode:"GT",action:"confirm",expectedRevision:a.id,expectedPriceLakh:525,participantId:"p-gt"});
  const settled=engine.respondToTradeOffer("STARTER",{listingId,offerId:a.id,actorTeamCode:"RCB",action:"confirm",expectedRevision:a.id,expectedPriceLakh:525,participantId:"p-rcb"});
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
    sellerTeamCode: "SRH",expectedRevision:listed.transfers![0].revision??listed.transfers![0].updatedAt,
    participantId: "p-srh",
  });
  assert.equal(cancelled.transfers![0].status, "cancelled");
});

test("direct player swap supports 1-for-1 and cash add-ons with full atomic invariants", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", { participantId: "p-rcb", managerName: "Virat", teamCode: "RCB" });
  engine.joinRoom("STARTER", { participantId: "p-mi", managerName: "Rohit", teamCode: "MI" });
  engine.start("STARTER", SYSTEM_ACTOR);

  buyCurrentPlayer(engine, "STARTER", "RCB"); // Lot 1
  engine.next("STARTER", SYSTEM_ACTOR);
  buyCurrentPlayer(engine, "STARTER", "MI"); // Lot 2

  const initial = engine.getState("STARTER");
  const rcbBefore = initial.teams.find((t) => t.code === "RCB")!;
  const miBefore = initial.teams.find((t) => t.code === "MI")!;
  const rcbPlayer = rcbBefore.squad[0];
  const miPlayer = miBefore.squad[0];

  // Set Playing XI with swapped player to confirm cleanup on swap
  engine.setPlayingXI("STARTER", "RCB", [rcbPlayer.playerId], "p-rcb");

  // 1-for-1 straight swap
  const proposed = engine.proposeSwap("STARTER", {
    fromTeamCode: "RCB",
    fromPlayerId: rcbPlayer.playerId,
    toTeamCode: "MI",
    toPlayerId: miPlayer.playerId,
    cashDeltaLakh: 0,
    reviewedTerms:true,
    note: "Straight swap",
    participantId: "p-rcb",
  });
  const swap = proposed.swaps![0];
  assert.equal(swap.status, "pending");
  assert.equal(swap.fromSeat, "");
  assert.equal(swap.toSeat, "");

  // Stale revision rejected
  assert.throws(
    () =>
      engine.respondToSwap("STARTER", {
        swapId: swap.id,
        actorTeamCode: "MI",
        action: "accept",
        expectedRevision: "stale-rev",
        participantId: "p-mi",
      }),
    /Swap proposal changed/,
  );

  assert.throws(()=>engine.respondToSwap("STARTER",{swapId:swap.id,actorTeamCode:"MI",action:"invalid" as "accept",expectedRevision:swap.revision,participantId:"p-mi"}),/Invalid swap action/);
  assert.throws(()=>engine.respondToSwap("STARTER",{swapId:swap.id,actorTeamCode:"MI",action:"accept",participantId:"p-mi"}),/Swap proposal changed/);
  // Accept straight swap
  const accepted = engine.respondToSwap("STARTER", {
    swapId: swap.id,
    actorTeamCode: "MI",
    action: "accept",
    expectedRevision: swap.revision,
    participantId: "p-mi",
  });
  assert.equal(accepted.swaps![0].status, "accepted");
  const rcbMid = accepted.teams.find((t) => t.code === "RCB")!;
  const miMid = accepted.teams.find((t) => t.code === "MI")!;
  assert.equal(rcbMid.squad[0].playerId, miPlayer.playerId);
  assert.equal(miMid.squad[0].playerId, rcbPlayer.playerId);
  assert.equal(rcbMid.purseLakh, rcbBefore.purseLakh);
  assert.equal(miMid.purseLakh, miBefore.purseLakh);
  assert.deepEqual(rcbMid.playingXI, []);

  // Reverse swap with +2.50 Cr (250 L) cash add-on from MI -> RCB
  const cashProposed = engine.proposeSwap("STARTER", {
    fromTeamCode: "MI",
    fromPlayerId: rcbPlayer.playerId,
    toTeamCode: "RCB",
    toPlayerId: miPlayer.playerId,
    cashDeltaLakh: 250,
    reviewedTerms:true,
    participantId: "p-mi",
  });
  const cashSwap = cashProposed.swaps![0];
  const cashAccepted = engine.respondToSwap("STARTER", {
    swapId: cashSwap.id,
    actorTeamCode: "RCB",
    action: "accept",
    expectedRevision: cashSwap.revision,
    participantId: "p-rcb",
  });
  const rcbFinal = cashAccepted.teams.find((t) => t.code === "RCB")!;
  const miFinal = cashAccepted.teams.find((t) => t.code === "MI")!;
  assert.equal(rcbFinal.purseLakh, rcbMid.purseLakh + 250);
  assert.equal(miFinal.purseLakh, miMid.purseLakh - 250);
  assert.equal(rcbFinal.tradeNetLakh,250);
  assert.equal(miFinal.tradeNetLakh,-250);
  assert.equal(cashAccepted.teams.reduce((sum,t)=>sum+(t.tradeNetLakh??0),0),0);
  assert.equal(rcbFinal.purseLakh + rcbFinal.spentLakh, cashAccepted.settings.startingPurseLakh);
  assert.equal(miFinal.purseLakh + miFinal.spentLakh, cashAccepted.settings.startingPurseLakh);

  const ended = engine.endAuction("STARTER", SYSTEM_ACTOR);
  const archived = projectArchive(ended);
  assert.equal(archived.trades.length, 2);
  assert.equal(archived.trades[0].priceLakh, 250);
});

test("direct player swap rejects live-bid purse exhaustion and overseas cap breach", () => {
  const engine = new AuctionEngine(snapshot);
  engine.joinRoom("STARTER", { participantId: "p-srh", managerName: "Pat", teamCode: "SRH" });
  engine.joinRoom("STARTER", { participantId: "p-dc", managerName: "Axar", teamCode: "DC" });
  engine.start("STARTER", SYSTEM_ACTOR);

  buyCurrentPlayer(engine, "STARTER", "SRH"); // Lot 1 (Pat Cummins - OS)
  engine.next("STARTER", SYSTEM_ACTOR);
  buyCurrentPlayer(engine, "STARTER", "DC"); // Lot 2

  const rooms = (engine as unknown as EngineInternals).rooms;
  const room = rooms.get("STARTER")!;
  const srh = room.teams.find((t) => t.code === "SRH")!;
  const dc = room.teams.find((t) => t.code === "DC")!;
  srh.squad[0].isOverseas = true;
  dc.squad[0].isOverseas = false;

  // Fill DC overseas slots to max (8)
  dc.squad.push(
    ...Array.from({ length: 8 }, (_, idx) => ({
      ...srh.squad[0],
      playerId: `dc-os-${idx}`,
      teamCode: "DC",
      isOverseas: true,
    })),
  );

  assert.throws(
    () =>
      engine.proposeSwap("STARTER", {
        fromTeamCode: "SRH",
        fromPlayerId: srh.squad[0].playerId,
        toTeamCode: "DC",
        toPlayerId: dc.squad[0].playerId,
        participantId: "p-srh",
      }),
    /overseas limit/,
  );

  // Clear DC overseas players so only cash add-on vs live bid reservation is tested
  dc.squad = [dc.squad[0]];
  engine.next("STARTER", SYSTEM_ACTOR);
  engine.bid("STARTER", "SRH", SYSTEM_ACTOR); // SRH holds active highest bid
  const srhAvailable = srh.purseLakh - room.currentAuction!.currentBidLakh;

  assert.throws(
    () =>
      engine.proposeSwap("STARTER", {
        fromTeamCode: "SRH",
        fromPlayerId: srh.squad[0].playerId,
        toTeamCode: "DC",
        toPlayerId: dc.squad[0].playerId,
        cashDeltaLakh: srhAvailable + 100,
        participantId: "p-srh",
      }),
    /available after live bids/,
  );
});
