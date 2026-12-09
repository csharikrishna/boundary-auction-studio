"use client";
import { Check } from "lucide-react";
import { formatMoney } from "../../../lib/teams";
import type { TransferListing } from "../../../lib/types";
import { TradeReviewDialog } from "./TradeReviewDialog";
import type { CashTradeTeamMetrics } from "./cashTradeMetrics";
import type { PreSubmitAction } from "./cashTradeCommands";

interface Props {
  listing: TransferListing;
  preSubmit: PreSubmitAction;
  teamCode: string;
  busy: boolean;
  getTeamMetrics(teamCode: string): CashTradeTeamMetrics;
  getOtherTeamEligibilityError(buyerCode: string, priceLakh: number): string;
  onSubmit(): Promise<void>;
  onClose(): void;
}

/** Review presentation. The parent owns the draft; command execution is injected. */
export function CashPreSubmitDialog({listing,preSubmit,teamCode,busy,getTeamMetrics,getOtherTeamEligibilityError,onSubmit,onClose}:Props) {
  const buyerCode = preSubmit.kind === "accept" ? preSubmit.buyerTeamCode : teamCode;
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

  const actingAsSeller = preSubmit.kind === "accept";
  return (
    <TradeReviewDialog titleId="cash-presubmit-title" busy={busy} onClose={() => onClose()}>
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
          onClick={() => void onSubmit()}
        >
          <Check size={14} /> Confirm &amp; send · {formatMoney(preSubmit.priceLakh)}
        </button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => onClose()}>
          Back to edit
        </button>
      </div>
    </TradeReviewDialog>
  );
}
