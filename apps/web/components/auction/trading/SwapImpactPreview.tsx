import {formatMoney} from "../../../lib/teams";
import type {swapImpact} from "../../../lib/tradePresentation";
export function SwapImpactPreview({impact}:{impact:ReturnType<typeof swapImpact>}){
 return <section className="trade-impact" aria-label="Impact after exchange">
 <h4>After this exchange</h4><div className="trade-agreement-grid">{impact.sides.map(s=><div key={s.code}><small>{s.code} ({s.manager})</small><strong>{formatMoney(s.before)} → {formatMoney(s.after)}</strong><span>Overseas: {s.osBefore} → {s.osAfter} · Squad: {s.squadSize}</span>{s.xiRemoved&&<span>Outgoing player removed from Playing XI</span>}</div>)}</div>
 {impact.error&&<p role="alert">{impact.error}</p>}</section>;
}
