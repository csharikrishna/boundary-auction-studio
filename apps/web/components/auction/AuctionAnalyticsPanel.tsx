"use client";
import {useMemo,useState} from "react";
import type {AuctionRoomController} from "../../hooks/useAuctionRoom";
import {buildAuctionAnalytics} from "../../lib/auctionAnalytics";
import {formatMoney,getTeamMeta} from "../../lib/teams";
import type {RoomState} from "../../lib/types";
export function AuctionAnalyticsPanel({ctrl}:{ctrl:AuctionRoomController}){
 return ctrl.room?<AuctionAnalytics room={ctrl.room}/>:null;
}
function Bars({rows,format= formatMoney}:{rows:{label:string;value:number;color?:string}[];format?:(n:number)=>string}){
 const max=Math.max(1,...rows.map(r=>Math.abs(r.value)));
 return <div className="analytics-bars">{rows.map((r,i)=><div className="analytics-bar-row" key={i}><span title={r.label}>{r.label}</span><div className="analytics-track"><div style={{width:`${Math.abs(r.value)/max*100}%`,background:r.color||"var(--accent)"}}/></div><strong>{format(r.value)}</strong></div>)}</div>;
}
export function AuctionAnalytics({room}:{room:RoomState}){
 const a=useMemo(()=>buildAuctionAnalytics(room),[room]);
 const [limit,setLimit]=useState(10),[selected,setSelected]=useState("all"),[metric,setMetric]=useState<"auctionSpend"|"net"|"purse"|"bids"|"count">("auctionSpend");
 const visible=a.sorted.filter(p=>selected==="all"||p.originalTeam===selected);
 const top=[...a.teams].sort((x,y)=>y.auctionSpend-x.auctionSpend)[0];
 const label=(code:string)=>{const t=a.teams.find(t=>t.code===code);return t?.manager?`${code} (${t.manager})`:code;};
 const money=(n:number|null)=>n===null?"—":formatMoney(n);
 const maxTrend=Math.max(1,...a.trend.map(p=>p.auctionPrice));
 const points=a.trend.map((p,i)=>`${12+i*576/Math.max(1,a.trend.length-1)},${142-p.auctionPrice/maxTrend*120}`).join(" ");
 return <section className="auction-analytics">
   <header className="arena-card analytics-section"><span className="section-kicker">LIVE AUCTION INTELLIGENCE · OBSERVED DATA</span><h2>Auction analytics</h2><p>Auction sale prices are separate from transfers. Franchise balances include net trade cash flow. Figures update from the authoritative room state.</p>
   {a.missing>0&&<p role="status">{a.missing} legacy player record(s) have no verified original auction price and are excluded from auction-price metrics.</p>}
   <div className="analytics-kpis"><div><small>Highest auction sale</small><strong>{a.sorted[0]?formatMoney(a.sorted[0].auctionPrice):"—"}</strong><span>{a.sorted[0]?.name??"No sales"}</span></div><div><small>Highest auction spender</small><strong>{top&&top.auctionSpend>0?label(top.code):"—"}</strong><span>{top?formatMoney(top.auctionSpend):"—"}</span></div><div><small>Observed auction spending</small><strong>{formatMoney(a.auctionSpend)}</strong><span>{a.known.length} priced sales</span></div><div><small>Bids / started lot</small><strong>{a.avgBids===null?"—":a.avgBids.toFixed(1)}</strong><span>{a.total} total bids (includes active lot)</span></div></div></header>
   <div className="analytics-grid">
   <article className="arena-card analytics-section"><h3>Franchise comparison</h3><div className="analytics-controls"><label>Metric <select value={metric} onChange={e=>setMetric(e.target.value as typeof metric)}><option value="auctionSpend">Original auction spend</option><option value="net">Net spend incl. trades</option><option value="purse">Remaining purse</option><option value="bids">Bidding activity</option><option value="count">Current squad size</option></select></label></div><Bars rows={[...a.teams].sort((x,y)=>y[metric]-x[metric]).map(t=>({label:label(t.code),value:t[metric],color:getTeamMeta(t.code,room.teams.find(x=>x.code===t.code)).color}))} format={metric==="bids"||metric==="count"?n=>String(n):formatMoney}/>{metric==="bids"&&!a.completeBidCounts&&<p>Legacy room: only recent retained bid events, not all-time franchise activity.</p>}</article>
   <article className="arena-card analytics-section"><h3>Top auction purchases</h3><div className="analytics-controls"><label>Franchise <select value={selected} onChange={e=>setSelected(e.target.value)}><option value="all">All franchises</option>{a.teams.map(t=><option key={t.code} value={t.code}>{label(t.code)}</option>)}</select></label><label>Show <select value={limit} onChange={e=>setLimit(Number(e.target.value))}><option value={10}>Top 10</option><option value={20}>Top 20</option></select></label></div><Bars rows={visible.slice(0,limit).map(p=>({label:p.name,value:p.auctionPrice}))}/>{!visible.length&&<p>No matching auction purchases yet.</p>}</article>
   <article className="arena-card analytics-section"><h3>Role-wise auction spending</h3><Bars rows={a.roles.map(([label,value])=>({label,value}))}/></article>
   <article className="arena-card analytics-section"><h3>Most contested players</h3><Bars rows={a.mostContested.slice(0,10).map(p=>({label:p.name,value:p.bids}))} format={n=>String(n)+" bids"}/></article>
   <article className="arena-card analytics-section"><h3>Auction sale-price trend</h3><p>Known sold lots in catalogue order; excludes trades and unsold lots.</p>{a.trend.length?<svg viewBox="0 0 600 155" className="analytics-trend" role="img" aria-label="Auction sale price by catalogue order"><path d="M12 22V142H588" stroke="var(--border-strong)" fill="none"/><polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round"/>{a.trend.map((p,i)=><circle key={p.id} cx={12+i*576/Math.max(1,a.trend.length-1)} cy={142-p.auctionPrice/maxTrend*120} r="2.5" fill="var(--accent)"><title>{p.name}: {formatMoney(p.auctionPrice)}</title></circle>)}</svg>:<p>No sales yet.</p>}</article>
   <article className="arena-card analytics-section"><h3>Lowest markup over base price</h3><p>Price-only value proxy, not a cricket performance rating.</p><div className="analytics-table-wrap"><table><thead><tr><th>Player</th><th>Base</th><th>Sale</th><th>Multiple</th></tr></thead><tbody>{a.bestValue.slice(0,10).map(p=><tr key={p.id}><td>{p.name}</td><td>{formatMoney(p.base)}</td><td>{formatMoney(p.auctionPrice)}</td><td>{(p.auctionPrice/p.base).toFixed(2)}×</td></tr>)}</tbody></table></div></article>
   </div>
   <article className="arena-card analytics-section"><h3>Franchise financial breakdown</h3><p>Auction figures use original winning franchise; current squads and net spend reflect completed transfers.</p><div className="analytics-table-wrap"><table><thead><tr>{["Franchise","Auction buys","Auction spend","Avg. price","Highest","Lowest","Current squad","Trade net","Net spent","Purse left","Budget used"].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{a.teams.map(t=><tr key={t.code}><td>{label(t.code)}</td><td>{t.auctionCount}</td><td>{money(t.auctionSpend)}</td><td>{money(t.average)}</td><td>{money(t.highest)}</td><td>{money(t.lowest)}</td><td>{t.count}</td><td>{(t.tradeNet>=0?"+":"")+formatMoney(t.tradeNet)}</td><td>{money(t.net)}</td><td>{money(t.purse)}</td><td>{room.settings.startingPurseLakh?((t.net/room.settings.startingPurseLakh)*100).toFixed(1)+"%":"—"}</td></tr>)}</tbody></table></div><p>{a.tradeCount} completed transactions · {a.cashTradeCount} cash sales · {a.swapCount} swaps ({a.straightSwapCount} straight) · Total cash exchanged {formatMoney(a.tradeVolume)} (swap compensation {formatMoney(a.swapCashVolume)}).</p></article>
 </section>;
}
