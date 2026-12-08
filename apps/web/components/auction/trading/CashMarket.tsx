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
import {ListingComposer} from "./ListingComposer";
import {CashListingCard} from "./CashListingCard";
export function CashMarket({ctrl,openListings}:{ctrl:AuctionRoomController;openListings:TransferListing[]}){
 const [filter,setFilter]=useState<"all"|"mine"|"action">("all");
 const [query,setQuery]=useState("");
 const code=ctrl.myTeam?.code;
 const needsAction=(l:TransferListing)=>!!code&&(l.agreement?l.sellerTeamCode===code&&!l.agreement.sellerConfirmed||l.agreement.buyerTeamCode===code&&!l.agreement.buyerConfirmed:l.sellerTeamCode===code&&l.offers.some(o=>o.status==="pending")||l.offers.some(o=>o.buyerTeamCode===code&&o.status==="countered"));
 const visible=openListings.filter(l=>(filter==="all"||filter==="mine"&&l.sellerTeamCode===code||filter==="action"&&needsAction(l))&&(`${l.playerName} ${l.sellerTeamCode} ${l.role}`.toLowerCase().includes(query.trim().toLowerCase()))).sort((a,b)=>Number(needsAction(b))-Number(needsAction(a))||b.updatedAt.localeCompare(a.updatedAt));
 return <><ListingComposer ctrl={ctrl} openListings={openListings}/>
 <div className="arena-card trade-market-toolbar"><div><h3>Market listings</h3><small>{visible.length} of {openListings.length} players · {openListings.filter(needsAction).length} require your response</small></div><label>Search <input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Player, team or role"/></label><label>Show <select value={filter} onChange={e=>setFilter(e.target.value as typeof filter)}><option value="all">All listings</option><option value="mine" disabled={!code}>My listings</option><option value="action" disabled={!code}>Action required</option></select></label></div>
 <div className="trade-listings-grid">{visible.length?visible.map(l=><CashListingCard key={l.id} listing={l} ctrl={ctrl}/>):<div className="arena-card feed-empty">{openListings.length?"No listings match your filters.":"No players listed yet."}</div>}</div></>;
}
