"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Tag } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { formatMoney } from "../../lib/teams";
import { TradeHistoryPanel } from "./trading/TradeHistoryPanel";
import { CashMarket } from "./trading/CashMarket";
import { SwapMarketplace } from "./trading/SwapMarketplace";
import { listingNeedsUserAction, useTradeContext } from "./trading/useTradeContext";

export function TradeDeskPanel({ ctrl }: { ctrl: AuctionRoomController }) {
  const { room, myTeam, tradeDraftPlayerId } = ctrl;
  const { availablePurse, isTradeWindow } = useTradeContext(ctrl);
  const [tradeMode, setTradeMode] = useState<"open" | "swap">("open");
  const openTabRef = useRef<HTMLButtonElement>(null);
  const swapTabRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (tradeDraftPlayerId) setTradeMode("open");
  }, [tradeDraftPlayerId]);

  const transfers = room?.transfers || [];
  const swaps = room?.swaps || [];
  const openListings = useMemo(() => transfers.filter((t) => t.status === "open"), [transfers]);
  const closedListings = useMemo(
    () => transfers.filter((t) => t.status !== "open").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [transfers],
  );
  const pendingSwaps = useMemo(() => swaps.filter((s) => s.status === "pending"), [swaps]);
  const closedSwaps = useMemo(
    () => swaps.filter((s) => s.status !== "pending").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [swaps],
  );
  const incomingSwaps = useMemo(
    () => (myTeam ? pendingSwaps.filter((s) => s.toTeamCode === myTeam.code) : []),
    [pendingSwaps, myTeam],
  );
  const cashActionCount = useMemo(
    () => openListings.filter((l) => listingNeedsUserAction(l, myTeam?.code)).length,
    [openListings, myTeam?.code],
  );

  if (!room) return null;
  const agreementCount = openListings.filter((l) => l.agreement).length;

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next: "open" | "swap" =
        e.key === "Home" ? "open" : e.key === "End" ? "swap" : tradeMode === "open" ? "swap" : "open";
      setTradeMode(next);
      (next === "open" ? openTabRef : swapTabRef).current?.focus();
    }
  };

  return (
    <section className="trade-desk-shell" aria-label="Open player transfer & negotiation desk">
      <div className="trade-simple-intro">
        <strong>Trade players with other teams</strong>
        <span>
          Buy or sell a player for cash, or offer one of your players in a swap. Every deal is reviewed before it goes through.
        </span>
      </div>

      {!isTradeWindow && (
        <div className="arena-card trade-window-closed-banner" role="status">
          <strong>Trade window is closed</strong>
          <span>
            Trading is only open while the auction is ready or active. You can still review past deals below.
          </span>
        </div>
      )}

      <div className="arena-card trade-desk-header">
        <div className="trade-mode-tabs" role="tablist" aria-label="Trade mode" onKeyDown={handleTabKeyDown}>
          <button
            ref={openTabRef}
            id="trade-tab-open"
            type="button"
            role="tab"
            aria-selected={tradeMode === "open"}
            aria-controls="trade-panel-open"
            tabIndex={tradeMode === "open" ? 0 : -1}
            className={`trade-mode-tab${tradeMode === "open" ? " active" : ""}`}
            onClick={() => setTradeMode("open")}
          >
            <Tag size={14} /> Buy or sell ({openListings.length})
            {cashActionCount > 0 && <span className="trade-mode-alert">{cashActionCount} action</span>}
          </button>
          <button
            ref={swapTabRef}
            id="trade-tab-swap"
            type="button"
            role="tab"
            aria-selected={tradeMode === "swap"}
            aria-controls="trade-panel-swap"
            tabIndex={tradeMode === "swap" ? 0 : -1}
            className={`trade-mode-tab${tradeMode === "swap" ? " active" : ""}`}
            onClick={() => setTradeMode("swap")}
          >
            <ArrowLeftRight size={14} /> Swap players ({pendingSwaps.length})
            {incomingSwaps.length > 0 && <span className="trade-mode-alert">{incomingSwaps.length} new</span>}
          </button>
        </div>

        <div className="trade-inline-stats">
          {agreementCount > 0 && (
            <span className="trade-stat-chip">
              <small>Awaiting sign-off</small>
              <strong>{agreementCount}</strong>
            </span>
          )}
          {myTeam && (
            <>
              <span className="trade-stat-chip">
                <small>{myTeam.code} available</small>
                <strong className="green">{formatMoney(availablePurse)}</strong>
              </span>
              <span className="trade-stat-chip">
                <small>Trade net</small>
                <strong className={(myTeam.tradeNetLakh || 0) >= 0 ? "green" : ""}>
                  {(myTeam.tradeNetLakh || 0) >= 0 ? "+" : ""}
                  {formatMoney(myTeam.tradeNetLakh || 0)}
                </strong>
              </span>
            </>
          )}
        </div>
      </div>

      {tradeMode === "open" && incomingSwaps.length > 0 && (
        <div className="arena-card trade-swap-banner">
          <span>
            <ArrowLeftRight size={14} /> <strong>{incomingSwaps.length}</strong> incoming swap{" "}
            {incomingSwaps.length === 1 ? "request" : "requests"} awaiting your decision
          </span>
          <button type="button" className="secondary-button" onClick={() => setTradeMode("swap")}>
            Review Swaps
          </button>
        </div>
      )}

      {tradeMode === "swap" && cashActionCount > 0 && (
        <div className="arena-card trade-swap-banner">
          <span>
            <Tag size={14} /> <strong>{cashActionCount}</strong> cash market{" "}
            {cashActionCount === 1 ? "offer" : "offers"} awaiting your decision
          </span>
          <button type="button" className="secondary-button" onClick={() => setTradeMode("open")}>
            Review Cash Offers
          </button>
        </div>
      )}

      <div id="trade-panel-open" role="tabpanel" aria-labelledby="trade-tab-open" hidden={tradeMode !== "open"}>
        <CashMarket ctrl={ctrl} openListings={openListings} />
      </div>
      <div id="trade-panel-swap" role="tabpanel" aria-labelledby="trade-tab-swap" hidden={tradeMode !== "swap"}>
        <SwapMarketplace ctrl={ctrl} openListings={openListings} pendingSwaps={pendingSwaps} />
      </div>
      <TradeHistoryPanel listings={closedListings} swaps={closedSwaps} />
    </section>
  );
}
