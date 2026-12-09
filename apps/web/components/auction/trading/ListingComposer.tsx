"use client";
import { useEffect, useMemo, useState } from "react";
import { Tag } from "lucide-react";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import { api } from "../../../lib/api";
import { parseCroreInputToLakh } from "../../../lib/squadUtils";
import { formatMoney } from "../../../lib/teams";
import type { TransferListing } from "../../../lib/types";
import { TradeReviewDialog } from "./TradeReviewDialog";
import { useTradeContext } from "./useTradeContext";

export function ListingComposer({
  ctrl,
  openListings,
}: {
  ctrl: AuctionRoomController;
  openListings: TransferListing[];
}) {
  const { normalizedRoomId, participantId, myTeam, busy, emitWsOrRest, showToast, tradeDraftPlayerId, setTradeDraftPlayerId } =
    ctrl;
  const { isTradeWindow, myOverseas } = useTradeContext(ctrl, openListings);
  const [selectedPlayerId, setSelectedPlayerId] = useState("");
  const [askCrore, setAskCrore] = useState("");
  const [allowNeg, setAllowNeg] = useState(true);
  const [sellNote, setSellNote] = useState("");
  const [showNote, setShowNote] = useState(false);
  const [review, setReview] = useState<Parameters<typeof api.listTradePlayer>[1] | null>(null);

  const openPlayerIds = useMemo(() => new Set(openListings.map((l) => l.playerId)), [openListings]);
  const listablePlayers = useMemo(
    () => (myTeam?.squad ?? []).filter((p) => !openPlayerIds.has(p.playerId)),
    [myTeam?.squad, openPlayerIds],
  );

  useEffect(() => {
    if (tradeDraftPlayerId && listablePlayers.some((p) => p.playerId === tradeDraftPlayerId)) {
      const target = listablePlayers.find((p) => p.playerId === tradeDraftPlayerId)!;
      setSelectedPlayerId(target.playerId);
      setAskCrore((target.priceLakh / 100).toFixed(2));
      setTradeDraftPlayerId("");
      return;
    }
    if (!listablePlayers.some((p) => p.playerId === selectedPlayerId)) {
      const first = listablePlayers[0];
      setSelectedPlayerId(first?.playerId || "");
      if (first) setAskCrore((first.priceLakh / 100).toFixed(2));
    }
  }, [tradeDraftPlayerId, setTradeDraftPlayerId, listablePlayers, selectedPlayerId]);

  const selectedSigned = listablePlayers.find((p) => p.playerId === selectedPlayerId) ?? null;
  const parsedPriceLakh = parseCroreInputToLakh(askCrore);

  const composerDisabledReason = !isTradeWindow
    ? "Trade window is closed."
    : !selectedSigned
      ? "Missing selection: choose a player to sell."
      : !parsedPriceLakh
        ? "Enter an asking price between ₹0.20 Cr and ₹500 Cr."
        : "";

  const handleListPlayer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myTeam || !selectedSigned || !isTradeWindow) return;
    const priceLakh = parseCroreInputToLakh(askCrore);
    if (!priceLakh) {
      showToast("Enter a valid asking price between 0.20 Cr (₹20 L) and 500.00 Cr.");
      return;
    }
    setReview({
      sellerTeamCode: myTeam.code,
      playerId: selectedSigned.playerId,
      askingPriceLakh: priceLakh,
      allowNegotiation: allowNeg,
      note: sellNote.trim() || undefined,
      participantId,
    });
  };

  const reviewedPlayer =
    review && myTeam?.code === review.sellerTeamCode
      ? listablePlayers.find((p) => p.playerId === review.playerId)
      : undefined;

  const publish = async () => {
    if (!review || !reviewedPlayer || !isTradeWindow || busy) return;
    if (
      await emitWsOrRest(
        "trade:list",
        { roomId: normalizedRoomId, ...review },
        () => api.listTradePlayer(normalizedRoomId, review),
      )
    ) {
      setReview(null);
      setSellNote("");
    }
  };

  const applyPreset = (multiplier: number) => {
    if (!selectedSigned) return;
    const nextLakh = Math.max(20, Math.round((selectedSigned.priceLakh * multiplier) / 5) * 5);
    setAskCrore((nextLakh / 100).toFixed(2));
  };

  return (
    <>
      {myTeam && (
        <form className="arena-card trade-composer-card" onSubmit={handleListPlayer}>
          <div className="trade-composer-head">
            <strong>
              <Tag size={14} /> Sell a {myTeam.code} player
            </strong>
            <small>{listablePlayers.length} available to list</small>
          </div>

          {!isTradeWindow ? (
            <div className="trade-empty-note">Trade window is closed. You cannot list players right now.</div>
          ) : listablePlayers.length === 0 ? (
            <div className="trade-empty-note">
              {(myTeam.squad ?? []).length === 0
                ? "Sign players in the auction first to list someone for sale."
                : "All of your signed players are already listed on the market."}
            </div>
          ) : (
            <>
              <div className="trade-composer-grid trade-composer-compact">
                <div className="trade-field">
                  <label htmlFor="trade-player-select">You give (player to sell)</label>
                  <select
                    id="trade-player-select"
                    value={selectedPlayerId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedPlayerId(nextId);
                      const picked = listablePlayers.find((p) => p.playerId === nextId);
                      if (picked) setAskCrore((picked.priceLakh / 100).toFixed(2));
                    }}
                  >
                    {listablePlayers.map((p) => (
                      <option key={p.playerId} value={p.playerId}>
                        {p.playerName} · {p.role}
                        {p.isOverseas ? " (OS)" : ""} ({formatMoney(p.priceLakh)})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="trade-field">
                  <label htmlFor="trade-ask-crore">You get (asking price in ₹ Cr)</label>
                  <div className="trade-price-input-row">
                    <input
                      id="trade-ask-crore"
                      type="number"
                      step="0.01"
                      min="0.20"
                      max="500"
                      value={askCrore}
                      onChange={(e) => setAskCrore(e.target.value)}
                    />
                    <div className="trade-preset-row">
                      <button type="button" onClick={() => applyPreset(0.9)}>
                        -10%
                      </button>
                      <button type="button" onClick={() => applyPreset(1)}>
                        Cost
                      </button>
                      <button type="button" onClick={() => applyPreset(1.25)}>
                        +25%
                      </button>
                    </div>
                  </div>
                </div>

                <div className="trade-submit-col">
                  <div className="trade-meta-toggles">
                    <label className="trade-check-label">
                      <input type="checkbox" checked={allowNeg} onChange={(e) => setAllowNeg(e.target.checked)} />
                      <span>Allow offers (negotiable)</span>
                    </label>
                    <button type="button" className="trade-note-toggle" onClick={() => setShowNote((v) => !v)}>
                      {showNote ? "Hide note" : "+ Add note"}
                    </button>
                  </div>
                  <button
                    type="submit"
                    className="primary-cta"
                    disabled={busy || Boolean(composerDisabledReason)}
                  >
                    <Tag size={14} /> Review listing
                  </button>
                  {composerDisabledReason && (
                    <span className="trade-disabled-reason" role="status">
                      {composerDisabledReason}
                    </span>
                  )}
                </div>
              </div>
              {showNote && (
                <div className="trade-field">
                  <label htmlFor="trade-sell-note">Note (optional)</label>
                  <input
                    id="trade-sell-note"
                    type="text"
                    maxLength={100}
                    placeholder="e.g. Open to offers or swaps"
                    value={sellNote}
                    onChange={(e) => setSellNote(e.target.value)}
                  />
                </div>
              )}
            </>
          )}
        </form>
      )}

      {review && myTeam && (
        <TradeReviewDialog titleId="listing-review-title" busy={busy} onClose={() => setReview(null)}>
          <div className="trade-agreement-title">
            <span id="listing-review-title">REVIEW SALE LISTING</span>
            <strong>{formatMoney(review.askingPriceLakh)}</strong>
          </div>
          <p className="trade-review-subtitle">
            Team: <strong>{review.sellerTeamCode}</strong> ·{" "}
            {review.allowNegotiation ? "Negotiable (buyers can send offers)" : "Fixed price only"}
          </p>

          <div className="trade-plain-summary">
            <div>
              <small>You give</small>
              <strong>{reviewedPlayer?.playerName ?? "Player no longer available"}</strong>
              <span>
                {reviewedPlayer ? `${reviewedPlayer.role}${reviewedPlayer.isOverseas ? " · Overseas" : ""}` : "Unavailable"}
              </span>
            </div>
            <div>
              <small>You get</small>
              <strong>{formatMoney(review.askingPriceLakh)}</strong>
              <span>If sold at asking price</span>
            </div>
            <div>
              <small>Extra money</small>
              <strong>None</strong>
              <span>Cash sale</span>
            </div>
          </div>

          {reviewedPlayer && (
            <div className="trade-agreement-grid">
              <div>
                <small>Resulting purse (if sold)</small>
                <strong>
                  {formatMoney(myTeam.purseLakh)} → {formatMoney(myTeam.purseLakh + review.askingPriceLakh)}
                </strong>
                <span>Original auction: {reviewedPlayer.auctionPriceLakh === undefined ? "Not recorded" : formatMoney(reviewedPlayer.auctionPriceLakh)}</span>
              </div>
              <div>
                <small>Resulting squad &amp; overseas</small>
                <strong>
                  Squad: {myTeam.squad.length} → {Math.max(0, myTeam.squad.length - 1)} / {myTeam.maxSquadSize}
                </strong>
                <span>
                  Overseas: {myOverseas} → {Math.max(0, myOverseas - (reviewedPlayer.isOverseas ? 1 : 0))} / {myTeam.maxOverseasPlayers}
                </span>
              </div>
            </div>
          )}

          <p className="trade-review-note">
            Publishing puts this player on the market. No player or money moves until both managers confirm a deal.
          </p>

          {(!reviewedPlayer || !isTradeWindow) && (
            <p role="alert">
              {!isTradeWindow ? "Trade window is closed." : "Player is no longer available or already committed."}
            </p>
          )}

          <div className="trade-agreement-actions">
            <button
              className="primary-cta"
              type="button"
              disabled={busy || !reviewedPlayer || !isTradeWindow}
              onClick={() => void publish()}
            >
              Publish listing · {formatMoney(review.askingPriceLakh)}
            </button>
            <button type="button" className="secondary-button" disabled={busy} onClick={() => setReview(null)}>
              Back to edit
            </button>
          </div>
        </TradeReviewDialog>
      )}
    </>
  );
}
