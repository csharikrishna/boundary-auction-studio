"use client";
import {useEffect,useMemo,useState} from "react";
import {ArrowLeftRight,Tag} from "lucide-react";
import type {AuctionRoomController} from "../../hooks/useAuctionRoom";
import {formatMoney} from "../../lib/teams";
import {TradeHistoryPanel} from "./trading/TradeHistoryPanel";
import {CashMarket} from "./trading/CashMarket";
import {SwapMarketplace} from "./trading/SwapMarketplace";
import {useTradeContext} from "./trading/useTradeContext";
export function TradeDeskPanel({ctrl}:{ctrl:AuctionRoomController}){
 const {room,myTeam,tradeDraftPlayerId}=ctrl;
 const {availablePurse}=useTradeContext(ctrl);
 const [tradeMode,setTradeMode]=useState<"open"|"swap">("open");
 useEffect(()=>{if(tradeDraftPlayerId)setTradeMode("open");},[tradeDraftPlayerId]);
   const transfers = room?.transfers || [];
  const swaps = room?.swaps || [];
  const openListings = useMemo(() => transfers.filter((t) => t.status === "open"), [transfers]);
  const closedListings = useMemo(() => transfers.filter((t) => t.status !== "open").sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)), [transfers]);
  const pendingSwaps = useMemo(() => swaps.filter((s) => s.status === "pending"), [swaps]);
  const closedSwaps = useMemo(() => swaps.filter((s) => s.status !== "pending").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [swaps]);
  const incomingSwaps = useMemo(() => (myTeam ? pendingSwaps.filter((s) => s.toTeamCode === myTeam.code) : []), [pendingSwaps, myTeam]);


 if(!room)return null;
   const agreementCount = openListings.filter((l) => l.agreement).length;
   return (
    <section className="trade-desk-shell" aria-label="Open player transfer & negotiation desk">
      <div className="arena-card trade-desk-header">
        <div className="trade-mode-tabs" role="tablist" aria-label="Trade mode">
          <button
            type="button"
            role="tab"
            aria-selected={tradeMode === "open"}
            className={`trade-mode-tab${tradeMode === "open" ? " active" : ""}`}
            onClick={() => setTradeMode("open")}
          >
            <Tag size={14} /> Cash Market ({openListings.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tradeMode === "swap"}
            className={`trade-mode-tab${tradeMode === "swap" ? " active" : ""}`}
            onClick={() => setTradeMode("swap")}
          >
            <ArrowLeftRight size={14} /> Player Swaps ({pendingSwaps.length})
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
            <ArrowLeftRight size={14} /> <strong>{incomingSwaps.length}</strong> incoming swap request(s) awaiting your response
          </span>
          <button type="button" className="secondary-button" onClick={() => setTradeMode("swap")}>
            Review Swaps
          </button>
        </div>
      )}


 <div hidden={tradeMode!=="open"}><CashMarket ctrl={ctrl} openListings={openListings}/></div>
 <div hidden={tradeMode!=="swap"}><SwapMarketplace ctrl={ctrl} openListings={openListings} pendingSwaps={pendingSwaps}/></div>
 <TradeHistoryPanel listings={closedListings} swaps={closedSwaps}/>
 </section>);
}
