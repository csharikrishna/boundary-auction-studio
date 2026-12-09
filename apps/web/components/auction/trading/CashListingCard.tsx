"use client";
import { useRef, useState } from "react";
import { Check, Edit3, Gavel, Handshake, X } from "lucide-react";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import { api } from "../../../lib/api";
import { parseCroreInputToLakh } from "../../../lib/squadUtils";
import { formatMoney, getTeamMeta } from "../../../lib/teams";
import type { TransferListing } from "../../../lib/types";
import { TradeReviewDialog } from "./TradeReviewDialog";
import { PlayerAvatar } from "../PlayerAvatar";
import { TeamLogo } from "../TeamLogo";
import { listingNeedsUserAction, useTradeContext } from "./useTradeContext";

type PreSubmitAction =
  | { kind: "buy"; priceLakh: number; expectedRevision: string }
  | { kind: "offer"; priceLakh: number; note?: string; expectedRevision: string; expectedOfferRevision?: string; isUpdate: boolean }
  | { kind: "accept"; offerId: string; buyerTeamCode: string; priceLakh: number; expectedRevision: string }
  | { kind: "accept_counter"; offerId: string; priceLakh: number; expectedRevision: string };

export function CashListingCard({
  ctrl,
  listing,
  openListings = [],
}: {
  ctrl: AuctionRoomController;
  listing: TransferListing;
  openListings?: TransferListing[];
}) {
  const { room, normalizedRoomId, participantId, myTeam, busy, emitWsOrRest, showToast, teamLookup } = ctrl;
  const { isTradeWindow, liveReservation, availablePurse, myOverseas, mySquadCount } = useTradeContext(ctrl, openListings);
  const [editAskById, setEditAskById] = useState<Record<string, string>>({});
  const [offerCroreById, setOfferCroreById] = useState<Record<string, string>>({});
  const [offerNoteById, setOfferNoteById] = useState<Record<string, string>>({});
  const [counterCroreById, setCounterCroreById] = useState<Record<string, string>>({});
  const [askRevision, setAskRevision] = useState<string | null>(null);
  const [offerRevision, setOfferRevision] = useState<{ listing: string; offer?: string } | null>(null);
  const [preSubmit, setPreSubmit] = useState<PreSubmitAction | null>(null);
  const [confirmModal, setConfirmModal] = useState<{ listingId: string; agreementId: string; priceLakh: number } | null>(null);
  const offerInputRef = useRef<HTMLInputElement>(null);

  if (!room) return null;

  const sellerTeam = teamLookup.get(listing.sellerTeamCode);
  const sellerMeta = getTeamMeta(listing.sellerTeamCode, sellerTeam);
  const isSeller = Boolean(myTeam && myTeam.code === listing.sellerTeamCode);
  const needsDecision = listingNeedsUserAction(listing, myTeam?.code);

  const myOffer = myTeam
    ? listing.offers.find((o) => o.buyerTeamCode === myTeam.code && (o.status === "pending" || o.status === "countered"))
    : undefined;

  const activeOffers = listing.offers
    .filter((o) => o.status === "pending" || o.status === "countered")
    .sort((a, b) => Number(a.status !== "pending") - Number(b.status !== "pending"));

  const editAskVal = editAskById[listing.id] ?? (listing.askingPriceLakh / 100).toFixed(2);
  const offerInputVal =
    offerCroreById[listing.id] ??
    ((myOffer?.offerPriceLakh ?? Math.max(20, Math.round((listing.askingPriceLakh * 0.9) / 5) * 5)) / 100).toFixed(2);
  const parsedOfferLakh = parseCroreInputToLakh(offerInputVal);

  const askStale = askRevision !== null && askRevision !== (listing.revision ?? listing.updatedAt);
  const offerStale =
    offerRevision !== null &&
    (offerRevision.listing !== (listing.revision ?? listing.updatedAt) ||
      offerRevision.offer !== (myOffer?.revision ?? myOffer?.updatedAt));

  const getBuyerEligibilityError = (priceLakh: number): string => {
    if (!isTradeWindow) return "Trade window closed";
    if (!myTeam) return "Claim a team first";
    if (myTeam.code === listing.sellerTeamCode) return "Your listing";
    if (mySquadCount >= myTeam.maxSquadSize) {
      return `Squad limit reached (${mySquadCount}/${myTeam.maxSquadSize})`;
    }
    if (listing.isOverseas && myOverseas >= myTeam.maxOverseasPlayers) {
      return `Overseas limit reached (${myOverseas}/${myTeam.maxOverseasPlayers})`;
    }
    if (availablePurse < priceLakh) {
      return `Insufficient purse (${formatMoney(availablePurse)} available${liveReservation ? " after live bid" : ""})`;
    }
    return "";
  };

  const buyBlock = getBuyerEligibilityError(listing.askingPriceLakh);
  const acceptCounterBlock =
    myOffer?.status === "countered" && myOffer.counterPriceLakh
      ? getBuyerEligibilityError(myOffer.counterPriceLakh)
      : "";
  const offerBlock = offerStale
    ? "Stale offer — reload draft"
    : !isTradeWindow
      ? "Trade window closed"
      : !parsedOfferLakh
        ? "Enter a valid price (₹0.20–500 Cr)"
        : getBuyerEligibilityError(parsedOfferLakh);

  const getTeamMetrics = (teamCode: string) => {
    const t = teamLookup.get(teamCode);
    const lot =
      room.status === "active" && room.currentAuction?.status === "active" && room.currentAuction.highestTeamCode === teamCode
        ? room.currentAuction
        : null;
    const purse = t?.purseLakh ?? 0;
    const reserved = lot?.currentBidLakh ?? 0;
    const squadCount = t?.squad.length ?? 0;
    const osCount = t?.squad.filter((p) => p.isOverseas).length ?? 0;
    return {
      team: t,
      purse,
      reserved,
      available: purse - reserved,
      squadCount,
      maxSquadSize: t?.maxSquadSize ?? 25,
      osCount,
      maxOverseas: t?.maxOverseasPlayers ?? 8,
      hasLiveLot: Boolean(lot),
      liveLotOs: Boolean(lot?.player.isOverseas),
    };
  };

  const getOtherTeamEligibilityError = (buyerCode: string, priceLakh: number): string => {
    if (!isTradeWindow) return "Trade window closed";
    const s = getTeamMetrics(listing.sellerTeamCode);
    const b = getTeamMetrics(buyerCode);
    if (!s.team || !b.team) return "Team unavailable";
    if (!s.team.squad.some((p) => p.playerId === listing.playerId)) return "Player already committed or moved";
    if (b.available < priceLakh) return `${buyerCode} has insufficient purse (${formatMoney(b.available)} available)`;
    if (b.squadCount + Number(b.hasLiveLot) >= b.maxSquadSize) return `${buyerCode} squad limit reached`;
    if (listing.isOverseas && b.osCount + Number(b.liveLotOs) >= b.maxOverseas) return `${buyerCode} overseas limit reached`;
    return "";
  };

  return (
    <>
      <article
        key={listing.id}
        className={`arena-card trade-listing-card${needsDecision ? " trade-card-needs-action" : ""}`}
      >
        <div className="trade-listing-top">
          <div className="trade-player-head">
            <PlayerAvatar playerName={listing.playerName} imageUrl={listing.primaryImage?.url} className="trade-player-avatar" />
            <div className="trade-player-copy">
              <div className="trade-badges-row">
                {needsDecision && <span className="trade-decision-pill">Needs your decision</span>}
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
            <span>Auction price: {listing.auctionPriceLakh === undefined ? "Not recorded" : formatMoney(listing.auctionPriceLakh)}</span>
            {(listing.auctionPriceLakh === undefined || listing.originalPriceLakh !== listing.auctionPriceLakh) && (
              <span>Seller paid: {formatMoney(listing.originalPriceLakh)}</span>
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

        {listing.agreement &&
          (() => {
            const a = listing.agreement;
            const buyer = teamLookup.get(a.buyerTeamCode);
            const seller = teamLookup.get(listing.sellerTeamCode);
            const mine = myTeam?.code === a.buyerTeamCode || myTeam?.code === listing.sellerTeamCode;
            const confirmed = isSeller ? a.sellerConfirmed : a.buyerConfirmed;
            const bMetrics = getTeamMetrics(a.buyerTeamCode);
            const sMetrics = getTeamMetrics(listing.sellerTeamCode);
            const confirmBlock = confirmed
              ? "Waiting for the other manager to confirm"
              : getOtherTeamEligibilityError(a.buyerTeamCode, a.priceLakh);

            const invoke = (action: "confirm" | "cancel_agreement") => {
              if (!myTeam || !mine) return;
              if (action === "confirm") {
                setConfirmModal({ listingId: listing.id, agreementId: a.id, priceLakh: a.priceLakh });
                return;
              }
              const payload = {
                actorTeamCode: myTeam.code,
                action,
                expectedPriceLakh: a.priceLakh,
                expectedRevision: a.id,
                participantId,
              };
              void emitWsOrRest(
                "trade:respond",
                { roomId: normalizedRoomId, listingId: listing.id, offerId: a.id, ...payload },
                () => api.respondTradeOffer(normalizedRoomId, listing.id, a.id, payload),
              );
            };

            return (
              <section className="trade-agreement" aria-label="Final trade agreement">
                <div className="trade-agreement-title">
                  <span>AWAITING BOTH CONFIRMATIONS</span>
                  <strong>{formatMoney(a.priceLakh)}</strong>
                </div>
                {mine && (
                  <div className="trade-plain-summary">
                    <div>
                      <small>You give</small>
                      <strong>{isSeller ? listing.playerName : formatMoney(a.priceLakh)}</strong>
                      <span>{isSeller ? `From ${listing.sellerTeamCode}` : `To ${listing.sellerTeamCode}`}</span>
                    </div>
                    <div>
                      <small>You get</small>
                      <strong>{isSeller ? formatMoney(a.priceLakh) : listing.playerName}</strong>
                      <span>{isSeller ? `From ${a.buyerTeamCode}` : `From ${listing.sellerTeamCode}`}</span>
                    </div>
                    <div>
                      <small>Extra money</small>
                      <strong>None</strong>
                      <span>Agreed cash price</span>
                    </div>
                  </div>
                )}
                <div className="trade-agreement-grid">
                  <div>
                    <small>
                      Seller · {listing.sellerTeamCode}
                      {seller?.ownerName ? ` (${seller.ownerName})` : ""}
                    </small>
                    <strong>
                      {formatMoney(sMetrics.purse)} → {formatMoney(sMetrics.purse + a.priceLakh)}
                    </strong>
                    <span>
                      Squad: {sMetrics.squadCount} → {Math.max(0, sMetrics.squadCount - 1)} · OS: {sMetrics.osCount} →{" "}
                      {Math.max(0, sMetrics.osCount - (listing.isOverseas ? 1 : 0))}
                    </span>
                    <span>{a.sellerConfirmed ? "Confirmed" : "Needs confirmation"}</span>
                  </div>
                  <div>
                    <small>
                      Buyer · {a.buyerTeamCode}
                      {buyer?.ownerName ? ` (${buyer.ownerName})` : ""}
                    </small>
                    <strong>
                      {formatMoney(bMetrics.purse)} → {formatMoney(bMetrics.purse - a.priceLakh)}
                    </strong>
                    <span>
                      Squad: {bMetrics.squadCount} → {bMetrics.squadCount + 1} / {bMetrics.maxSquadSize} · OS: {bMetrics.osCount} →{" "}
                      {bMetrics.osCount + (listing.isOverseas ? 1 : 0)} / {bMetrics.maxOverseas}
                    </span>
                    <span>{a.buyerConfirmed ? "Confirmed" : "Needs confirmation"}</span>
                  </div>
                </div>
                {mine && (
                  <div className="trade-agreement-actions">
                    <button
                      type="button"
                      className="primary-cta"
                      disabled={busy || Boolean(confirmBlock)}
                      onClick={() => invoke("confirm")}
                    >
                      {confirmed ? "Your confirmation recorded" : `Accept & confirm · ${formatMoney(a.priceLakh)}`}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy || !isTradeWindow}
                      onClick={() => invoke("cancel_agreement")}
                    >
                      Decline
                    </button>
                    {confirmBlock && (
                      <span className="trade-disabled-reason" role="status">
                        {confirmBlock}
                      </span>
                    )}
                  </div>
                )}
              </section>
            );
          })()}

        {isSeller && !listing.agreement && (
          <div className="trade-seller-controls">
            {isTradeWindow && (
              <div className="trade-inline-edit">
                <label htmlFor={`edit-ask-${listing.id}`}>Edit Price (₹ Cr)</label>
                {askStale && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      setAskRevision(null);
                      setEditAskById({});
                    }}
                  >
                    Price changed · reload draft
                  </button>
                )}
                <input
                  id={`edit-ask-${listing.id}`}
                  type="number"
                  step="0.01"
                  min="0.20"
                  max="500"
                  value={editAskVal}
                  onChange={(e) => {
                    setAskRevision(listing.revision ?? listing.updatedAt);
                    setEditAskById((prev) => ({ ...prev, [listing.id]: e.target.value }));
                  }}
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy || askStale}
                  onClick={async () => {
                    const nextLakh = parseCroreInputToLakh(editAskVal);
                    if (!nextLakh) return showToast("Enter a valid price in ₹ Cr (0.20–500.00).");
                    if (
                      await emitWsOrRest(
                        "trade:update_price",
                        {
                          roomId: normalizedRoomId,
                          listingId: listing.id,
                          sellerTeamCode: myTeam!.code,
                          askingPriceLakh: nextLakh,
                          expectedRevision: askRevision ?? listing.revision ?? listing.updatedAt,
                          participantId,
                        },
                        () =>
                          api.updateTradePrice(normalizedRoomId, listing.id, {
                            sellerTeamCode: myTeam!.code,
                            askingPriceLakh: nextLakh,
                            expectedRevision: askRevision ?? listing.revision ?? listing.updatedAt,
                            participantId,
                          }),
                      )
                    ) {
                      setAskRevision(null);
                      setEditAskById({});
                    }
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
                      {
                        roomId: normalizedRoomId,
                        listingId: listing.id,
                        sellerTeamCode: myTeam!.code,
                        expectedRevision: listing.revision ?? listing.updatedAt,
                        participantId,
                      },
                      () =>
                        api.cancelTradeListing(normalizedRoomId, listing.id, {
                          sellerTeamCode: myTeam!.code,
                          expectedRevision: listing.revision ?? listing.updatedAt,
                          participantId,
                        }),
                    )
                  }
                >
                  <X size={13} /> Withdraw
                </button>
                {askStale && (
                  <span className="trade-disabled-reason" role="status">
                    Stale listing — reload draft to save
                  </span>
                )}
              </div>
            )}

            <div className="trade-offers-list">
              <div className="trade-offers-title">Incoming Offers ({activeOffers.length})</div>
              {activeOffers.length === 0 ? (
                <small className="trade-muted-hint">Awaiting offers or a fixed-price buyer…</small>
              ) : (
                activeOffers.map((offer) => {
                  const buyerTeam = teamLookup.get(offer.buyerTeamCode);
                  const counterVal =
                    counterCroreById[offer.id] ?? ((listing.askingPriceLakh + offer.offerPriceLakh) / 200).toFixed(2);
                  const counterLakh = parseCroreInputToLakh(counterVal);
                  const acceptBlock = getOtherTeamEligibilityError(offer.buyerTeamCode, offer.offerPriceLakh);

                  return (
                    <div
                      key={offer.id}
                      className={`trade-offer-row${offer.status === "pending" ? " trade-offer-pending" : ""}`}
                    >
                      <div className="trade-offer-info">
                        <TeamLogo code={offer.buyerTeamCode} team={buyerTeam} size="xs" rounded="circle" />
                        <div>
                          <strong>
                            {offer.buyerTeamCode}
                            {buyerTeam?.ownerName ? ` (${buyerTeam.ownerName})` : ""} offers {formatMoney(offer.offerPriceLakh)}
                          </strong>
                          <small>
                            {offer.status === "countered" && offer.counterPriceLakh
                              ? `You countered at ${formatMoney(offer.counterPriceLakh)} · waiting on buyer`
                              : offer.note || "Needs your decision"}
                          </small>
                        </div>
                      </div>

                      {isTradeWindow && (
                        <div className="trade-offer-actions">
                          {offer.status === "pending" && (
                            <button
                              type="button"
                              className="primary-cta trade-mini-cta"
                              disabled={busy || Boolean(acceptBlock)}
                              onClick={() =>
                                setPreSubmit({
                                  kind: "accept",
                                  offerId: offer.id,
                                  buyerTeamCode: offer.buyerTeamCode,
                                  priceLakh: offer.offerPriceLakh,
                                  expectedRevision: offer.revision ?? offer.updatedAt,
                                })
                              }
                            >
                              <Check size={12} /> Accept · {formatMoney(offer.offerPriceLakh)}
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
                              disabled={busy || !counterLakh}
                              onClick={() => {
                                if (!counterLakh) return showToast("Enter a valid counter price.");
                                void emitWsOrRest(
                                  "trade:respond",
                                  {
                                    roomId: normalizedRoomId,
                                    listingId: listing.id,
                                    offerId: offer.id,
                                    actorTeamCode: myTeam!.code,
                                    action: "counter",
                                    expectedRevision: offer.revision ?? offer.updatedAt,
                                    counterPriceLakh: counterLakh,
                                    participantId,
                                  },
                                  () =>
                                    api.respondTradeOffer(normalizedRoomId, listing.id, offer.id, {
                                      actorTeamCode: myTeam!.code,
                                      action: "counter",
                                      expectedRevision: offer.revision ?? offer.updatedAt,
                                      counterPriceLakh: counterLakh,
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
                                  action: "reject",
                                  expectedRevision: offer.revision ?? offer.updatedAt,
                                  participantId,
                                },
                                () =>
                                  api.respondTradeOffer(normalizedRoomId, listing.id, offer.id, {
                                    actorTeamCode: myTeam!.code,
                                    action: "reject",
                                    expectedRevision: offer.revision ?? offer.updatedAt,
                                    participantId,
                                  }),
                              )
                            }
                          >
                            Decline
                          </button>

                          {offer.status === "pending" && acceptBlock && (
                            <span className="trade-disabled-reason" role="status">
                              {acceptBlock}
                            </span>
                          )}
                        </div>
                      )}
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
                  setPreSubmit({
                    kind: "buy",
                    priceLakh: listing.askingPriceLakh,
                    expectedRevision: listing.revision ?? listing.updatedAt,
                  })
                }
              >
                <Gavel size={14} />
                Buy at asking price · {formatMoney(listing.askingPriceLakh)}
              </button>
              {buyBlock ? (
                <span className="trade-disabled-reason" role="status">
                  {buyBlock}
                </span>
              ) : (
                <small className="trade-step-hint">Opens a review screen before sending. Both managers confirm.</small>
              )}
            </div>

            {myOffer?.status === "countered" && myOffer.counterPriceLakh && (
              <div className="trade-counter-banner">
                <div>
                  <strong>
                    {listing.sellerTeamCode} countered at {formatMoney(myOffer.counterPriceLakh)}
                  </strong>
                  <small>You give {formatMoney(myOffer.counterPriceLakh)} · You get {listing.playerName}</small>
                </div>
                <div className="trade-offer-actions">
                  <button
                    type="button"
                    className="primary-cta trade-mini-cta"
                    disabled={busy || Boolean(acceptCounterBlock)}
                    onClick={() =>
                      setPreSubmit({
                        kind: "accept_counter",
                        offerId: myOffer.id,
                        priceLakh: myOffer.counterPriceLakh!,
                        expectedRevision: myOffer.revision ?? myOffer.updatedAt,
                      })
                    }
                  >
                    <Handshake size={13} /> Accept · {formatMoney(myOffer.counterPriceLakh)}
                  </button>
                  {listing.allowNegotiation && isTradeWindow && (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => offerInputRef.current?.focus()}
                    >
                      Counter
                    </button>
                  )}
                  <button
                    type="button"
                    className="host-btn danger"
                    disabled={busy || !isTradeWindow}
                    onClick={() =>
                      void emitWsOrRest(
                        "trade:respond",
                        {
                          roomId: normalizedRoomId,
                          listingId: listing.id,
                          offerId: myOffer.id,
                          actorTeamCode: myTeam.code,
                          action: "withdraw",
                          expectedRevision: myOffer.revision ?? myOffer.updatedAt,
                          participantId,
                        },
                        () =>
                          api.respondTradeOffer(normalizedRoomId, listing.id, myOffer.id, {
                            actorTeamCode: myTeam.code,
                            action: "withdraw",
                            expectedRevision: myOffer.revision ?? myOffer.updatedAt,
                            participantId,
                          }),
                      )
                    }
                  >
                    Decline
                  </button>
                  {acceptCounterBlock && (
                    <span className="trade-disabled-reason" role="status">
                      {acceptCounterBlock}
                    </span>
                  )}
                </div>
              </div>
            )}

            {listing.allowNegotiation && isTradeWindow && (
              <div className="trade-negotiate-box">
                <span className="trade-negotiate-label">OR SEND A CASH OFFER (₹ CR)</span>
                {offerStale && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => {
                      setOfferRevision(null);
                      setOfferCroreById({});
                    }}
                  >
                    Offer changed · reload draft
                  </button>
                )}
                <div className="trade-negotiate-row">
                  <input
                    ref={offerInputRef}
                    type="number"
                    step="0.05"
                    min="0.20"
                    max="500"
                    aria-label={`Propose negotiated price in Cr for ${listing.playerName}`}
                    value={offerInputVal}
                    onChange={(e) => {
                      setOfferRevision({
                        listing: listing.revision ?? listing.updatedAt,
                        offer: myOffer?.revision ?? myOffer?.updatedAt,
                      });
                      setOfferCroreById((prev) => ({ ...prev, [listing.id]: e.target.value }));
                    }}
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
                    disabled={busy || Boolean(offerBlock)}
                    onClick={() => {
                      if (!parsedOfferLakh) return showToast("Enter a valid offer price in ₹ Cr.");
                      setPreSubmit({
                        kind: "offer",
                        priceLakh: parsedOfferLakh,
                        note: offerNoteById[listing.id]?.trim() || undefined,
                        expectedRevision: offerRevision?.listing ?? listing.revision ?? listing.updatedAt,
                        expectedOfferRevision: offerRevision ? offerRevision.offer : myOffer?.revision ?? myOffer?.updatedAt,
                        isUpdate: Boolean(myOffer),
                      });
                    }}
                  >
                    {myOffer ? "Counter / Update" : "Send Offer"}
                  </button>
                  {myOffer && myOffer.status === "pending" && (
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
                            action: "withdraw",
                            expectedRevision: myOffer.revision ?? myOffer.updatedAt,
                            participantId,
                          },
                          () =>
                            api.respondTradeOffer(normalizedRoomId, listing.id, myOffer.id, {
                              actorTeamCode: myTeam.code,
                              action: "withdraw",
                              expectedRevision: myOffer.revision ?? myOffer.updatedAt,
                              participantId,
                            }),
                        )
                      }
                    >
                      Withdraw
                    </button>
                  )}
                </div>
                {offerBlock && (
                  <span className="trade-disabled-reason" role="status">
                    {offerBlock}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </article>

      {preSubmit && myTeam && (() => {
        const buyerCode = preSubmit.kind === "accept" ? preSubmit.buyerTeamCode : myTeam.code;
        const bMetrics = getTeamMetrics(buyerCode);
        const sMetrics = getTeamMetrics(listing.sellerTeamCode);
        const dialogBlock = getOtherTeamEligibilityError(buyerCode, preSubmit.priceLakh);
        const title =
          preSubmit.kind === "buy"
            ? "REVIEW PURCHASE REQUEST"
            : preSubmit.kind === "offer"
              ? preSubmit.isUpdate
                ? "REVIEW UPDATED OFFER"
                : "REVIEW CASH OFFER"
              : preSubmit.kind === "accept"
                ? "REVIEW OFFER ACCEPTANCE"
                : "REVIEW COUNTER-OFFER";

        const submitPre = async () => {
          if (busy || dialogBlock) return;
          let ok = false;
          if (preSubmit.kind === "buy") {
            ok = await emitWsOrRest(
              "trade:buy",
              {
                roomId: normalizedRoomId,
                listingId: listing.id,
                buyerTeamCode: myTeam.code,
                expectedPriceLakh: preSubmit.priceLakh,
                expectedRevision: preSubmit.expectedRevision,
                participantId,
              },
              () =>
                api.buyTradeListing(normalizedRoomId, listing.id, {
                  buyerTeamCode: myTeam.code,
                  expectedPriceLakh: preSubmit.priceLakh,
                  expectedRevision: preSubmit.expectedRevision,
                  participantId,
                }),
            );
          } else if (preSubmit.kind === "offer") {
            ok = await emitWsOrRest(
              "trade:offer",
              {
                roomId: normalizedRoomId,
                listingId: listing.id,
                buyerTeamCode: myTeam.code,
                offerPriceLakh: preSubmit.priceLakh,
                expectedRevision: preSubmit.expectedRevision,
                expectedOfferRevision: preSubmit.expectedOfferRevision,
                note: preSubmit.note,
                participantId,
              },
              () =>
                api.submitTradeOffer(normalizedRoomId, listing.id, {
                  buyerTeamCode: myTeam.code,
                  offerPriceLakh: preSubmit.priceLakh,
                  expectedRevision: preSubmit.expectedRevision,
                  expectedOfferRevision: preSubmit.expectedOfferRevision,
                  note: preSubmit.note,
                  participantId,
                }),
            );
            if (ok) {
              setOfferRevision(null);
              setOfferCroreById({});
              setOfferNoteById({});
            }
          } else if (preSubmit.kind === "accept") {
            ok = await emitWsOrRest(
              "trade:respond",
              {
                roomId: normalizedRoomId,
                listingId: listing.id,
                offerId: preSubmit.offerId,
                actorTeamCode: myTeam.code,
                action: "accept",
                expectedPriceLakh: preSubmit.priceLakh,
                expectedRevision: preSubmit.expectedRevision,
                participantId,
              },
              () =>
                api.respondTradeOffer(normalizedRoomId, listing.id, preSubmit.offerId, {
                  actorTeamCode: myTeam.code,
                  action: "accept",
                  expectedPriceLakh: preSubmit.priceLakh,
                  expectedRevision: preSubmit.expectedRevision,
                  participantId,
                }),
            );
          } else if (preSubmit.kind === "accept_counter") {
            ok = await emitWsOrRest(
              "trade:respond",
              {
                roomId: normalizedRoomId,
                listingId: listing.id,
                offerId: preSubmit.offerId,
                actorTeamCode: myTeam.code,
                action: "accept_counter",
                expectedPriceLakh: preSubmit.priceLakh,
                expectedRevision: preSubmit.expectedRevision,
                participantId,
              },
              () =>
                api.respondTradeOffer(normalizedRoomId, listing.id, preSubmit.offerId, {
                  actorTeamCode: myTeam.code,
                  action: "accept_counter",
                  expectedPriceLakh: preSubmit.priceLakh,
                  expectedRevision: preSubmit.expectedRevision,
                  participantId,
                }),
            );
          }
          if (ok) setPreSubmit(null);
        };

        const actingAsSeller = preSubmit.kind === "accept";
        return (
          <TradeReviewDialog titleId="cash-presubmit-title" busy={busy} onClose={() => setPreSubmit(null)}>
            <div className="trade-agreement-title">
              <span id="cash-presubmit-title">{title}</span>
              <strong>{formatMoney(preSubmit.priceLakh)}</strong>
            </div>
            <p className="trade-review-subtitle">
              <strong>{listing.playerName}</strong> · {listing.role}
              {listing.isOverseas ? " · OVERSEAS" : ""} · {listing.sellerTeamCode} → {buyerCode}
            </p>

            <div className="trade-plain-summary">
              <div>
                <small>You give</small>
                <strong>{actingAsSeller ? listing.playerName : formatMoney(preSubmit.priceLakh)}</strong>
                <span>{actingAsSeller ? `From ${listing.sellerTeamCode}` : `To ${listing.sellerTeamCode}`}</span>
              </div>
              <div>
                <small>You get</small>
                <strong>{actingAsSeller ? formatMoney(preSubmit.priceLakh) : listing.playerName}</strong>
                <span>{actingAsSeller ? `From ${buyerCode}` : `From ${listing.sellerTeamCode}`}</span>
              </div>
              <div>
                <small>Extra money</small>
                <strong>None</strong>
                <span>{buyerCode} pays {listing.sellerTeamCode}</span>
              </div>
            </div>

            <div className="trade-agreement-grid">
              <div>
                <small>Seller · {listing.sellerTeamCode}</small>
                <strong>
                  {formatMoney(sMetrics.purse)} → {formatMoney(sMetrics.purse + preSubmit.priceLakh)}
                </strong>
                <span>
                  Squad: {sMetrics.squadCount} → {Math.max(0, sMetrics.squadCount - 1)} / {sMetrics.maxSquadSize}
                </span>
                <span>
                  Overseas: {sMetrics.osCount} → {Math.max(0, sMetrics.osCount - (listing.isOverseas ? 1 : 0))} / {sMetrics.maxOverseas}
                </span>
              </div>
              <div>
                <small>Buyer · {buyerCode}</small>
                <strong>
                  {formatMoney(bMetrics.purse)} → {formatMoney(bMetrics.purse - preSubmit.priceLakh)}
                </strong>
                <span>
                  Squad: {bMetrics.squadCount} → {bMetrics.squadCount + 1} / {bMetrics.maxSquadSize}
                </span>
                <span>
                  Overseas: {bMetrics.osCount} → {bMetrics.osCount + (listing.isOverseas ? 1 : 0)} / {bMetrics.maxOverseas}
                </span>
              </div>
            </div>

            {dialogBlock && <p role="alert">{dialogBlock}</p>}

            <div className="trade-agreement-actions">
              <button
                type="button"
                className="primary-cta"
                disabled={busy || Boolean(dialogBlock)}
                onClick={() => void submitPre()}
              >
                <Check size={14} /> Confirm &amp; send · {formatMoney(preSubmit.priceLakh)}
              </button>
              <button type="button" className="secondary-button" disabled={busy} onClick={() => setPreSubmit(null)}>
                Back to edit
              </button>
            </div>
          </TradeReviewDialog>
        );
      })()}

      {confirmModal &&
        (() => {
          const selected =
            listing.id === confirmModal.listingId && listing.agreement?.id === confirmModal.agreementId ? listing : null;
          const a = selected?.agreement;
          if (!selected || !a || !myTeam || a.priceLakh !== confirmModal.priceLakh) {
            return (
              <TradeReviewDialog titleId="stale-trade" busy={busy} onClose={() => setConfirmModal(null)}>
                <h3 id="stale-trade">Agreement changed</h3>
                <p>This offer is stale or was updated. Close and review the latest terms before confirming.</p>
                <div className="trade-agreement-actions">
                  <button type="button" className="secondary-button" onClick={() => setConfirmModal(null)}>
                    Close
                  </button>
                </div>
              </TradeReviewDialog>
            );
          }

          const seller = teamLookup.get(listing.sellerTeamCode);
          const buyer = teamLookup.get(a.buyerTeamCode);
          const sMetrics = getTeamMetrics(listing.sellerTeamCode);
          const bMetrics = getTeamMetrics(a.buyerTeamCode);
          const blockedReason = getOtherTeamEligibilityError(a.buyerTeamCode, a.priceLakh);

          const submitConfirm = async () => {
            const payload = {
              actorTeamCode: myTeam.code,
              action: "confirm" as const,
              expectedPriceLakh: a.priceLakh,
              expectedRevision: a.id,
              participantId,
            };
            if (busy || blockedReason) return;
            if (
              await emitWsOrRest(
                "trade:respond",
                { roomId: normalizedRoomId, listingId: listing.id, offerId: a.id, ...payload },
                () => api.respondTradeOffer(normalizedRoomId, listing.id, a.id, payload),
              )
            ) {
              setConfirmModal(null);
            }
          };

          return (
            <TradeReviewDialog titleId="trade-confirm-title" busy={busy} onClose={() => setConfirmModal(null)}>
              <div className="trade-agreement-title">
                <span id="trade-confirm-title">CONFIRM FINAL TRADE AGREEMENT</span>
                <strong>{formatMoney(a.priceLakh)}</strong>
              </div>
              <p className="trade-review-subtitle">
                <strong>{listing.playerName}</strong> · {listing.role}
                {listing.isOverseas ? " · OVERSEAS" : ""} · {listing.sellerTeamCode} → {a.buyerTeamCode}
              </p>

              <div className="trade-plain-summary">
                <div>
                  <small>You give</small>
                  <strong>{isSeller ? listing.playerName : formatMoney(a.priceLakh)}</strong>
                  <span>{isSeller ? `From ${listing.sellerTeamCode}` : `To ${listing.sellerTeamCode}`}</span>
                </div>
                <div>
                  <small>You get</small>
                  <strong>{isSeller ? formatMoney(a.priceLakh) : listing.playerName}</strong>
                  <span>{isSeller ? `From ${a.buyerTeamCode}` : `From ${listing.sellerTeamCode}`}</span>
                </div>
                <div>
                  <small>Extra money</small>
                  <strong>None</strong>
                  <span>{a.buyerTeamCode} pays {listing.sellerTeamCode}</span>
                </div>
              </div>

              <div className="trade-agreement-grid">
                <div>
                  <small>
                    Seller · {listing.sellerTeamCode}
                    {seller?.ownerName ? ` (${seller.ownerName})` : ""}
                  </small>
                  <strong>
                    {formatMoney(sMetrics.purse)} → {formatMoney(sMetrics.purse + a.priceLakh)}
                  </strong>
                  <span>
                    Squad: {sMetrics.squadCount} → {Math.max(0, sMetrics.squadCount - 1)} / {sMetrics.maxSquadSize}
                  </span>
                  <span>
                    Overseas: {sMetrics.osCount} → {Math.max(0, sMetrics.osCount - (listing.isOverseas ? 1 : 0))} /{" "}
                    {sMetrics.maxOverseas}
                  </span>
                  <span>
                    {a.sellerConfirmed
                      ? "Confirmed"
                      : myTeam.code === listing.sellerTeamCode
                        ? "Confirming now"
                        : "Awaiting confirmation"}
                  </span>
                </div>
                <div>
                  <small>
                    Buyer · {a.buyerTeamCode}
                    {buyer?.ownerName ? ` (${buyer.ownerName})` : ""}
                  </small>
                  <strong>
                    {formatMoney(bMetrics.purse)} → {formatMoney(bMetrics.purse - a.priceLakh)}
                  </strong>
                  <span>
                    Squad: {bMetrics.squadCount} → {bMetrics.squadCount + 1} / {bMetrics.maxSquadSize}
                  </span>
                  <span>
                    Overseas: {bMetrics.osCount} → {bMetrics.osCount + (listing.isOverseas ? 1 : 0)} / {bMetrics.maxOverseas}
                  </span>
                  <span>
                    {a.buyerConfirmed
                      ? "Confirmed"
                      : myTeam.code === a.buyerTeamCode
                        ? "Confirming now"
                        : "Awaiting confirmation"}
                  </span>
                </div>
              </div>

              {blockedReason && <p role="alert">{blockedReason}</p>}

              <div className="trade-agreement-actions">
                <button
                  type="button"
                  className="primary-cta"
                  disabled={busy || Boolean(blockedReason)}
                  onClick={() => void submitConfirm()}
                >
                  <Check size={14} /> Confirm Final Trade ({formatMoney(a.priceLakh)})
                </button>
                <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirmModal(null)}>
                  Cancel
                </button>
              </div>
            </TradeReviewDialog>
          );
        })()}
    </>
  );
}
