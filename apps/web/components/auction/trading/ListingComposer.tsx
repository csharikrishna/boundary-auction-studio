"use client";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, Check, Edit3, Gavel, Handshake, Tag, X } from "lucide-react";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import { api } from "../../../lib/api";
import { parseCroreInputToLakh } from "../../../lib/squadUtils";
import { formatMoney, getTeamMeta } from "../../../lib/teams";
import type { SwapProposal, TransferListing } from "../../../lib/types";
import { TradeReviewDialog } from "./TradeReviewDialog";
import { swapImpact,cashDirectionText } from "../../../lib/tradePresentation";
import { PlayerAvatar } from "../PlayerAvatar";
import { TeamLogo } from "../TeamLogo";
import { useTradeContext } from "./useTradeContext";
export function ListingComposer({ctrl,openListings}:{ctrl:AuctionRoomController;openListings:TransferListing[]}){
const {room,normalizedRoomId,participantId,myTeam,busy,emitWsOrRest,showToast,teamLookup,tradeDraftPlayerId,setTradeDraftPlayerId}=ctrl;
const {isTradeWindow,liveReservation,availablePurse,myOverseas}=useTradeContext(ctrl);
  const [selectedPlayerId, setSelectedPlayerId] = useState("");
  const [askCrore, setAskCrore] = useState("");
  const [allowNeg, setAllowNeg] = useState(true);
  const [sellNote, setSellNote] = useState("");

  const openPlayerIds=useMemo(()=>new Set(openListings.map(l=>l.playerId)),[openListings]);
  const listablePlayers=useMemo(()=>(myTeam?.squad??[]).filter(p=>!openPlayerIds.has(p.playerId)),[myTeam?.squad,openPlayerIds]);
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

  const selectedSigned=listablePlayers.find(p=>p.playerId===selectedPlayerId)??null;
  const handleListPlayer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myTeam || !selectedSigned) return;
    const priceLakh = parseCroreInputToLakh(askCrore);
    if (!priceLakh) {
      showToast("Enter a valid asking price between 0.20 Cr (₹20 L) and 500.00 Cr.");
      return;
    }
    if(await emitWsOrRest(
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
    ))setSellNote("");
  };

  const applyPreset = (multiplier: number) => {
    if (!selectedSigned) return;
    const nextLakh = Math.max(20, Math.round((selectedSigned.priceLakh * multiplier) / 5) * 5);
    setAskCrore((nextLakh / 100).toFixed(2));
  };


 return <>      {myTeam && isTradeWindow && (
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
                <label htmlFor="trade-ask-crore">ASKING PRICE (₹ CR)</label>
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
                  <Tag size={14} /> Publish listing
                </button>
              </div>
            </div>
          )}
        </form>
      )}

</>;
}
