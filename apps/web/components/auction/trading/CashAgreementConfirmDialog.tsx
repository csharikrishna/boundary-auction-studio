"use client";
import { Check } from "lucide-react";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import { api } from "../../../lib/api";
import { formatMoney } from "../../../lib/teams";
import type { TransferListing } from "../../../lib/types";
import { TradeReviewDialog } from "./TradeReviewDialog";
import type { CashTradeTeamMetrics } from "./cashTradeMetrics";

export type CashAgreementConfirmation={listingId:string;agreementId:string;priceLakh:number};

interface Props {
  ctrl:AuctionRoomController;
  listing:TransferListing;
  confirmModal:CashAgreementConfirmation;
  isSeller:boolean;
  getTeamMetrics:(teamCode:string)=>CashTradeTeamMetrics;
  getOtherTeamEligibilityError:(buyerCode:string,priceLakh:number)=>string;
  onClose:()=>void;
}

/** Explicit second confirmation, fenced by agreement ID and price. */
export function CashAgreementConfirmDialog({ctrl,listing,confirmModal,isSeller,getTeamMetrics,getOtherTeamEligibilityError,onClose}:Props) {
  const { normalizedRoomId, participantId, myTeam, busy, emitWsOrRest, teamLookup } = ctrl;
  const selected =
    listing.id === confirmModal.listingId && listing.agreement?.id === confirmModal.agreementId ? listing : null;
  const a = selected?.agreement;
  if (!selected || !a || !myTeam || a.priceLakh !== confirmModal.priceLakh) {
    return (
      <TradeReviewDialog titleId="stale-trade" busy={busy} onClose={() => onClose()}>
        <h3 id="stale-trade">Agreement changed</h3>
        <p>This offer is stale or was updated. Close and review the latest terms before confirming.</p>
        <div className="trade-agreement-actions">
          <button type="button" className="secondary-button" onClick={() => onClose()}>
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
      onClose();
    }
  };

  return (
    <TradeReviewDialog titleId="trade-confirm-title" busy={busy} onClose={() => onClose()}>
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
        <button type="button" className="secondary-button" disabled={busy} onClick={() => onClose()}>
          Cancel
        </button>
      </div>
    </TradeReviewDialog>
  );
}
