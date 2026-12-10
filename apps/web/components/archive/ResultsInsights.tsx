"use client";
import {useState} from "react";
import type {ArchiveResult} from "../../lib/api";
import {formatMoney} from "../../lib/teams";

const metrics=[{key:"depth",label:"Squad depth",max:25},{key:"balance",label:"Role balance",max:30},{key:"starXI",label:"Projected lineup",max:30},{key:"efficiency",label:"Purse discipline",max:15}] as const;
const recorded=(n:number|null)=>n===null?"Not recorded":String(n);

export function ResultsInsights({data}:{data:ArchiveResult}) {
  const ranked=data.rankings.filter(r=>r.rank>0);
  const [left,setLeft]=useState(ranked[0]?.code??"");
  const [right,setRight]=useState(ranked[1]?.code??"");
  const [showAll,setShowAll]=useState(false);
  const [sort,setSort]=useState("price");const [query,setQuery]=useState("");
  const a=ranked.find(r=>r.code===left)??ranked[0];
  const b=ranked.find(r=>r.code===right)??ranked[1];
  const analytics=data.analytics;
  const h=analytics?.highlights;
  const purchases=(analytics?.sales??[]).filter(p=>[p.name,p.currentTeam,p.originalTeam??""].some(v=>v.toLowerCase().includes(query.trim().toLowerCase()))).slice().sort((a,b)=>sort==="bids"?(b.bidCount??-1)-(a.bidCount??-1)||a.id.localeCompare(b.id):sort==="sequence"?(a.saleSequence??Infinity)-(b.saleSequence??Infinity)||a.id.localeCompare(b.id):(b.auctionPriceLakh??0)-(a.auctionPriceLakh??0)||a.id.localeCompare(b.id));
  return <div className="results-insights" id="results-insights">
    {data.result && ranked.length>=2 && <section className="arena-card archive-section results-compare">
      <span className="section-kicker">HEAD TO HEAD</span>
      <h2>Compare franchises</h2>
      <p>Recorded scores only. Select any two ranked franchises to see where points were gained or lost.</p>
      <div className="results-compare-selects">
        <label>Franchise A<select value={a?.code??""} onChange={e=>setLeft(e.target.value)}>{ranked.map(r=><option value={r.code} key={r.code}>{r.name}</option>)}</select></label>
        <label>Franchise B<select value={b?.code??""} onChange={e=>setRight(e.target.value)}>{ranked.map(r=><option value={r.code} key={r.code}>{r.name}</option>)}</select></label>
      </div>
      {a&&b&&a.code!==b.code?<><div className="results-compare-total"><strong>{a.code} · {a.score.toFixed(1)}</strong><span>vs</span><strong>{b.code} · {b.score.toFixed(1)}</strong></div>
        {metrics.map(m=><div className="results-compare-metric" key={m.key}><span>{m.label} / {m.max}</span><div><strong>{a.breakdown?.[m.key]??"—"}</strong>{a.breakdown?<meter min={0} max={m.max} value={a.breakdown[m.key]} aria-label={a.code+" "+m.label}/>:<span>Not recorded</span>}{b.breakdown?<meter min={0} max={m.max} value={b.breakdown[m.key]} aria-label={b.code+" "+m.label}/>:<span>Not recorded</span>}<strong>{b.breakdown?.[m.key]??"—"}</strong></div></div>)}
        <p>{a.score===b.score?"Equal recorded scores.":(a.score>b.score?a.code:b.code)+" leads by "+Math.abs(a.score-b.score).toFixed(1)+" points."}</p></>:<p>Choose two different franchises.</p>}
    </section>}
    {analytics&&h&&<section className="arena-card archive-section">
      <span className="section-kicker">AUCTION RECAP · OBSERVED DATA</span><h2>Market highlights</h2>
      <div className="results-recap-grid">
        {[["Sold",recorded(analytics.soldCount)],["Unsold",recorded(analytics.unsoldCount)],["Not reached",recorded(analytics.remainingCount)],["Total bids",recorded(analytics.totalBids)],["Known auction spend",formatMoney(analytics.knownAuctionSpendLakh)],["Completed trades",String(analytics.cashTrades+analytics.swaps)]].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}
      </div>
      {analytics.missingSales>0&&<p className="championship-context">{analytics.missingSales} player records lack original auction price or buyer. Market figures use known records only.</p>}
      <div className="results-recap-grid">
        {h.highest.length>0&&<div><small>Highest recorded sale</small><strong>{h.highest.map(p=>p.name).join(" · ")}</strong><span>{formatMoney(h.highest[0].auctionPriceLakh!)}</span></div>}
        {h.bargains.length>0&&<div><small>Lowest recorded base-price markup</small><strong>{h.bargains.map(p=>p.name).join(" · ")}</strong><span>{h.lowestMarkup?.toFixed(2)}× · price only, not player quality</span></div>}
        {!!h.contested?.length&&<div><small>Most contested recorded sale</small><strong>{h.contested.slice(0,3).map(p=>p.name).join(" · ")}{h.contested.length>3?` +${h.contested.length-3} tied`:""}</strong><span>{h.maxSaleBids} bids</span></div>}
        {!!h.topSpenders?.length&&<div><small>Highest recorded auction spend</small><strong>{h.topSpenders.join(" · ")}</strong><span>{formatMoney(h.highestSpend??0)}</span></div>}
        {h.mostActive.length>0&&<div><small>Most recorded franchise bids</small><strong>{h.mostActive.join(" · ")}</strong><span>{h.maxBids} bids</span></div>}
        {h.mostTrades.length>0&&<div><small>Most recorded trade involvements</small><strong>{h.mostTrades.join(" · ")}</strong><span>{h.maxTrades} completed transactions</span></div>}
      </div>
      <h3>Franchise finances</h3><p className="championship-context">Original auction spend is separate from net spending after trades.</p>
      <div className="results-spend-chart" aria-label="Budget utilization by franchise">{analytics.teams.filter(t=>t.budgetUsedPct!==null).map(t=><div key={t.code}><strong>{t.code}</strong><meter min={0} max={100} value={Math.min(100,Math.max(0,t.budgetUsedPct!))} aria-label={t.name+" budget utilization"}/><span>{t.budgetUsedPct}%</span></div>)}</div>
      <div className="results-table-scroll"><table><thead><tr><th>Team</th><th>Known auction spend</th><th>Net spend</th><th>Remaining</th><th>Budget used</th></tr></thead><tbody>{analytics.teams.map(t=><tr key={t.code}><th scope="row">{t.code}</th><td>{formatMoney(t.knownAuctionSpendLakh)}</td><td>{formatMoney(t.netSpentLakh)}</td><td>{formatMoney(t.remainingLakh)}</td><td>{t.budgetUsedPct===null?"—":t.budgetUsedPct+"%"}</td></tr>)}</tbody></table></div>
      {!!analytics.roles?.length&&<><h3>Original auction spend by role</h3><div className="results-spend-chart" aria-label="Original spend by player role">{analytics.roles.map(r=><div key={r.role}><strong>{r.role.toUpperCase()}</strong><meter min={0} max={Math.max(1,analytics.knownAuctionSpendLakh)} value={r.spendLakh} aria-label={r.role+" spend"}/><span>{formatMoney(r.spendLakh)}</span></div>)}</div></>}
      <h3>Recorded auction purchases</h3>
      <div className="results-compare-selects"><label>Find player or franchise<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setShowAll(false);}}/></label><label>Sort purchases<select value={sort} onChange={e=>{setSort(e.target.value);setShowAll(false);}}><option value="price">Highest price</option><option value="bids">Most bids</option><option value="sequence">Sale sequence</option></select></label></div>
      {purchases.length?<><div className="results-table-scroll"><table><thead><tr><th>Player</th><th>Original buyer</th><th>Final owner</th><th>Auction price</th><th>Bids</th><th>Sale #</th></tr></thead><tbody>{purchases.slice(0,showAll?purchases.length:10).map(p=><tr key={p.id}><th scope="row">{p.name}</th><td>{p.originalTeam}</td><td>{p.currentTeam}</td><td>{formatMoney(p.auctionPriceLakh!)}</td><td>{recorded(p.bidCount)}</td><td>{recorded(p.saleSequence??null)}</td></tr>)}</tbody></table></div>{purchases.length>10&&<button type="button" className="secondary-button" onClick={()=>setShowAll(v=>!v)}>{showAll?"Show top 10":"Show all recorded purchases"}</button>}</>:<p>{query?"No matching recorded sales.":"No sales with complete original provenance."}</p>}
    </section>}
  </div>;
}
