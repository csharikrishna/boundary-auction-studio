"use client";
import {useMemo,useState} from "react";
import type {SwapProposal,TransferListing} from "../../../lib/types";
import {formatMoney} from "../../../lib/teams";
import {cashDirectionText} from "../../../lib/tradePresentation";
function historicalLabel(code:string,name?:string|null){return name&&name!==code?`${code} (${name})`:code;}
export function TradeHistoryPanel({listings,swaps}:{listings:TransferListing[];swaps:SwapProposal[]}){
 const [filter,setFilter]=useState<"all"|"cash"|"swap">("all"),[limit,setLimit]=useState(20);
 const rows=useMemo(()=>[
  ...listings.map(l=>({id:l.id,kind:"cash" as const,at:l.updatedAt,title:l.playerName,teams:l.soldToTeamCode?historicalLabel(l.sellerTeamCode,l.agreement?.sellerManagerName??l.sellerOwnerName)+" → "+historicalLabel(l.soldToTeamCode,l.agreement?.buyerManagerName):historicalLabel(l.sellerTeamCode,l.sellerOwnerName),done:l.status==="sold",status:l.status==="sold"?"Completed · "+formatMoney(l.soldPriceLakh??0):"Withdrawn",detail:l.status==="sold"&&l.soldToTeamCode?l.soldToTeamCode+" pays "+l.sellerTeamCode+" "+formatMoney(l.soldPriceLakh??0):l.resolutionReason??""})),
  ...swaps.map(s=>({id:s.id,kind:"swap" as const,at:s.updatedAt,title:s.fromPlayerName+" ↔ "+s.toPlayerName,teams:historicalLabel(s.fromTeamCode,s.fromManagerName)+" ↔ "+historicalLabel(s.toTeamCode,s.toManagerName),done:s.status==="accepted",status:s.status==="accepted"?(s.cashDeltaLakh===0?"Swapped · 1-for-1":"Swapped · cash adjustment"):s.status==="rejected"?"Declined":"Cancelled",detail:s.status==="accepted"?cashDirectionText(s.fromTeamCode,s.toTeamCode,s.cashDeltaLakh):s.resolutionReason??""}))
 ].sort((a,b)=>b.at.localeCompare(a.at)),[listings,swaps]);
 if(!rows.length)return null;
 const visible=rows.filter(r=>filter==="all"||r.kind===filter);
 return <section className="trade-history-section">
  <div className="trade-section-bar"><div className="trade-section-title"><h3>Recent history</h3><small>{visible.length} transaction{visible.length===1?"":"s"}</small></div><div className="trade-section-filters"><select aria-label="Filter trade history" value={filter} onChange={e=>{setFilter(e.target.value as typeof filter);setLimit(20);}}><option value="all">All</option><option value="cash">Cash trades</option><option value="swap">Player swaps</option></select></div></div>
  <div className="arena-card trade-history-card">
  <div className="trade-history-list">{visible.slice(0,limit).map(r=><div className="trade-history-row" key={r.id}><span><b>{r.title}</b> · {r.teams}<br/><small>{r.detail||new Date(r.at).toLocaleString()}</small></span><strong className={r.done?"green":""}>{r.status}</strong></div>)}
  {!visible.length&&<p className="trade-empty-note">No recorded transactions of this type.</p>}
  </div>{visible.length>limit&&<button type="button" className="secondary-button" onClick={()=>setLimit(n=>n+20)}>Show more ({visible.length-limit} remaining)</button>}
  </div></section>;
}
