"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, Check, Edit3, Gavel, Handshake, Tag, X } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { api } from "../../lib/api";
import { parseCroreInputToLakh } from "../../lib/squadUtils";
import { formatMoney, getTeamMeta } from "../../lib/teams";
import type { SwapProposal, TransferListing } from "../../lib/types";
import { TradeReviewDialog } from "./trading/TradeReviewDialog";
import { swapImpact,cashDirectionText } from "../../lib/tradePresentation";
import { PlayerAvatar } from "./PlayerAvatar";
import { TeamLogo } from "./TeamLogo";

export function TradeDeskPanel({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    normalizedRoomId,
    participantId,
    myTeam,
    busy,
    emitWsOrRest,
    showToast,
    teamLookup,
    tradeDraftPlayerId,
    setTradeDraftPlayerId,
  } = ctrl;

  const [tradeMode, setTradeMode] = useState<"open" | "swap">("open");
  const [selectedPlayerId, setSelectedPlayerId] = useState("");
  const [askCrore, setAskCrore] = useState("");
  const [allowNeg, setAllowNeg] = useState(true);
  const [sellNote, setSellNote] = useState("");

  const [swapFromPlayerId, setSwapFromPlayerId] = useState("");
  const [swapTargetTeamCode, setSwapTargetTeamCode] = useState("");
  const [swapToPlayerId, setSwapToPlayerId] = useState("");
  const [swapCashDirection, setSwapCashDirection] = useState<"none" | "we_add" | "they_add">("none");
  const [swapCashCrore, setSwapCashCrore] = useState("1.00");
  const [swapNote, setSwapNote] = useState("");
  const [swapConfirmModal, setSwapConfirmModal] = useState<SwapProposal | null>(null);
  const [draftReview,setDraftReview]=useState<Parameters<typeof api.proposeSwap>[1]|null>(null);

  const [editAskById, setEditAskById] = useState<Record<string, string>>({});
  const [offerCroreById, setOfferCroreById] = useState<Record<string, string>>({});
  const [offerNoteById, setOfferNoteById] = useState<Record<string, string>>({});
  const [counterCroreById, setCounterCroreById] = useState<Record<string, string>>({});
  const [confirmModal, setConfirmModal] = useState<{ listingId: string; agreementId: string; priceLakh: number } | null>(null);

  const transfers = room?.transfers || [];
  const swaps = room?.swaps || [];
  const openListings = useMemo(() => transfers.filter((t) => t.status === "open"), [transfers]);
  const closedListings = useMemo(() => transfers.filter((t) => t.status !== "open").sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)), [transfers]);
  const pendingSwaps = useMemo(() => swaps.filter((s) => s.status === "pending"), [swaps]);
  const closedSwaps = useMemo(() => swaps.filter((s) => s.status !== "pending").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [swaps]);
  const incomingSwaps = useMemo(() => (myTeam ? pendingSwaps.filter((s) => s.toTeamCode === myTeam.code) : []), [pendingSwaps, myTeam]);

  const openPlayerIds = useMemo(() => new Set(openListings.map((l) => l.playerId)), [openListings]);
  const listablePlayers = useMemo(
    () => (myTeam?.squad || []).filter((p) => !openPlayerIds.has(p.playerId)),
    [myTeam?.squad, openPlayerIds],
  );

  useEffect(() => {
    if (tradeDraftPlayerId && listablePlayers.some((p) => p.playerId === tradeDraftPlayerId)) {
      const target = listablePlayers.find((p) => p.playerId === tradeDraftPlayerId)!;
      setTradeMode("open");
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

  const swapEligibleTeams = useMemo(
    () =>
      (room?.teams || []).filter(
        (t) => myTeam && t.code !== myTeam.code && Boolean(t.ownerParticipantId) && t.squad.length > 0,
      ),
    [room?.teams, myTeam],
  );
  const mySwappablePlayers = useMemo(() => {
    const lockedIds = new Set(openListings.filter((l) => l.agreement).map((l) => l.playerId));
    return (myTeam?.squad || []).filter((p) => !lockedIds.has(p.playerId));
  }, [myTeam?.squad, openListings]);

  useEffect(() => {
    if (!mySwappablePlayers.some((p) => p.playerId === swapFromPlayerId)) {
      setSwapFromPlayerId(mySwappablePlayers[0]?.playerId || "");
    }
  }, [mySwappablePlayers, swapFromPlayerId]);

  useEffect(() => {
    if (!swapEligibleTeams.some((t) => t.code === swapTargetTeamCode)) {
      setSwapTargetTeamCode(swapEligibleTeams[0]?.code || "");
    }
  }, [swapEligibleTeams, swapTargetTeamCode]);

  const targetSwapTeam = swapEligibleTeams.find((t) => t.code === swapTargetTeamCode) || null;
  const targetSwappablePlayers = useMemo(() => {
    const lockedIds = new Set(openListings.filter((l) => l.agreement).map((l) => l.playerId));
    return (targetSwapTeam?.squad || []).filter((p) => !lockedIds.has(p.playerId));
  }, [targetSwapTeam?.squad, openListings]);

  useEffect(() => {
    if (!targetSwappablePlayers.some((p) => p.playerId === swapToPlayerId)) {
      setSwapToPlayerId(targetSwappablePlayers[0]?.playerId || "");
    }
  }, [targetSwappablePlayers, swapToPlayerId]);

  if (!room) return null;

  const isTradeWindow = room.status === "active" || room.status === "ready";
  const selectedSigned = listablePlayers.find((p) => p.playerId === selectedPlayerId) || null;
  const liveReservation = room.status === "active" && room.currentAuction?.status === "active" && room.currentAuction.highestTeamCode === myTeam?.code ? room.currentAuction : null;
  const availablePurse = (myTeam?.purseLakh ?? 0) - (liveReservation?.currentBidLakh ?? 0);
  const myOverseas = (myTeam?.squad.filter((p) => p.isOverseas).length ?? 0) + (liveReservation?.player.isOverseas ? 1 : 0);

  const handleProposeSwap = (e: React.FormEvent) => {
    e.preventDefault();
    if (!myTeam || !swapFromPlayerId || !targetSwapTeam || !swapToPlayerId) return;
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
    setDraftReview({...payload,reviewedTerms:true});
  };

  const handleListPlayer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!myTeam || !selectedSigned) return;
    const priceLakh = parseCroreInputToLakh(askCrore);
    if (!priceLakh) {
      showToast("Enter a valid asking price between 0.20 Cr (₹20 L) and 500.00 Cr.");
      return;
    }
    void emitWsOrRest(
      "trade:list",
      {
        roomId: normalizedRoomId,
        sellerTeamCode: myTeam.code,
        playerId: selectedSigned.playerId,
        askingPriceLakh: priceLakh,
        allowNegotiation: allowNeg,
        note: sellNote.trim() || undefined,
        participantId,
      },
      () =>
        api.listTradePlayer(normalizedRoomId, {
          sellerTeamCode: myTeam.code,
          playerId: selectedSigned.playerId,
          askingPriceLakh: priceLakh,
          allowNegotiation: allowNeg,
          note: sellNote.trim() || undefined,
          participantId,
        }),
    );
    setSellNote("");
  };

  const applyPreset = (multiplier: number) => {
    if (!selectedSigned) return;
    const nextLakh = Math.max(20, Math.round((selectedSigned.priceLakh * multiplier) / 5) * 5);
    setAskCrore((nextLakh / 100).toFixed(2));
  };

  const getBuyBlockReason = (listing: TransferListing): string => {
    if (!isTradeWindow) return "Auction finished";
    if (!myTeam) return "Claim a team first";
    if (myTeam.code === listing.sellerTeamCode) return "Your listing";
    if (myTeam.squad.length + (liveReservation ? 1 : 0) >= myTeam.maxSquadSize) return "Squad full";
    if (listing.isOverseas && myOverseas >= myTeam.maxOverseasPlayers) return "OS cap reached";
    if (availablePurse < listing.askingPriceLakh) return `Only ${formatMoney(availablePurse)} available after live bids`;
    return "";
  };

  return (
    <section className="trade-desk-shell" aria-label="Open player transfer & negotiation desk">
      <div className="arena-card trade-desk-header">
        <div className="trade-desk-title">
          <div className="trade-kicker">
            <ArrowLeftRight size={14} /> PLAYER TRANSFER DESK
          </div>
          <h2>{tradeMode==="swap"?"Player swaps":"Cash market"}</h2>
          <div className="trade-steps-strip" aria-label="How trading works">
            <span>1. {tradeMode==="swap"?"Choose both players":"List or make an offer"}</span>
            <span>2. {tradeMode==="swap"?"Review exact exchange":"Agree on price"}</span>
            <span>3. Both managers consent</span>
          </div>
        </div>

        <div className="trade-summary-pills">
          <div className="trade-kpi-box">
            <small>Open market · {openListings.filter(l=>l.agreement).length} awaiting confirmation</small>
            <strong>{openListings.length} Listed</strong>
          </div>
          {myTeam && (
            <>
              <div className="trade-kpi-box">
                <small>{myTeam.code} Available Purse</small>
                <strong className="green">{formatMoney(availablePurse)}</strong>
              </div>
              <div className="trade-kpi-box">
                <small>{myTeam.code} Trade Cash Flow</small>
                <strong className={(myTeam.tradeNetLakh || 0) >= 0 ? "green" : ""}>
                  {(myTeam.tradeNetLakh || 0) >= 0 ? "+" : ""}
                  {formatMoney(myTeam.tradeNetLakh || 0)}
                </strong>
              </div>
            </>
          )}
        </div>
      </div>

      {(
        <div className="trade-mode-tabs" role="tablist" aria-label="Trade mode">
          <button
            type="button"
            role="tab"
            aria-selected={tradeMode === "open"}
            className={`trade-mode-tab${tradeMode === "open" ? " active" : ""}`}
            onClick={() => setTradeMode("open")}
          >
            <Tag size={14} /> Open Cash Sale ({openListings.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tradeMode === "swap"}
            className={`trade-mode-tab${tradeMode === "swap" ? " active" : ""}`}
            onClick={() => setTradeMode("swap")}
          >
            <ArrowLeftRight size={14} /> Direct Player Swap ({pendingSwaps.length})
            {incomingSwaps.length > 0 && <span className="trade-mode-alert">{incomingSwaps.length} new</span>}
          </button>
        </div>
      )}

      {tradeMode === "open" && incomingSwaps.length > 0 && (
        <div className="arena-card trade-swap-banner">
          <span>
            <ArrowLeftRight size={14} /> You have <strong>{incomingSwaps.length}</strong> incoming direct player swap proposal(s) awaiting response.
          </span>
          <button type="button" className="secondary-button" onClick={() => setTradeMode("swap")}>
            Review Swap Requests
          </button>
        </div>
      )}

      {tradeMode === "swap" && (
        <>
          {myTeam && isTradeWindow && (
            <form className="arena-card trade-composer-card" onSubmit={handleProposeSwap}>
              <div className="trade-composer-head">
                <strong>
                  <ArrowLeftRight size={14} /> Propose Direct Player Swap ({myTeam.code})
                </strong>
                <small>Trade 1-for-1 or include a cash add-on with another manager</small>
              </div>

              {mySwappablePlayers.length === 0 || swapEligibleTeams.length === 0 ? (
                <div className="trade-empty-note">
                  {mySwappablePlayers.length === 0
                    ? "Sign at least one player in the auction before proposing a swap."
                    : "Another human-managed franchise with signed players is needed for a direct swap."}
                </div>
              ) : (
                <div className="trade-swap-grid">
                  <div className="trade-field">
                    <label htmlFor="swap-from-player">YOUR PLAYER ({myTeam.code})</label>
                    <select id="swap-from-player" value={swapFromPlayerId} onChange={(e) => setSwapFromPlayerId(e.target.value)}>
                      {mySwappablePlayers.map((p) => (
                        <option key={p.playerId} value={p.playerId}>
                          {p.playerName} · {p.role}{p.isOverseas ? " (OS)" : ""} · {formatMoney(p.priceLakh)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="trade-field">
                    <label htmlFor="swap-target-team">TARGET FRANCHISE</label>
                    <select id="swap-target-team" value={swapTargetTeamCode} onChange={(e) => setSwapTargetTeamCode(e.target.value)}>
                      {swapEligibleTeams.map((t) => (
                        <option key={t.code} value={t.code}>
                          {t.code} — {t.ownerName || t.name} ({t.squad.length} players · {formatMoney(t.purseLakh)})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="trade-field">
                    <label htmlFor="swap-to-player">THEIR PLAYER ({targetSwapTeam?.code || "—"})</label>
                    <select id="swap-to-player" value={swapToPlayerId} onChange={(e) => setSwapToPlayerId(e.target.value)}>
                      {targetSwappablePlayers.map((p) => (
                        <option key={p.playerId} value={p.playerId}>
                          {p.playerName} · {p.role}{p.isOverseas ? " (OS)" : ""} · {formatMoney(p.priceLakh)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="trade-field">
                    <label htmlFor="swap-cash-dir">CASH ADD-ON</label>
                    <div className="trade-swap-cash-row">
                      <select
                        id="swap-cash-dir"
                        value={swapCashDirection}
                        onChange={(e) => setSwapCashDirection(e.target.value as "none" | "we_add" | "they_add")}
                      >
                        <option value="none">Straight 1-for-1 Swap (₹0)</option>
                        <option value="we_add">{myTeam.code} adds cash (+₹ Cr)</option>
                        <option value="they_add">{targetSwapTeam?.code || "Target"} adds cash (+₹ Cr)</option>
                      </select>
                      {swapCashDirection !== "none" && (
                        <input
                          type="number"
                          step="0.05"
                          min="0.20"
                          max="500"
                          aria-label="Swap cash add-on in Cr"
                          value={swapCashCrore}
                          onChange={(e) => setSwapCashCrore(e.target.value)}
                        />
                      )}
                    </div>
                  </div>

                  <div className="trade-field">
                    <label htmlFor="swap-note">NOTE (OPTIONAL)</label>
                    <input
                      id="swap-note"
                      type="text"
                      maxLength={100}
                      placeholder="e.g. Salt for David + 1 Cr?"
                      value={swapNote}
                      onChange={(e) => setSwapNote(e.target.value)}
                    />
                  </div>

                  <div className="trade-submit-col">
                    <button type="submit" className="primary-cta" disabled={busy || !swapFromPlayerId || !swapToPlayerId}>
                      <ArrowLeftRight size={14} /> Review Swap Proposal
                    </button>
                  </div>
                </div>
              )}
            </form>
          )}

          <div className="trade-listings-grid">
            {pendingSwaps.length === 0 ? (
              <div className="arena-card feed-empty">
                No pending direct swap proposals yet. Pick your player and another team&apos;s player above to propose a swap!
              </div>
            ) : (
              [...pendingSwaps].sort((a,b)=>Number(b.toTeamCode===myTeam?.code)-Number(a.toTeamCode===myTeam?.code)).map((swap) => {
                const isRecipient = Boolean(myTeam && myTeam.code === swap.toTeamCode);
                const isSender = Boolean(myTeam && myTeam.code === swap.fromTeamCode);
                const fromTeam = teamLookup.get(swap.fromTeamCode);
                const toTeam = teamLookup.get(swap.toTeamCode);
                return (
                  <article key={swap.id} className="arena-card trade-listing-card">
                    <div className="trade-swap-pair">
                      <div className="trade-swap-side">
                        <div className="trade-player-head">
                          <PlayerAvatar playerName={swap.fromPlayerName} imageUrl={swap.fromPlayerImage?.url} className="trade-player-avatar" />
                          <div className="trade-player-copy">
                            <span className="trade-role-pill">{swap.fromTeamCode} offers</span>
                            <h3>{swap.fromPlayerName}</h3>
                            <p>{swap.fromPlayerRole} · {swap.fromPlayerIsOverseas ? "OS · " : ""}{formatMoney(swap.fromPlayerPriceLakh)}</p>
                          </div>
                        </div>
                      </div>
                      <div className="trade-swap-arrow" aria-hidden="true">
                        <ArrowLeftRight size={16} />
                      </div>
                      <div className="trade-swap-side">
                        <div className="trade-player-head">
                          <PlayerAvatar playerName={swap.toPlayerName} imageUrl={swap.toPlayerImage?.url} className="trade-player-avatar" />
                          <div className="trade-player-copy">
                            <span className="trade-role-pill">{swap.toTeamCode} gives</span>
                            <h3>{swap.toPlayerName}</h3>
                            <p>{swap.toPlayerRole} · {swap.toPlayerIsOverseas ? "OS · " : ""}{formatMoney(swap.toPlayerPriceLakh)}</p>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="trade-seller-row">
                      <span>
                        <TeamLogo code={swap.fromTeamCode} team={fromTeam} size="xs" rounded="circle" />
                        <strong>{swap.fromTeamCode}</strong> ({swap.fromManagerName}) →{" "}
                        <TeamLogo code={swap.toTeamCode} team={toTeam} size="xs" rounded="circle" />
                        <strong>{swap.toTeamCode}</strong> ({swap.toManagerName})
                      </span>
                      <span className="trade-neg-pill">
                        {cashDirectionText(swap.fromTeamCode,swap.toTeamCode,swap.cashDeltaLakh)}
                      </span>
                    </div>

                    {!swap.proposerConfirmed&&<p className="trade-empty-note">Legacy proposal: proposer must cancel and submit reviewed terms again.</p>}
                    {swap.note && <p className="trade-seller-note">&ldquo;{swap.note}&rdquo;</p>}

                    {isRecipient && isTradeWindow && (
                      <div className="trade-buyer-actions">
                        <button type="button" className="primary-cta" disabled={busy||!swap.proposerConfirmed} onClick={() => setSwapConfirmModal(swap)}>
                          <Check size={14} /> Review &amp; Confirm Swap
                        </button>
                        <button
                          type="button"
                          className="host-btn danger"
                          disabled={busy}
                          onClick={() =>
                            void emitWsOrRest(
                              "swap:respond",
                              { roomId: normalizedRoomId, swapId: swap.id, actorTeamCode: myTeam!.code, action: "reject", expectedRevision: swap.revision, participantId },
                              () => api.respondSwap(normalizedRoomId, swap.id, { actorTeamCode: myTeam!.code, action: "reject", expectedRevision: swap.revision, participantId }),
                            )
                          }
                        >
                          Decline
                        </button>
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
                              { roomId: normalizedRoomId, swapId: swap.id, actorTeamCode: myTeam!.code, action: "cancel", expectedRevision: swap.revision, participantId },
                              () => api.respondSwap(normalizedRoomId, swap.id, { actorTeamCode: myTeam!.code, action: "cancel", expectedRevision: swap.revision, participantId }),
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
        </>
      )}

      {tradeMode === "open" && myTeam && isTradeWindow && (
        <form className="arena-card trade-composer-card" onSubmit={handleListPlayer}>
          <div className="trade-composer-head">
            <strong>
              <Tag size={14} /> List Your Player for Open Sale ({myTeam.code})
            </strong>
            <small>{listablePlayers.length} signed player(s) available to list</small>
          </div>

          {listablePlayers.length === 0 ? (
            <div className="trade-empty-note">
              Sign players in the live auction (or cancel an existing listing) to put a player on open sale.
            </div>
          ) : (
            <div className="trade-composer-grid">
              <div className="trade-field">
                <label htmlFor="trade-player-select">PLAYER FROM {myTeam.code} SQUAD</label>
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
                      {p.playerName} · {p.role} (Paid {formatMoney(p.priceLakh)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="trade-field">
                <label htmlFor="trade-ask-crore">FAVORABLE ASKING PRICE (₹ CR)</label>
                <div className="trade-price-input-row">
                  <input
                    id="trade-ask-crore"
                    type="number"
                    step="0.05"
                    min="0.20"
                    max="500"
                    value={askCrore}
                    onChange={(e) => setAskCrore(e.target.value)}
                  />
                  <div className="trade-preset-row">
                    <button type="button" onClick={() => applyPreset(0.9)}>-10%</button>
                    <button type="button" onClick={() => applyPreset(1)}>Cost</button>
                    <button type="button" onClick={() => applyPreset(1.25)}>+25%</button>
                    <button type="button" onClick={() => applyPreset(1.5)}>+50%</button>
                  </div>
                </div>
              </div>

              <div className="trade-field">
                <label htmlFor="trade-sell-note">NOTE (OPTIONAL)</label>
                <input
                  id="trade-sell-note"
                  type="text"
                  maxLength={100}
                  placeholder="e.g. Open to offers or swaps"
                  value={sellNote}
                  onChange={(e) => setSellNote(e.target.value)}
                />
              </div>

              <div className="trade-submit-col">
                <label className="trade-check-label">
                  <input type="checkbox" checked={allowNeg} onChange={(e) => setAllowNeg(e.target.checked)} />
                  <span>Allow price negotiation</span>
                </label>
                <button type="submit" className="primary-cta" disabled={busy || !selectedSigned}>
                  <Tag size={14} /> List Open for Sale
                </button>
              </div>
            </div>
          )}
        </form>
      )}

      {tradeMode === "open" && (
      <div className="trade-listings-grid">
        {openListings.length === 0 ? (
          <div className="arena-card feed-empty">
            No players are currently listed on the open market. Any franchise with signed players can list one above!
          </div>
        ) : (
          openListings.map((listing) => {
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

            return (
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
                    {listing.auctionPriceLakh !== undefined && listing.originalPriceLakh !== listing.auctionPriceLakh && (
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

                {listing.agreement && (() => {
                  const a=listing.agreement, buyer=teamLookup.get(a.buyerTeamCode), seller=teamLookup.get(listing.sellerTeamCode);
                  const mine=myTeam?.code===a.buyerTeamCode||myTeam?.code===listing.sellerTeamCode;
                  const confirmed=isSeller?a.sellerConfirmed:a.buyerConfirmed;
                  const buyerPurse=buyer?.purseLakh??0,sellerPurse=seller?.purseLakh??0;
                  const reserved=room.currentAuction?.status==="active"&&room.currentAuction.highestTeamCode===a.buyerTeamCode?room.currentAuction.currentBidLakh:0;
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
                      <input
                        id={`edit-ask-${listing.id}`}
                        type="number"
                        step="0.05"
                        min="0.20"
                        max="500"
                        value={editAskVal}
                        onChange={(e) => setEditAskById((prev) => ({ ...prev, [listing.id]: e.target.value }))}
                      />
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={busy}
                        onClick={() => {
                          const nextLakh = parseCroreInputToLakh(editAskVal);
                          if (!nextLakh) return showToast("Enter a valid price in ₹ Cr (0.20–500.00).");
                          void emitWsOrRest(
                            "trade:update_price",
                            {
                              roomId: normalizedRoomId,
                              listingId: listing.id,
                              sellerTeamCode: myTeam!.code,
                              askingPriceLakh: nextLakh,
                              participantId,
                            },
                            () =>
                              api.updateTradePrice(normalizedRoomId, listing.id, {
                                sellerTeamCode: myTeam!.code,
                                askingPriceLakh: nextLakh,
                                participantId,
                              }),
                          );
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
                            { roomId: normalizedRoomId, listingId: listing.id, sellerTeamCode: myTeam!.code, participantId },
                            () => api.cancelTradeListing(normalizedRoomId, listing.id, { sellerTeamCode: myTeam!.code, participantId }),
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
                                    <Check size={12} /> Accept {formatMoney(offer.offerPriceLakh)}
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
                          <Handshake size={13} /> Accept Counter · {formatMoney(myOffer.counterPriceLakh)}
                        </button>
                      </div>
                    )}

                    {listing.allowNegotiation && isTradeWindow && (
                      <div className="trade-negotiate-box">
                        <span className="trade-negotiate-label">OR MAKE AN OFFER (₹ CR)</span>
                        <div className="trade-negotiate-row">
                        <input
                          type="number"
                          step="0.05"
                          min="0.20"
                          max="500"
                          aria-label={`Propose negotiated price in Cr for ${listing.playerName}`}
                          value={offerInputVal}
                          onChange={(e) => setOfferCroreById((prev) => ({ ...prev, [listing.id]: e.target.value }))}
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
                          disabled={busy}
                          onClick={() => {
                            const oLakh = parseCroreInputToLakh(offerInputVal);
                            if (!oLakh) return showToast("Enter a valid offer price in ₹ Cr.");
                            void emitWsOrRest(
                              "trade:offer",
                              {
                                roomId: normalizedRoomId,
                                listingId: listing.id,
                                buyerTeamCode: myTeam.code,
                                offerPriceLakh: oLakh,
                                note: offerNoteById[listing.id]?.trim() || undefined,
                                participantId,
                              },
                              () =>
                                api.submitTradeOffer(normalizedRoomId, listing.id, {
                                  buyerTeamCode: myTeam.code,
                                  offerPriceLakh: oLakh,
                                  note: offerNoteById[listing.id]?.trim() || undefined,
                                  participantId,
                                }),
                            );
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
            );
          })
        )}
      </div>
      )}

      {(closedListings.length > 0 || closedSwaps.length > 0) && (
        <section className="arena-card trade-history-card">
          <h3>Transfer &amp; swap history</h3>
          <div className="trade-history-list">
            {closedSwaps.map((sw) => (
              <div key={sw.id} className="trade-history-row">
                <span>
                  <b>{sw.fromPlayerName}</b> ({sw.fromTeamCode}) ↔ <b>{sw.toPlayerName}</b> ({sw.toTeamCode})
                </span>
                <strong className={sw.status === "accepted" ? "green" : ""}>
                  {sw.status === "accepted"
                    ? sw.cashDeltaLakh === 0
                      ? "Swapped · 1-for-1"
                      : `Swapped · ${cashDirectionText(sw.fromTeamCode,sw.toTeamCode,sw.cashDeltaLakh)}`
                    : sw.status === "rejected"
                      ? "Declined"
                      : "Cancelled"}
                </strong>
                <small>{sw.resolutionReason??new Date(sw.updatedAt).toLocaleString()}</small>
              </div>
            ))}
            {closedListings.map((item) => (
              <div key={item.id} className="trade-history-row">
                <span>
                  <b>{item.playerName}</b> ({item.sellerTeamCode}
                  {item.soldToTeamCode ? ` → ${item.soldToTeamCode}` : ""})
                </span>
                <strong className={item.status === "sold" ? "green" : ""}>
                  {item.status === "sold" && item.soldPriceLakh
                    ? `Completed · ${formatMoney(item.soldPriceLakh)}`
                    : "Withdrawn"}
                </strong>
              </div>
            ))}
          </div>
        </section>
      )}

      {draftReview&&myTeam&&(()=>{
        const impact=swapImpact(room,draftReview.fromTeamCode,draftReview.toTeamCode,draftReview.fromPlayerId,draftReview.toPlayerId,draftReview.cashDeltaLakh??0);
        return <TradeReviewDialog titleId="swap-draft-title" busy={busy} onClose={()=>setDraftReview(null)}>
          <h3 id="swap-draft-title">Review your swap proposal</h3>
          <p>Your submission records consent to these exact player IDs and cash terms. The other manager must independently confirm.</p>
          <div className="trade-agreement-grid"><div><small>You give</small><strong>{impact.fromPlayer?.playerName??"Unavailable"}</strong><span>{draftReview.fromTeamCode}</span></div><div><small>You receive</small><strong>{impact.toPlayer?.playerName??"Unavailable"}</strong><span>{draftReview.toTeamCode}</span></div></div>
          <p>{cashDirectionText(draftReview.fromTeamCode,draftReview.toTeamCode,draftReview.cashDeltaLakh??0)}</p>
          <p>{impact.summary}</p>{impact.error&&<p role="alert">{impact.error}</p>}
          <div className="trade-agreement-actions"><button type="button" className="primary-cta" disabled={busy||!!impact.error||!isTradeWindow} onClick={()=>{const payload=draftReview;setDraftReview(null);void emitWsOrRest("swap:propose",{roomId:normalizedRoomId,...payload},()=>api.proposeSwap(normalizedRoomId,payload));}}>Confirm and send proposal</button><button type="button" className="secondary-button" onClick={()=>setDraftReview(null)}>Back to edit</button></div>
        </TradeReviewDialog>;
      })()}
      {swapConfirmModal && myTeam && (() => {
        const sw = swapConfirmModal;
        const current=pendingSwaps.find(s=>s.id===sw.id);
        const stale=!current||current.revision!==sw.revision;
        const impact=swapImpact(room,sw.fromTeamCode,sw.toTeamCode,sw.fromPlayerId,sw.toPlayerId,sw.cashDeltaLakh);
        const fromT = teamLookup.get(sw.fromTeamCode);
        const toT = teamLookup.get(sw.toTeamCode);
        const fromPurse = fromT?.purseLakh ?? 0;
        const toPurse = toT?.purseLakh ?? 0;
        const fromNewPurse = fromPurse - sw.cashDeltaLakh;
        const toNewPurse = toPurse + sw.cashDeltaLakh;
        const acceptSwap = () => {
          if(stale||impact.error)return;
          setSwapConfirmModal(null);
          void emitWsOrRest(
            "swap:respond",
            { roomId: normalizedRoomId, swapId: sw.id, actorTeamCode: myTeam.code, action: "accept", expectedRevision: sw.revision, participantId },
            () => api.respondSwap(normalizedRoomId, sw.id, { actorTeamCode: myTeam.code, action: "accept", expectedRevision: sw.revision, participantId }),
          );
        };
        return (
          <TradeReviewDialog titleId="swap-confirm-title" busy={busy} onClose={()=>setSwapConfirmModal(null)}>
              <div className="trade-agreement-title">
                <span id="swap-confirm-title">CONFIRM DIRECT PLAYER SWAP</span>
                <strong>{sw.cashDeltaLakh === 0 ? "1-for-1 Swap" : `+${formatMoney(Math.abs(sw.cashDeltaLakh))}`}</strong>
              </div>
              <p style={{ marginTop: 8 }}>
                <strong>{sw.fromPlayerName}</strong> ({sw.fromTeamCode}) ↔ <strong>{sw.toPlayerName}</strong> ({sw.toTeamCode})
              </p>
              <div className="trade-agreement-grid" style={{ marginTop: 10 }}>
                <div>
                  <small>{sw.fromTeamCode} receives {sw.toPlayerName}</small>
                  <strong>{formatMoney(fromPurse)} → {formatMoney(fromNewPurse)}</strong>
                  <span>{sw.cashDeltaLakh > 0 ? `Pays ${formatMoney(sw.cashDeltaLakh)}` : sw.cashDeltaLakh < 0 ? `Receives ${formatMoney(Math.abs(sw.cashDeltaLakh))}` : "No cash change"}</span>
                </div>
                <div>
                  <small>{sw.toTeamCode} receives {sw.fromPlayerName}</small>
                  <strong>{formatMoney(toPurse)} → {formatMoney(toNewPurse)}</strong>
                  <span>{sw.cashDeltaLakh > 0 ? `Receives ${formatMoney(sw.cashDeltaLakh)}` : sw.cashDeltaLakh < 0 ? `Pays ${formatMoney(Math.abs(sw.cashDeltaLakh))}` : "No cash change"}</span>
                </div>
              </div>
              <p>{cashDirectionText(sw.fromTeamCode,sw.toTeamCode,sw.cashDeltaLakh)}. {impact.summary}</p>
              <p>Proposer: {sw.fromManagerName} · reviewed and confirmed. Recipient: {sw.toManagerName} · your confirmation required.</p>
              {(stale||impact.error)&&<p role="alert">{stale?"Terms changed. Close and review the current proposal.":impact.error}</p>}
              <div className="trade-agreement-actions" style={{ marginTop: 14 }}>
                <button type="button" className="primary-cta" disabled={busy||stale||!!impact.error||!sw.proposerConfirmed} onClick={acceptSwap}>
                  <Check size={14} /> {sw.cashDeltaLakh<0?`Confirm & pay ${formatMoney(-sw.cashDeltaLakh)}`:"Confirm swap"}
                </button>
                <button type="button" className="secondary-button" onClick={() => setSwapConfirmModal(null)}>
                  Cancel
                </button>
              </div>
          </TradeReviewDialog>
        );
      })()}

      {confirmModal && (() => {
        const listing = openListings.find((l) => l.id === confirmModal.listingId && l.agreement?.id === confirmModal.agreementId);
        const a = listing?.agreement;
        if (!listing || !a || !myTeam || a.priceLakh!==confirmModal.priceLakh) return <TradeReviewDialog titleId="stale-trade" busy={busy} onClose={()=>setConfirmModal(null)}><h3 id="stale-trade">Agreement changed</h3><p>Close and review the latest terms before confirming.</p><button className="secondary-button" onClick={()=>setConfirmModal(null)}>Close</button></TradeReviewDialog>;
        const seller = teamLookup.get(listing.sellerTeamCode);
        const buyer = teamLookup.get(a.buyerTeamCode);
        const buyerPurse = buyer?.purseLakh ?? 0;
        const sellerPurse = seller?.purseLakh ?? 0;
        const reserved = room.currentAuction?.status === "active" && room.currentAuction.highestTeamCode === a.buyerTeamCode ? room.currentAuction.currentBidLakh : 0;
        const submitConfirm = () => {
          const payload = { actorTeamCode: myTeam.code, action: "confirm" as const, expectedPriceLakh: a.priceLakh, expectedRevision:a.id, participantId };
          setConfirmModal(null);
          void emitWsOrRest("trade:respond", { roomId: normalizedRoomId, listingId: listing.id, offerId: a.id, ...payload }, () => api.respondTradeOffer(normalizedRoomId, listing.id, a.id, payload));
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
              <div className="trade-agreement-actions" style={{ marginTop: 14 }}>
                <button type="button" className="primary-cta" disabled={busy || buyerPurse - reserved < a.priceLakh} onClick={submitConfirm}>
                  <Check size={14} /> Confirm Final Trade ({formatMoney(a.priceLakh)})
                </button>
                <button type="button" className="secondary-button" onClick={() => setConfirmModal(null)}>
                  Cancel
                </button>
              </div>
          </TradeReviewDialog>
        );
      })()}
    </section>
  );
}
