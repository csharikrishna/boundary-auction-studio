"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Check, X } from "lucide-react";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import { api } from "../../../lib/api";
import { parseCroreInputToLakh } from "../../../lib/squadUtils";
import { formatMoney } from "../../../lib/teams";
import type { SwapProposal, TransferListing } from "../../../lib/types";
import { SwapImpactPreview } from "./SwapImpactPreview";
import { TradeReviewDialog } from "./TradeReviewDialog";
import { swapImpact, cashDirectionText } from "../../../lib/tradePresentation";
import { PlayerAvatar } from "../PlayerAvatar";
import { TeamLogo } from "../TeamLogo";
import { useTradeContext } from "./useTradeContext";

function plainExtraMoney(
  fromCode: string,
  toCode: string,
  cashDeltaLakh: number,
  myCode?: string,
): string {
  if (cashDeltaLakh === 0) return "None (1-for-1 swap)";
  if (myCode === fromCode) {
    return cashDeltaLakh > 0
      ? `You pay ${formatMoney(cashDeltaLakh)} extra`
      : `You receive ${formatMoney(-cashDeltaLakh)} extra`;
  }
  if (myCode === toCode) {
    return cashDeltaLakh > 0
      ? `You receive ${formatMoney(cashDeltaLakh)} extra`
      : `You pay ${formatMoney(-cashDeltaLakh)} extra`;
  }
  return cashDirectionText(fromCode, toCode, cashDeltaLakh);
}

export function SwapMarketplace({
  ctrl,
  openListings,
  pendingSwaps,
}: {
  ctrl: AuctionRoomController;
  openListings: TransferListing[];
  pendingSwaps: SwapProposal[];
}) {
  const { room, normalizedRoomId, participantId, myTeam, busy, emitWsOrRest, showToast, teamLookup } = ctrl;
  const { isTradeWindow, committedPlayerIds } = useTradeContext(ctrl, openListings);
  const [swapFromPlayerId, setSwapFromPlayerId] = useState("");
  const [swapTargetTeamCode, setSwapTargetTeamCode] = useState("");
  const [swapToPlayerId, setSwapToPlayerId] = useState("");
  const [swapCashDirection, setSwapCashDirection] = useState<"none" | "we_add" | "they_add">("none");
  const [swapCashCrore, setSwapCashCrore] = useState("1.00");
  const [swapNote, setSwapNote] = useState("");
  const [showSwapNote, setShowSwapNote] = useState(false);
  const [counteringTeam, setCounteringTeam] = useState<string | null>(null);
  const [limit, setLimit] = useState(24);
  const [mineOnly, setMineOnly] = useState(false);
  const [swapConfirmModal, setSwapConfirmModal] = useState<SwapProposal | null>(null);
  const [draftReview, setDraftReview] = useState<Parameters<typeof api.proposeSwap>[1] | null>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const cashSelectRef = useRef<HTMLSelectElement>(null);

  const swapEligibleTeams = useMemo(
    () =>
      (room?.teams || []).filter(
        (t) => myTeam && t.code !== myTeam.code && Boolean(t.ownerParticipantId) && t.squad.length > 0,
      ),
    [room?.teams, myTeam],
  );
  const mySwappablePlayers = useMemo(
    () => (myTeam?.squad || []).filter((p) => !committedPlayerIds.has(p.playerId)),
    [myTeam?.squad, committedPlayerIds],
  );

  useEffect(() => {
    if (!mySwappablePlayers.some((p) => p.playerId === swapFromPlayerId)) {
      setSwapFromPlayerId("");
    }
  }, [mySwappablePlayers, swapFromPlayerId]);

  useEffect(() => {
    if (!swapEligibleTeams.some((t) => t.code === swapTargetTeamCode)) {
      setSwapTargetTeamCode("");
    }
  }, [swapEligibleTeams, swapTargetTeamCode]);

  const targetSwapTeam = swapEligibleTeams.find((t) => t.code === swapTargetTeamCode) || null;
  const targetSwappablePlayers = useMemo(
    () => (targetSwapTeam?.squad || []).filter((p) => !committedPlayerIds.has(p.playerId)),
    [targetSwapTeam?.squad, committedPlayerIds],
  );

  useEffect(() => {
    if (!targetSwappablePlayers.some((p) => p.playerId === swapToPlayerId)) {
      setSwapToPlayerId("");
    }
  }, [targetSwappablePlayers, swapToPlayerId]);

  if (!room) return null;

  const parsedCashLakh = swapCashDirection === "none" ? 0 : parseCroreInputToLakh(swapCashCrore);
  const draftCashDeltaLakh =
    swapCashDirection === "none" ? 0 : parsedCashLakh ? (swapCashDirection === "we_add" ? parsedCashLakh : -parsedCashLakh) : 0;

  const liveDraftImpact =
    myTeam && swapFromPlayerId && targetSwapTeam && swapToPlayerId && (swapCashDirection === "none" || parsedCashLakh)
      ? swapImpact(room, myTeam.code, targetSwapTeam.code, swapFromPlayerId, swapToPlayerId, draftCashDeltaLakh)
      : null;

  const composerBlockReason = !isTradeWindow
    ? "Trade window closed"
    : !swapFromPlayerId
      ? "Missing selection: choose a player you will give"
      : !swapTargetTeamCode
        ? "Missing selection: choose the other team"
        : !swapToPlayerId
          ? "Missing selection: choose a player you want"
          : swapCashDirection !== "none" && !parsedCashLakh
            ? "Enter extra money between ₹0.20 Cr and ₹500 Cr"
            : liveDraftImpact?.error || "";

  const handleProposeSwap = (e: React.FormEvent) => {
    e.preventDefault();
    if (!myTeam || !swapFromPlayerId || !targetSwapTeam || !swapToPlayerId || !isTradeWindow) return;
    let cashDeltaLakh = 0;
    if (swapCashDirection !== "none") {
      const amt = parseCroreInputToLakh(swapCashCrore);
      if (!amt) {
        showToast("Enter a valid cash add-on in ₹ Cr (at least 0.20 Cr).");
        return;
      }
      cashDeltaLakh = swapCashDirection === "we_add" ? amt : -amt;
    }
    const payload = {
      fromTeamCode: myTeam.code,
      fromPlayerId: swapFromPlayerId,
      toTeamCode: targetSwapTeam.code,
      toPlayerId: swapToPlayerId,
      cashDeltaLakh,
      note: swapNote.trim() || undefined,
      participantId,
    };
    setDraftReview({ ...payload, reviewedTerms: true });
  };

  const startCounterSwap = (swap: SwapProposal) => {
    setSwapFromPlayerId(swap.toPlayerId);
    setSwapTargetTeamCode(swap.fromTeamCode);
    setSwapToPlayerId(swap.fromPlayerId);
    if (swap.cashDeltaLakh === 0) {
      setSwapCashDirection("none");
    } else if (swap.cashDeltaLakh > 0) {
      // Proposer was paying us; countering means they pay us (they_add)
      setSwapCashDirection("they_add");
      setSwapCashCrore((swap.cashDeltaLakh / 100).toFixed(2));
    } else {
      // We were paying proposer; countering means we pay (we_add)
      setSwapCashDirection("we_add");
      setSwapCashCrore((-swap.cashDeltaLakh / 100).toFixed(2));
    }
    setCounteringTeam(swap.fromTeamCode);
    composerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setTimeout(() => cashSelectRef.current?.focus(), 120);
  };

  const filteredSwaps = pendingSwaps
    .filter((s) => !mineOnly || s.fromTeamCode === myTeam?.code || s.toTeamCode === myTeam?.code)
    .sort((a, b) => Number(b.toTeamCode === myTeam?.code) - Number(a.toTeamCode === myTeam?.code));

  const awaitingDecisionCount = pendingSwaps.filter((s) => s.toTeamCode === myTeam?.code).length;

  return (
    <>
      {myTeam && (
        <form ref={composerRef} className="arena-card trade-composer-card" onSubmit={handleProposeSwap}>
          <div className="trade-composer-head">
            <strong>
              <ArrowLeftRight size={14} /> Trade one player for another
            </strong>
            {isTradeWindow && (
              <button type="button" className="trade-note-toggle" onClick={() => setShowSwapNote((v) => !v)}>
                {showSwapNote ? "Hide note" : "+ Add note"}
              </button>
            )}
          </div>

          {counteringTeam && (
            <div className="trade-counter-banner">
              <div>
                <strong>Countering {counteringTeam}&apos;s swap proposal</strong>
                <small>Adjust the players or extra money below, then review and send.</small>
              </div>
              <button type="button" className="secondary-button" onClick={() => setCounteringTeam(null)}>
                Dismiss
              </button>
            </div>
          )}

          {!isTradeWindow ? (
            <div className="trade-empty-note">Trade window is closed. You cannot propose swaps right now.</div>
          ) : mySwappablePlayers.length === 0 || swapEligibleTeams.length === 0 ? (
            <div className="trade-empty-note">
              {mySwappablePlayers.length === 0
                ? "Sign at least one available player in the auction before proposing a swap."
                : "Another human-managed franchise with signed players is needed for a direct swap."}
            </div>
          ) : (
            <>
              <div className="trade-swap-grid">
                <div className="trade-field">
                  <label htmlFor="swap-from-player">1. You give (your player)</label>
                  <select
                    id="swap-from-player"
                    value={swapFromPlayerId}
                    onChange={(e) => setSwapFromPlayerId(e.target.value)}
                  >
                    <option value="">Choose your player</option>
                    {mySwappablePlayers.map((p) => (
                      <option key={p.playerId} value={p.playerId}>
                        {p.playerName} · {p.role}
                        {p.isOverseas ? " (OS)" : ""} · {formatMoney(p.priceLakh)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="trade-field">
                  <label htmlFor="swap-target-team">2. With team</label>
                  <select
                    id="swap-target-team"
                    value={swapTargetTeamCode}
                    onChange={(e) => {
                      setSwapTargetTeamCode(e.target.value);
                      setSwapToPlayerId("");
                    }}
                  >
                    <option value="">Choose franchise</option>
                    {swapEligibleTeams.map((t) => (
                      <option key={t.code} value={t.code}>
                        {t.code} · {t.ownerName || t.name} ({t.squad.length} · {formatMoney(t.purseLakh)})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="trade-field">
                  <label htmlFor="swap-to-player">3. You get (their player)</label>
                  <select
                    id="swap-to-player"
                    value={swapToPlayerId}
                    onChange={(e) => setSwapToPlayerId(e.target.value)}
                  >
                    <option value="">Choose their player</option>
                    {targetSwappablePlayers.map((p) => (
                      <option key={p.playerId} value={p.playerId}>
                        {p.playerName} · {p.role}
                        {p.isOverseas ? " (OS)" : ""} · {formatMoney(p.priceLakh)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="trade-field">
                  <label htmlFor="swap-cash-dir">4. Extra money (optional)</label>
                  <div className="trade-swap-cash-row">
                    <select
                      ref={cashSelectRef}
                      id="swap-cash-dir"
                      value={swapCashDirection}
                      onChange={(e) => setSwapCashDirection(e.target.value as "none" | "we_add" | "they_add")}
                    >
                      <option value="none">No extra money (1-for-1)</option>
                      <option value="we_add">You pay extra (₹ Cr)</option>
                      <option value="they_add">Other team pays extra (₹ Cr)</option>
                    </select>
                    {swapCashDirection !== "none" && (
                      <input
                        type="number"
                        step="0.01"
                        min="0.20"
                        max="500"
                        aria-label="Extra money in Cr"
                        value={swapCashCrore}
                        onChange={(e) => setSwapCashCrore(e.target.value)}
                      />
                    )}
                  </div>
                </div>

                <div className="trade-submit-col">
                  <button
                    type="submit"
                    className="primary-cta"
                    disabled={busy || Boolean(composerBlockReason)}
                  >
                    <ArrowLeftRight size={14} /> Review swap offer
                  </button>
                  {composerBlockReason && (
                    <span className="trade-disabled-reason" role="status">
                      {composerBlockReason}
                    </span>
                  )}
                </div>
              </div>
              {showSwapNote && (
                <div className="trade-field">
                  <label htmlFor="swap-note">Note (optional)</label>
                  <input
                    id="swap-note"
                    type="text"
                    maxLength={100}
                    placeholder="e.g. Salt for David + 1 Cr?"
                    value={swapNote}
                    onChange={(e) => setSwapNote(e.target.value)}
                  />
                </div>
              )}
            </>
          )}
        </form>
      )}

      <div className="trade-section-bar">
        <div className="trade-section-title">
          <h3>Swap proposals</h3>
          <small>
            {awaitingDecisionCount} need your decision · {filteredSwaps.length} total
          </small>
        </div>
        {myTeam && (
          <label className="trade-check-label">
            <input
              type="checkbox"
              checked={mineOnly}
              onChange={(e) => {
                setMineOnly(e.target.checked);
                setLimit(24);
              }}
            />{" "}
            My proposals only
          </label>
        )}
      </div>
      <div className="trade-listings-grid">
        {filteredSwaps.length === 0 ? (
          <div className="arena-card feed-empty">
            No pending direct swap proposals yet. Pick your player and another team&apos;s player above to propose a swap!
          </div>
        ) : (
          filteredSwaps.slice(0, limit).map((swap) => {
            const isRecipient = Boolean(myTeam && myTeam.code === swap.toTeamCode);
            const isSender = Boolean(myTeam && myTeam.code === swap.fromTeamCode);
            const fromTeam = teamLookup.get(swap.fromTeamCode);
            const toTeam = teamLookup.get(swap.toTeamCode);
            const impact = swapImpact(
              room,
              swap.fromTeamCode,
              swap.toTeamCode,
              swap.fromPlayerId,
              swap.toPlayerId,
              swap.cashDeltaLakh,
            );
            const playerCommitted =
              committedPlayerIds.has(swap.fromPlayerId) || committedPlayerIds.has(swap.toPlayerId);
            const acceptDisabledReason = !isTradeWindow
              ? "Trade window closed"
              : !swap.proposerConfirmed
                ? "Stale offer — proposer must resubmit"
                : playerCommitted
                  ? "Player already committed in another trade"
                  : impact.error || "";

            return (
              <article
                key={swap.id}
                className={`arena-card trade-listing-card${isRecipient ? " trade-card-needs-action" : ""}`}
              >
                <div className="trade-swap-pair">
                  <div className="trade-swap-side">
                    <div className="trade-player-head">
                      <PlayerAvatar
                        playerName={isRecipient ? swap.toPlayerName : swap.fromPlayerName}
                        imageUrl={isRecipient ? swap.toPlayerImage?.url : swap.fromPlayerImage?.url}
                        className="trade-player-avatar"
                      />
                      <div className="trade-player-copy">
                        <span className="trade-role-pill">
                          {isRecipient
                            ? `You give (${swap.toTeamCode})`
                            : isSender
                              ? `You give (${swap.fromTeamCode})`
                              : `${swap.fromTeamCode} gives`}
                        </span>
                        <h3>{isRecipient ? swap.toPlayerName : swap.fromPlayerName}</h3>
                        <p>
                          {isRecipient ? swap.toPlayerRole : swap.fromPlayerRole} ·{" "}
                          {(isRecipient ? swap.toPlayerIsOverseas : swap.fromPlayerIsOverseas) ? "OS · " : ""}
                          {formatMoney(isRecipient ? swap.toPlayerPriceLakh : swap.fromPlayerPriceLakh)}
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="trade-swap-arrow" aria-hidden="true">
                    <ArrowLeftRight size={16} />
                  </div>
                  <div className="trade-swap-side">
                    <div className="trade-player-head">
                      <PlayerAvatar
                        playerName={isRecipient ? swap.fromPlayerName : swap.toPlayerName}
                        imageUrl={isRecipient ? swap.fromPlayerImage?.url : swap.toPlayerImage?.url}
                        className="trade-player-avatar"
                      />
                      <div className="trade-player-copy">
                        <span className="trade-role-pill">
                          {isRecipient
                            ? `You get (${swap.fromTeamCode})`
                            : isSender
                              ? `You get (${swap.toTeamCode})`
                              : `${swap.toTeamCode} gives`}
                        </span>
                        <h3>{isRecipient ? swap.fromPlayerName : swap.toPlayerName}</h3>
                        <p>
                          {isRecipient ? swap.fromPlayerRole : swap.toPlayerRole} ·{" "}
                          {(isRecipient ? swap.fromPlayerIsOverseas : swap.toPlayerIsOverseas) ? "OS · " : ""}
                          {formatMoney(isRecipient ? swap.fromPlayerPriceLakh : swap.toPlayerPriceLakh)}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="trade-seller-row">
                  <span>
                    {isRecipient && <span className="trade-decision-pill">Needs your decision</span>}{" "}
                    <TeamLogo code={swap.fromTeamCode} team={fromTeam} size="xs" rounded="circle" />
                    <strong>{swap.fromTeamCode}</strong> ({swap.fromManagerName}) →{" "}
                    <TeamLogo code={swap.toTeamCode} team={toTeam} size="xs" rounded="circle" />
                    <strong>{swap.toTeamCode}</strong> ({swap.toManagerName})
                  </span>
                  <span className="trade-neg-pill">
                    Extra money: {plainExtraMoney(swap.fromTeamCode, swap.toTeamCode, swap.cashDeltaLakh, myTeam?.code)}
                  </span>
                </div>

                {!swap.proposerConfirmed && (
                  <p className="trade-empty-note">Legacy proposal: proposer must cancel and submit reviewed terms again.</p>
                )}
                {swap.note && <p className="trade-seller-note">&ldquo;{swap.note}&rdquo;</p>}

                {isRecipient && (
                  <div className="trade-buyer-actions">
                    <button
                      type="button"
                      className="primary-cta"
                      disabled={busy || Boolean(acceptDisabledReason)}
                      onClick={() => setSwapConfirmModal(swap)}
                    >
                      <Check size={14} /> Accept
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={busy || !isTradeWindow}
                      onClick={() => startCounterSwap(swap)}
                    >
                      <ArrowLeftRight size={14} /> Counter
                    </button>
                    <button
                      type="button"
                      className="host-btn danger"
                      disabled={busy || !isTradeWindow}
                      onClick={() =>
                        void emitWsOrRest(
                          "swap:respond",
                          {
                            roomId: normalizedRoomId,
                            swapId: swap.id,
                            actorTeamCode: myTeam!.code,
                            action: "reject",
                            expectedRevision: swap.revision,
                            participantId,
                          },
                          () =>
                            api.respondSwap(normalizedRoomId, swap.id, {
                              actorTeamCode: myTeam!.code,
                              action: "reject",
                              expectedRevision: swap.revision,
                              participantId,
                            }),
                        )
                      }
                    >
                      Decline
                    </button>
                    {acceptDisabledReason && (
                      <span className="trade-disabled-reason" role="status">
                        {acceptDisabledReason}
                      </span>
                    )}
                  </div>
                )}

                {isSender && isTradeWindow && (
                  <div className="trade-buyer-actions">
                    <button
                      type="button"
                      className="host-btn danger"
                      disabled={busy}
                      onClick={() =>
                        void emitWsOrRest(
                          "swap:respond",
                          {
                            roomId: normalizedRoomId,
                            swapId: swap.id,
                            actorTeamCode: myTeam!.code,
                            action: "cancel",
                            expectedRevision: swap.revision,
                            participantId,
                          },
                          () =>
                            api.respondSwap(normalizedRoomId, swap.id, {
                              actorTeamCode: myTeam!.code,
                              action: "cancel",
                              expectedRevision: swap.revision,
                              participantId,
                            }),
                        )
                      }
                    >
                      <X size={14} /> Cancel Proposal
                    </button>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
      {filteredSwaps.length > limit && (
        <button type="button" className="secondary-button" onClick={() => setLimit((n) => n + 24)}>
          Show more proposals
        </button>
      )}

      {draftReview &&
        myTeam &&
        (() => {
          const impact = swapImpact(
            room,
            draftReview.fromTeamCode,
            draftReview.toTeamCode,
            draftReview.fromPlayerId,
            draftReview.toPlayerId,
            draftReview.cashDeltaLakh ?? 0,
          );
          const submitDisabledReason = !isTradeWindow
            ? "Trade window is closed."
            : impact.error || "";
          return (
            <TradeReviewDialog titleId="swap-draft-title" busy={busy} onClose={() => setDraftReview(null)}>
              <div className="trade-agreement-title">
                <span id="swap-draft-title">REVIEW SWAP PROPOSAL</span>
                <strong>
                  {(draftReview.cashDeltaLakh ?? 0) === 0
                    ? "1-for-1 Swap"
                    : formatMoney(Math.abs(draftReview.cashDeltaLakh ?? 0))}
                </strong>
              </div>
              <p className="trade-review-subtitle">
                {draftReview.fromTeamCode} ↔ {draftReview.toTeamCode} · The other manager must review and accept before
                players move.
              </p>

              <div className="trade-plain-summary">
                <div>
                  <small>You give</small>
                  <strong>{impact.fromPlayer?.playerName ?? "Unavailable"}</strong>
                  <span>{draftReview.fromTeamCode}</span>
                </div>
                <div>
                  <small>You get</small>
                  <strong>{impact.toPlayer?.playerName ?? "Unavailable"}</strong>
                  <span>{draftReview.toTeamCode}</span>
                </div>
                <div>
                  <small>Extra money</small>
                  <strong>
                    {plainExtraMoney(
                      draftReview.fromTeamCode,
                      draftReview.toTeamCode,
                      draftReview.cashDeltaLakh ?? 0,
                      myTeam.code,
                    )}
                  </strong>
                  <span>{cashDirectionText(draftReview.fromTeamCode, draftReview.toTeamCode, draftReview.cashDeltaLakh ?? 0)}</span>
                </div>
              </div>

              <SwapImpactPreview impact={impact} room={room} />

              <div className="trade-agreement-actions">
                <button
                  type="button"
                  className="primary-cta"
                  disabled={busy || Boolean(submitDisabledReason)}
                  onClick={async () => {
                    const payload = draftReview;
                    if (
                      await emitWsOrRest(
                        "swap:propose",
                        { roomId: normalizedRoomId, ...payload },
                        () => api.proposeSwap(normalizedRoomId, payload),
                      )
                    ) {
                      setDraftReview(null);
                      setCounteringTeam(null);
                    }
                  }}
                >
                  Confirm and send proposal
                </button>
                <button type="button" className="secondary-button" onClick={() => setDraftReview(null)}>
                  Back to edit
                </button>
                {submitDisabledReason && (
                  <span className="trade-disabled-reason" role="status">
                    {submitDisabledReason}
                  </span>
                )}
              </div>
            </TradeReviewDialog>
          );
        })()}

      {swapConfirmModal &&
        myTeam &&
        (() => {
          const sw = swapConfirmModal;
          const current = pendingSwaps.find((s) => s.id === sw.id);
          const stale = !current || current.revision !== sw.revision;
          const impact = swapImpact(room, sw.fromTeamCode, sw.toTeamCode, sw.fromPlayerId, sw.toPlayerId, sw.cashDeltaLakh);
          const playerCommitted =
            committedPlayerIds.has(sw.fromPlayerId) || committedPlayerIds.has(sw.toPlayerId);
          const confirmDisabledReason = stale
            ? "Stale offer — terms changed. Close and review the latest proposal."
            : !isTradeWindow
              ? "Trade window is closed."
              : !sw.proposerConfirmed
                ? "Proposer must resubmit reviewed terms."
                : playerCommitted
                  ? "A player in this swap is already committed in another trade."
                  : impact.error || "";

          const acceptSwap = async () => {
            if (confirmDisabledReason || busy) return;
            if (
              await emitWsOrRest(
                "swap:respond",
                {
                  roomId: normalizedRoomId,
                  swapId: sw.id,
                  actorTeamCode: myTeam.code,
                  action: "accept",
                  expectedRevision: sw.revision,
                  participantId,
                },
                () =>
                  api.respondSwap(normalizedRoomId, sw.id, {
                    actorTeamCode: myTeam.code,
                    action: "accept",
                    expectedRevision: sw.revision,
                    participantId,
                  }),
              )
            ) {
              setSwapConfirmModal(null);
            }
          };

          return (
            <TradeReviewDialog titleId="swap-confirm-title" busy={busy} onClose={() => setSwapConfirmModal(null)}>
              <div className="trade-agreement-title">
                <span id="swap-confirm-title">REVIEW &amp; ACCEPT SWAP</span>
                <strong>{sw.cashDeltaLakh === 0 ? "1-for-1 Swap" : formatMoney(Math.abs(sw.cashDeltaLakh))}</strong>
              </div>
              <p className="trade-review-subtitle">
                Proposer: {sw.fromTeamCode} ({sw.fromManagerName}) → Recipient: {sw.toTeamCode} ({sw.toManagerName})
              </p>

              <div className="trade-plain-summary">
                <div>
                  <small>You give</small>
                  <strong>{sw.toPlayerName}</strong>
                  <span>From {sw.toTeamCode}</span>
                </div>
                <div>
                  <small>You get</small>
                  <strong>{sw.fromPlayerName}</strong>
                  <span>From {sw.fromTeamCode}</span>
                </div>
                <div>
                  <small>Extra money</small>
                  <strong>{plainExtraMoney(sw.fromTeamCode, sw.toTeamCode, sw.cashDeltaLakh, myTeam.code)}</strong>
                  <span>{cashDirectionText(sw.fromTeamCode, sw.toTeamCode, sw.cashDeltaLakh)}</span>
                </div>
              </div>

              <SwapImpactPreview impact={impact} room={room} />

              {confirmDisabledReason && <p role="alert">{confirmDisabledReason}</p>}

              <div className="trade-agreement-actions">
                <button
                  type="button"
                  className="primary-cta"
                  disabled={busy || Boolean(confirmDisabledReason)}
                  onClick={() => void acceptSwap()}
                >
                  <Check size={14} />{" "}
                  {sw.cashDeltaLakh < 0 ? `Accept & pay ${formatMoney(-sw.cashDeltaLakh)}` : "Accept swap"}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => setSwapConfirmModal(null)}
                >
                  Cancel
                </button>
              </div>
            </TradeReviewDialog>
          );
        })()}
    </>
  );
}
