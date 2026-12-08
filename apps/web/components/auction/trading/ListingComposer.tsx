"use client";
import { useEffect, useMemo, useState } from "react";
import { Tag } from "lucide-react";
import type { AuctionRoomController } from "../../../hooks/useAuctionRoom";
import { api } from "../../../lib/api";
import { parseCroreInputToLakh } from "../../../lib/squadUtils";
import { formatMoney } from "../../../lib/teams";
import type { TransferListing } from "../../../lib/types";
import {TradeReviewDialog} from "./TradeReviewDialog";
import { useTradeContext } from "./useTradeContext";
export function ListingComposer({ctrl,openListings}:{ctrl:AuctionRoomController;openListings:TransferListing[]}){
const {normalizedRoomId,participantId,myTeam,busy,emitWsOrRest,showToast,tradeDraftPlayerId,setTradeDraftPlayerId}=ctrl;
const {isTradeWindow}=useTradeContext(ctrl);
  const [selectedPlayerId, setSelectedPlayerId] = useState("");
  const [askCrore, setAskCrore] = useState("");
  const [allowNeg, setAllowNeg] = useState(true);
  const [sellNote, setSellNote] = useState("");
  const [review,setReview]=useState<Parameters<typeof api.listTradePlayer>[1]|null>(null);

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
    setReview({sellerTeamCode:myTeam.code,playerId:selectedSigned.playerId,askingPriceLakh:priceLakh,allowNegotiation:allowNeg,note:sellNote.trim()||undefined,participantId});
  };
  const reviewedPlayer=review&&myTeam?.code===review.sellerTeamCode?listablePlayers.find(p=>p.playerId===review.playerId):undefined;
  const publish=async()=>{
    if(!review||!reviewedPlayer||!isTradeWindow||busy)return;
    if(await emitWsOrRest("trade:list",{roomId:normalizedRoomId,...review},()=>api.listTradePlayer(normalizedRoomId,review))){setReview(null);setSellNote("");}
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
                    step="0.01"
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
                  <Tag size={14} /> Review listing
                </button>
              </div>
            </div>
          )}
        </form>
      )}

{review&&<TradeReviewDialog titleId="listing-review-title" busy={busy} onClose={()=>setReview(null)}>
 <h3 id="listing-review-title">Review sale listing</h3><p>{reviewedPlayer?.playerName??"Player no longer available"} · {review.sellerTeamCode}</p>
 <div className="trade-agreement-grid"><div><small>Original auction price</small><strong>{reviewedPlayer?.auctionPriceLakh===undefined?"Not recorded":formatMoney(reviewedPlayer.auctionPriceLakh)}</strong></div><div><small>Asking price</small><strong>{formatMoney(review.askingPriceLakh)}</strong></div></div>
 <p>{review.allowNegotiation?"Offers and counteroffers enabled.":"Fixed price only."} Publishing does not transfer the player or change any purse.</p>
 {(!reviewedPlayer||!isTradeWindow)&&<p role="alert">Listing is no longer valid. Return and select a player.</p>}
 <div className="trade-agreement-actions"><button className="primary-cta" type="button" disabled={busy||!reviewedPlayer||!isTradeWindow} onClick={()=>void publish()}>Publish listing · {formatMoney(review.askingPriceLakh)}</button><button type="button" className="secondary-button" disabled={busy} onClick={()=>setReview(null)}>Back to edit</button></div>
 </TradeReviewDialog>}
 </>;
}
