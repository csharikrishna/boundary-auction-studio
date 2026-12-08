"use client";
import { useState } from "react";
import { Check, Edit3, Gavel, Handshake, X } from "lucide-react";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import { api } from "../../../lib/api";
import { parseCroreInputToLakh } from "../../../lib/squadUtils";
import { formatMoney, getTeamMeta } from "../../../lib/teams";
import type { TransferListing } from "../../../lib/types";
import { TradeReviewDialog } from "./TradeReviewDialog";
import { PlayerAvatar } from "../PlayerAvatar";
import { TeamLogo } from "../TeamLogo";
import { useTradeContext } from "./useTradeContext";
export function CashListingCard({ctrl,listing}:{ctrl:AuctionRoomController;listing:TransferListing}){
const {room,normalizedRoomId,participantId,myTeam,busy,emitWsOrRest,showToast,teamLookup}=ctrl;
const {isTradeWindow,liveReservation,availablePurse,myOverseas}=useTradeContext(ctrl);
  const [editAskById, setEditAskById] = useState<Record<string, string>>({});
  const [offerCroreById, setOfferCroreById] = useState<Record<string, string>>({});
  const [offerNoteById, setOfferNoteById] = useState<Record<string, string>>({});
  const [counterCroreById, setCounterCroreById] = useState<Record<string, string>>({});
  const [askRevision,setAskRevision]=useState<string|null>(null);
  const [offerRevision,setOfferRevision]=useState<{listing:string;offer?:string}|null>(null);
  const [confirmModal, setConfirmModal] = useState<{ listingId: string; agreementId: string; priceLakh: number } | null>(null);


if(!room)return null;
  const getBuyBlockReason = (listing: TransferListing): string => {
    if (!isTradeWindow) return "Auction finished";
    if (!myTeam) return "Claim a team first";
    if (myTeam.code === listing.sellerTeamCode) return "Your listing";
    if (myTeam.squad.length + (liveReservation ? 1 : 0) >= myTeam.maxSquadSize) return "Squad full";
    if (listing.isOverseas && myOverseas >= myTeam.maxOverseasPlayers) return "OS cap reached";
    if (availablePurse < listing.askingPriceLakh) return `Only ${formatMoney(availablePurse)} available after live bids`;
    return "";
  };

            const sellerTeam = teamLookup.get(listing.sellerTeamCode);
            const sellerMeta = getTeamMeta(listing.sellerTeamCode, sellerTeam);
            const isSeller = Boolean(myTeam && myTeam.code === listing.sellerTeamCode);
            const myOffer = myTeam
              ? listing.offers.find(
                  (o) => o.buyerTeamCode === myTeam.code && (o.status === "pending" || o.status === "countered"),
                )
              : undefined;
            const activeOffers = listing.offers.filter((o) => o.status === "pending" || o.status === "countered");
            const editAskVal = editAskById[listing.id] ?? (listing.askingPriceLakh / 100).toFixed(2);
            const offerInputVal =
              offerCroreById[listing.id] ??
              ((myOffer?.offerPriceLakh ?? Math.max(20, Math.round((listing.askingPriceLakh * 0.9) / 5) * 5)) / 100).toFixed(2);
            const buyBlock = getBuyBlockReason(listing);
            const askStale=askRevision!==null&&askRevision!==(listing.revision??listing.updatedAt);
            const offerStale=offerRevision!==null&&(offerRevision.listing!==(listing.revision??listing.updatedAt)||offerRevision.offer!==(myOffer?.revision??myOffer?.updatedAt));

            return (<>
              <article key={listing.id} className="arena-card trade-listing-card">
                <div className="trade-listing-top">
                  <div className="trade-player-head">
                    <PlayerAvatar playerName={listing.playerName} imageUrl={listing.primaryImage?.url} className="trade-player-avatar" />
                    <div className="trade-player-copy">
                      <div className="trade-badges-row">
                        <span className="role-pill">{listing.role}</span>
                        {listing.isOverseas && <span className="os-pill">OVERSEAS</span>}
                        <span className="country-pill">{listing.country}</span>
                      </div>
                      <strong>{listing.playerName}</strong>
                      <small>{listing.specialization || listing.role}</small>
                    </div>
                  </div>

                  <div className="trade-price-box">
                    <small>ASKING PRICE</small>
                    <strong>{formatMoney(listing.askingPriceLakh)}</strong>
                    <span>Auction price: {listing.auctionPriceLakh===undefined?"Not recorded":formatMoney(listing.auctionPriceLakh)}</span>
                    {listing.auctionPriceLakh === undefined || listing.originalPriceLakh !== listing.auctionPriceLakh && (
                      <span>Seller acquisition: {formatMoney(listing.originalPriceLakh)}</span>
                    )}
                  </div>
                </div>

                <div className="trade-seller-strip">
                  <div className="trade-seller-id">
                    <TeamLogo code={listing.sellerTeamCode} team={sellerTeam} size="xs" rounded="circle" />
                    <span>
                      Listed by <b>{sellerMeta.shortName}</b>
                      {listing.sellerOwnerName ? ` (${listing.sellerOwnerName})` : ""}
                    </span>
                  </div>
                  <span className={`trade-neg-tag ${listing.allowNegotiation ? "open" : "fixed"}`}>
                    {listing.allowNegotiation ? "Negotiable" : "Fixed Price"}
                  </span>
                </div>

                {listing.note && <p className="trade-listing-note">“{listing.note}”</p>}

                {listing.agreement && (() => {
                  const a=listing.agreement, buyer=teamLookup.get(a.buyerTeamCode), seller=teamLookup.get(listing.sellerTeamCode);
                  const mine=myTeam?.code===a.buyerTeamCode||myTeam?.code===listing.sellerTeamCode;
                  const confirmed=isSeller?a.sellerConfirmed:a.buyerConfirmed;
                  const buyerPurse=buyer?.purseLakh??0,sellerPurse=seller?.purseLakh??0;
                  const reserved=room.status==="active"&&room.currentAuction?.status==="active"&&room.currentAuction.highestTeamCode===a.buyerTeamCode?room.currentAuction.currentBidLakh:0;
                  const invoke=(action:"confirm"|"cancel_agreement")=>{
                    if(!myTeam||!mine)return;
                    if(action==="confirm"){
                      setConfirmModal({listingId:listing.id,agreementId:a.id,priceLakh:a.priceLakh});
                      return;
                    }
                    const payload={actorTeamCode:myTeam.code,action,expectedPriceLakh:a.priceLakh,expectedRevision:a.id,participantId};
                    void emitWsOrRest("trade:respond",{roomId:normalizedRoomId,listingId:listing.id,offerId:a.id,...payload},()=>api.respondTradeOffer(normalizedRoomId,listing.id,a.id,payload));
                  };
                  return <section className="trade-agreement" aria-label="Final trade agreement">
                    <div className="trade-agreement-title"><span>AWAITING BOTH CONFIRMATIONS</span><strong>{formatMoney(a.priceLakh)}</strong></div>
                    <div className="trade-agreement-grid">
                      <div><small>Seller · {listing.sellerTeamCode}{seller?.ownerName?` (${seller.ownerName})`:""}</small><strong>{formatMoney(sellerPurse)} → {formatMoney(sellerPurse+a.priceLakh)}</strong><span>{a.sellerConfirmed?"Confirmed":"Awaiting confirmation"}</span></div>
                      <div><small>Buyer · {a.buyerTeamCode}{buyer?.ownerName?` (${buyer.ownerName})`:""}</small><strong>{formatMoney(buyerPurse)} → {formatMoney(buyerPurse-a.priceLakh)}</strong><span>{a.buyerConfirmed?"Confirmed":"Awaiting confirmation"}</span></div>
                    </div>
                    <p>Locked final price. Buyer available purse after trade and reserved live bid: {formatMoney(buyerPurse-a.priceLakh-reserved)}. Eligibility is rechecked at settlement.</p>
                    {mine&&isTradeWindow&&<div className="trade-agreement-actions"><button type="button" className="primary-cta" disabled={busy||confirmed||buyerPurse-reserved<a.priceLakh} onClick={()=>invoke("confirm")}>{confirmed?"Your confirmation recorded":`Confirm final trade · ${formatMoney(a.priceLakh)}`}</button><button type="button" className="secondary-button" disabled={busy} onClick={()=>invoke("cancel_agreement")}>Cancel agreement</button></div>}
                  </section>;
                })()}
                {isSeller && isTradeWindow && !listing.agreement && (
                  <div className="trade-seller-controls">
                    <div className="trade-inline-edit">
                      <label htmlFor={`edit-ask-${listing.id}`}>Edit Open Price (₹ Cr)</label>
                      {askStale&&<button type="button" className="secondary-button" onClick={()=>{setAskRevision(null);setEditAskById({});}}>Price changed · reload draft</button>}
                      <input
                        id={`edit-ask-${listing.id}`}
                        type="number"
                        step="0.01"
                        min="0.20"
                        max="500"
                        value={editAskVal}
                        onChange={(e) => {setAskRevision(listing.revision??listing.updatedAt);setEditAskById((prev) => ({ ...prev, [listing.id]: e.target.value }));}}
                      />
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busy||askStale}
                        onClick={async () => {
                          const nextLakh = parseCroreInputToLakh(editAskVal);
                          if (!nextLakh) return showToast("Enter a valid price in ₹ Cr (0.20–500.00).");
                          if(await emitWsOrRest(
                            "trade:update_price",
                            {
                              roomId: normalizedRoomId,
                              listingId: listing.id,
                              sellerTeamCode: myTeam!.code,
                              askingPriceLakh: nextLakh,expectedRevision:askRevision??listing.revision??listing.updatedAt,
                              participantId,
                            },
                            () =>
                              api.updateTradePrice(normalizedRoomId, listing.id, {
                                sellerTeamCode: myTeam!.code,
                                askingPriceLakh: nextLakh,expectedRevision:askRevision??listing.revision??listing.updatedAt,
                                participantId,
                              }),
                          )){setAskRevision(null);setEditAskById({});}
                        }}
                      >
                        <Edit3 size={13} /> Save Price
                      </button>
                      <button
                        type="button"
                        className="host-btn danger"
                        disabled={busy}
                        onClick={() =>
                          void emitWsOrRest(
                            "trade:cancel",
                            { roomId: normalizedRoomId, listingId: listing.id, sellerTeamCode: myTeam!.code, expectedRevision:listing.revision??listing.updatedAt, participantId },
                            () => api.cancelTradeListing(normalizedRoomId, listing.id, { sellerTeamCode: myTeam!.code, expectedRevision:listing.revision??listing.updatedAt, participantId }),
                          )
                        }
                      >
                        <X size={13} /> Withdraw
                      </button>
                    </div>

                    <div className="trade-offers-list">
                      <div className="trade-offers-title">Incoming Offers ({activeOffers.length})</div>
                      {activeOffers.length === 0 ? (
                        <small className="trade-muted-hint">Awaiting offers or a fixed-price request…</small>
                      ) : (
                        activeOffers.map((offer) => {
                          const buyerTeam = teamLookup.get(offer.buyerTeamCode);
                          const counterVal =
                            counterCroreById[offer.id] ?? ((listing.askingPriceLakh + offer.offerPriceLakh) / 200).toFixed(2);
                          return (
                            <div key={offer.id} className="trade-offer-row">
                              <div className="trade-offer-info">
                                <TeamLogo code={offer.buyerTeamCode} team={buyerTeam} size="xs" rounded="circle" />
                                <div>
                                  <strong>
                                    {offer.buyerTeamCode}{buyerTeam?.ownerName?` (${buyerTeam.ownerName})`:""} offers {formatMoney(offer.offerPriceLakh)}
                                  </strong>
                                  <small>
                                    {offer.status === "countered" && offer.counterPriceLakh
                                      ? `You countered at ${formatMoney(offer.counterPriceLakh)}`
                                      : offer.note || "Pending response"}
                                  </small>
                                </div>
                              </div>

                              <div className="trade-offer-actions">
                                {offer.status === "pending" && (
                                  <button
                                    type="button"
                                    className="primary-cta trade-mini-cta"
                                    disabled={busy}
                                    onClick={() =>
                                      void emitWsOrRest(
                                        "trade:respond",
                                        {
                                          roomId: normalizedRoomId,
                                          listingId: listing.id,
                                          offerId: offer.id,
                                          actorTeamCode: myTeam!.code,
                                          action: "accept",expectedPriceLakh:offer.offerPriceLakh,expectedRevision:offer.revision??offer.updatedAt,
                                          participantId,
                                        },
                                        () =>
                                          api.respondTradeOffer(normalizedRoomId, listing.id, offer.id, {
                                            actorTeamCode: myTeam!.code,
                                            action: "accept",expectedPriceLakh:offer.offerPriceLakh,expectedRevision:offer.revision??offer.updatedAt,
                                            participantId,
                                          }),
                                      )
                                    }
                                  >
                                    <Check size={12} /> Review offer · {formatMoney(offer.offerPriceLakh)}
                                  </button>
                                )}

                                <div className="trade-counter-inline">
                                  <input
                                    type="number"
                                    step="0.05"
                                    min="0.20"
                                    max="500"
                                    aria-label={`Counter offer for ${offer.buyerTeamCode}`}
                                    value={counterVal}
                                    onChange={(e) => setCounterCroreById((prev) => ({ ...prev, [offer.id]: e.target.value }))}
                                  />
                                  <button
                                    type="button"
                                    className="secondary-button"
                                    disabled={busy}
                                    onClick={() => {
                                      const cLakh = parseCroreInputToLakh(counterVal);
                                      if (!cLakh) return showToast("Enter a valid counter price.");
                                      void emitWsOrRest(
                                        "trade:respond",
                                        {
                                          roomId: normalizedRoomId,
                                          listingId: listing.id,
                                          offerId: offer.id,
                                          actorTeamCode: myTeam!.code,
                                          action: "counter",expectedRevision:offer.revision??offer.updatedAt,
                                          counterPriceLakh: cLakh,
                                          participantId,
                                        },
                                        () =>
                                          api.respondTradeOffer(normalizedRoomId, listing.id, offer.id, {
                                            actorTeamCode: myTeam!.code,
                                            action: "counter",expectedRevision:offer.revision??offer.updatedAt,
                                            counterPriceLakh: cLakh,
                                            participantId,
                                          }),
                                      );
                                    }}
                                  >
                                    Counter
                                  </button>
                                </div>

                                <button
                                  type="button"
                                  className="host-btn danger"
                                  disabled={busy}
                                  onClick={() =>
                                    void emitWsOrRest(
                                      "trade:respond",
                                      {
                                        roomId: normalizedRoomId,
                                        listingId: listing.id,
                                        offerId: offer.id,
                                        actorTeamCode: myTeam!.code,
                                        action: "reject",expectedRevision:offer.revision??offer.updatedAt,
                                        participantId,
                                      },
                                      () =>
                                        api.respondTradeOffer(normalizedRoomId, listing.id, offer.id, {
                                          actorTeamCode: myTeam!.code,
                                          action: "reject",expectedRevision:offer.revision??offer.updatedAt,
                                          participantId,
                                        }),
                                    )
                                  }
                                >
                                  Reject
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                {!isSeller && myTeam && !listing.agreement && (
                  <div className="trade-buyer-controls">
                    <div className="trade-buy-row">
                      <button
                        type="button"
                        className="primary-cta"
                        disabled={Boolean(buyBlock) || busy}
                        onClick={() =>
                          void emitWsOrRest(
                            "trade:buy",
                            {
                              roomId: normalizedRoomId,
                              listingId: listing.id,
                              buyerTeamCode: myTeam.code,expectedPriceLakh:listing.askingPriceLakh,expectedRevision:listing.revision??listing.updatedAt,
                              participantId,
                            },
                            () =>
                              api.buyTradeListing(normalizedRoomId, listing.id, {
                                buyerTeamCode: myTeam.code,expectedPriceLakh:listing.askingPriceLakh,expectedRevision:listing.revision??listing.updatedAt,
                                participantId,
                              }),
                          )
                        }
                      >
                        <Gavel size={14} />
                        {buyBlock ? buyBlock : `Review fixed-price trade · ${formatMoney(listing.askingPriceLakh)}`}
                      </button>
                      <small className="trade-step-hint">Both managers must confirm before player moves.</small>
                    </div>

                    {myOffer?.status === "countered" && myOffer.counterPriceLakh && (
                      <div className="trade-counter-banner">
                        <div>
                          <strong>
                            {listing.sellerTeamCode} countered your offer at {formatMoney(myOffer.counterPriceLakh)}!
                          </strong>
                          <small>Review the counter-price. Both managers must confirm before settlement.</small>
                        </div>
                        <button
                          type="button"
                          className="primary-cta trade-mini-cta"
                          disabled={busy || !isTradeWindow || availablePurse < myOffer.counterPriceLakh}
                          onClick={() =>
                            void emitWsOrRest(
                              "trade:respond",
                              {
                                roomId: normalizedRoomId,
                                listingId: listing.id,
                                offerId: myOffer.id,
                                actorTeamCode: myTeam.code,
                                action: "accept_counter",expectedPriceLakh:myOffer.counterPriceLakh!,expectedRevision:myOffer.revision??myOffer.updatedAt,
                                participantId,
                              },
                              () =>
                                api.respondTradeOffer(normalizedRoomId, listing.id, myOffer.id, {
                                  actorTeamCode: myTeam.code,
                                  action: "accept_counter",expectedPriceLakh:myOffer.counterPriceLakh!,expectedRevision:myOffer.revision??myOffer.updatedAt,
                                  participantId,
                                }),
                            )
                          }
                        >
                          <Handshake size={13} /> Review counter · {formatMoney(myOffer.counterPriceLakh)}
                        </button>
                      </div>
                    )}

                    {listing.allowNegotiation && isTradeWindow && (
                      <div className="trade-negotiate-box">
                        <span className="trade-negotiate-label">OR MAKE AN OFFER (₹ CR)</span>
                        {offerStale&&<button type="button" className="secondary-button" onClick={()=>{setOfferRevision(null);setOfferCroreById({});}}>Offer changed · reload draft</button>}
                        <div className="trade-negotiate-row">
                        <input
                          type="number"
                          step="0.05"
                          min="0.20"
                          max="500"
                          aria-label={`Propose negotiated price in Cr for ${listing.playerName}`}
                          value={offerInputVal}
                          onChange={(e) => {setOfferRevision({listing:listing.revision??listing.updatedAt,offer:myOffer?.revision??myOffer?.updatedAt});setOfferCroreById((prev) => ({ ...prev, [listing.id]: e.target.value }));}}
                        />
                        <input
                          type="text"
                          maxLength={80}
                          placeholder="Note (optional)"
                          value={offerNoteById[listing.id] || ""}
                          onChange={(e) => setOfferNoteById((prev) => ({ ...prev, [listing.id]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busy||offerStale}
                          onClick={async () => {
                            const oLakh = parseCroreInputToLakh(offerInputVal);
                            if (!oLakh) return showToast("Enter a valid offer price in ₹ Cr.");
                            if(await emitWsOrRest(
                              "trade:offer",
                              {
                                roomId: normalizedRoomId,
                                listingId: listing.id,
                                buyerTeamCode: myTeam.code,
                                offerPriceLakh: oLakh,expectedRevision:offerRevision?.listing??listing.revision??listing.updatedAt,expectedOfferRevision:offerRevision?offerRevision.offer:myOffer?.revision??myOffer?.updatedAt,
                                note: offerNoteById[listing.id]?.trim() || undefined,
                                participantId,
                              },
                              () =>
                                api.submitTradeOffer(normalizedRoomId, listing.id, {
                                  buyerTeamCode: myTeam.code,
                                  offerPriceLakh: oLakh,expectedRevision:offerRevision?.listing??listing.revision??listing.updatedAt,expectedOfferRevision:offerRevision?offerRevision.offer:myOffer?.revision??myOffer?.updatedAt,
                                  note: offerNoteById[listing.id]?.trim() || undefined,
                                  participantId,
                                }),
                            )){setOfferRevision(null);setOfferCroreById({});setOfferNoteById({});}
                          }}
                        >
                          {myOffer ? "Update Offer" : "Send Offer"}
                        </button>
                        {myOffer && (
                          <button
                            type="button"
                            className="host-btn danger"
                            disabled={busy}
                            onClick={() =>
                              void emitWsOrRest(
                                "trade:respond",
                                {
                                  roomId: normalizedRoomId,
                                  listingId: listing.id,
                                  offerId: myOffer.id,
                                  actorTeamCode: myTeam.code,
                                  action: "withdraw",expectedRevision:myOffer.revision??myOffer.updatedAt,
                                  participantId,
                                },
                                () =>
                                  api.respondTradeOffer(normalizedRoomId, listing.id, myOffer.id, {
                                    actorTeamCode: myTeam.code,
                                    action: "withdraw",expectedRevision:myOffer.revision??myOffer.updatedAt,
                                    participantId,
                                  }),
                              )
                            }
                          >
                            Cancel Offer
                          </button>
                        )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
                    {confirmModal && (() => {
        const selected = listing.id === confirmModal.listingId && listing.agreement?.id === confirmModal.agreementId ? listing : null;
        const a = selected?.agreement;
        if (!selected || !a || !myTeam || a.priceLakh!==confirmModal.priceLakh) return <TradeReviewDialog titleId="stale-trade" busy={busy} onClose={()=>setConfirmModal(null)}><h3 id="stale-trade">Agreement changed</h3><p>Close and review the latest terms before confirming.</p><button className="secondary-button" onClick={()=>setConfirmModal(null)}>Close</button></TradeReviewDialog>;
        const seller = teamLookup.get(listing.sellerTeamCode);
        const buyer = teamLookup.get(a.buyerTeamCode);
        const buyerPurse = buyer?.purseLakh ?? 0;
        const sellerPurse = seller?.purseLakh ?? 0;
        const reserved = room.status==="active" && room.currentAuction?.status === "active" && room.currentAuction.highestTeamCode === a.buyerTeamCode ? room.currentAuction.currentBidLakh : 0;
        const buyerLot=room.status==="active"&&room.currentAuction?.status==="active"&&room.currentAuction.highestTeamCode===a.buyerTeamCode?room.currentAuction:null;
        const blocked=!buyer||!seller||!isTradeWindow||!seller.squad.some(p=>p.playerId===listing.playerId)||buyerPurse-reserved<a.priceLakh||buyer.squad.length+Number(!!buyerLot)>=buyer.maxSquadSize||listing.isOverseas&&buyer.squad.filter(p=>p.isOverseas).length+Number(!!buyerLot?.player.isOverseas)>=buyer.maxOverseasPlayers;
        const submitConfirm = async () => {
          const payload = { actorTeamCode: myTeam.code, action: "confirm" as const, expectedPriceLakh: a.priceLakh, expectedRevision:a.id, participantId };
          if(busy||blocked)return;
          if(await emitWsOrRest("trade:respond", { roomId: normalizedRoomId, listingId: listing.id, offerId: a.id, ...payload }, () => api.respondTradeOffer(normalizedRoomId, listing.id, a.id, payload)))setConfirmModal(null);
        };
        return (
          <TradeReviewDialog titleId="trade-confirm-title" busy={busy} onClose={()=>setConfirmModal(null)}>
              <div className="trade-agreement-title">
                <span id="trade-confirm-title">CONFIRM FINAL TRADE AGREEMENT</span>
                <strong>{formatMoney(a.priceLakh)}</strong>
              </div>
              <p style={{ marginTop: 8 }}>
                <strong>{listing.playerName}</strong> · {listing.role}{listing.isOverseas ? " · OVERSEAS" : ""}
              </p>
              <div className="trade-agreement-grid" style={{ marginTop: 10 }}>
                <div>
                  <small>Seller · {listing.sellerTeamCode}{seller?.ownerName ? ` (${seller.ownerName})` : ""}</small>
                  <strong>{formatMoney(sellerPurse)} → {formatMoney(sellerPurse + a.priceLakh)}</strong>
                  <span>{a.sellerConfirmed ? "Confirmed" : myTeam.code === listing.sellerTeamCode ? "Confirming now" : "Awaiting confirmation"}</span>
                </div>
                <div>
                  <small>Buyer · {a.buyerTeamCode}{buyer?.ownerName ? ` (${buyer.ownerName})` : ""}</small>
                  <strong>{formatMoney(buyerPurse)} → {formatMoney(buyerPurse - a.priceLakh)}</strong>
                  <span>{a.buyerConfirmed ? "Confirmed" : myTeam.code === a.buyerTeamCode ? "Confirming now" : "Awaiting confirmation"}</span>
                </div>
              </div>
              <p style={{ marginTop: 10, fontSize: "0.85rem" }}>
                Original auction: {listing.auctionPriceLakh === undefined ? "Not verified" : formatMoney(listing.auctionPriceLakh)} · Final agreed: {formatMoney(a.priceLakh)} · Buyer available after trade &amp; live bid: {formatMoney(buyerPurse - a.priceLakh - reserved)}.
              </p>
              {blocked&&<p role="alert">Trade cannot settle right now. Check player ownership, available purse and squad or overseas capacity.</p>}
              <div className="trade-agreement-actions" style={{ marginTop: 14 }}>
                <button type="button" className="primary-cta" disabled={busy || blocked} onClick={submitConfirm}>
                  <Check size={14} /> Confirm Final Trade ({formatMoney(a.priceLakh)})
                </button>
                <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirmModal(null)}>
                  Cancel
                </button>
              </div>
          </TradeReviewDialog>
        );
      })()}

            </>);

}
