/** Pure, domain-neutral auction policy. Integer currency units; no asset quality scores. */
export type Opportunity = { id:string; category:string; minimum:number; scarceSlot:boolean };
export type Policy = { patience:number; discipline:number; selectivity:number };
export type Bidder = { id:string; budget:number; slots:number; scarceSlots:number; holdings:number; target:number; needs:Readonly<Record<string,number>>; policy:Policy };
export type Observation = {
  seed:number; lot:Opportunity; bid:number; bidCount:number; leader:string|null;
  openedAt:number; deadline:number; now:number;
  future:readonly Opportunity[]; market:Readonly<Record<string,readonly number[]>>;
  bidders:readonly Bidder[];
};
export type Decision = { kind:"bid"; bidder:string; amount:number } | {kind:"wait"; at:number} | {kind:"withdraw"};

/** Keyed variation avoids mutable random streams that would need rollback. */
export function sample(seed:number,key:string):number {
  let h=(seed^0x811c9dc5)>>>0;
  for(let i=0;i<key.length;i++)h=Math.imul(h^key.charCodeAt(i),0x01000193)>>>0;
  h^=h>>>16;h=Math.imul(h,0x7feb352d);h^=h>>>15;h=Math.imul(h,0x846ca68b);h^=h>>>16;
  return (h>>>0)/4294967296;
}
export function createPolicy(seed:number,id:string):Policy {
  const discipline=.2+.6*sample(seed,id+":discipline");
  return {discipline,patience:Math.min(.9,.15+.55*discipline+.2*sample(seed,id+":pace")),selectivity:.2+.6*sample(seed,id+":selectivity")};
}
function median(values:readonly number[]):number|undefined {
  const xs=values.filter(x=>Number.isFinite(x)&&x>0).sort((a,b)=>a-b);
  if(!xs.length)return undefined;
  const m=Math.floor(xs.length/2);
  return xs.length%2?xs[m]:(xs[m-1]+xs[m])/2;
}
/** Reserve actual visible minimum prices for distinct future assets. */
export function reserveForFuture(b:Bidder,lot:Opportunity,future:readonly Opportunity[]):{amount:number;count:number} {
  const wanted=Math.max(0,Math.min(b.slots-1,b.target-b.holdings-1));
  const remaining={...b.needs};remaining[lot.category]=Math.max(0,(remaining[lot.category]||0)-1);
  let scarce=b.scarceSlots-Number(lot.scarceSlot),amount=0,count=0;
  const chosen=new Set<string>();
  const take=(p:Opportunity)=>{
    if(count>=wanted||chosen.has(p.id)||(p.scarceSlot&&scarce<=0))return;
    chosen.add(p.id);count++;amount+=p.minimum;if(p.scarceSlot)scarce--;
    remaining[p.category]=Math.max(0,(remaining[p.category]||0)-1);
  };
  for(const p of future){if((remaining[p.category]||0)>0)take(p);}
  for(const p of future){if(count>=wanted)break;take(p);}
  return {amount,count};
}
export function willingness(b:Bidder,o:Observation,sortedFuture:readonly Opportunity[],marketMedian:number|undefined):number {
  if(b.id===o.leader||b.slots<=0||b.budget<o.bid||(o.lot.scarceSlot&&b.scarceSlots<=0))return 0;
  const reserve=reserveForFuture(b,o.lot,sortedFuture);
  const ceiling=b.budget-reserve.amount;
  if(ceiling<o.lot.minimum)return 0;
  const needed=Math.max(0,b.needs[o.lot.category]||0);
  const remainingSupply=sortedFuture.filter(p=>p.category===o.lot.category&&(!p.scarceSlot||b.scarceSlots>Number(o.lot.scarceSlot))).length;
  const slots=Math.max(1,Math.min(b.slots,b.target-b.holdings,sortedFuture.length+1));
  const perSlot=b.budget/slots;
  // Observed closing prices are market evidence, NOT cricket quality.
  const market=Math.max(o.lot.minimum,marketMedian??o.lot.minimum);
  const urgent=needed>0&&remainingSupply<needed;
  const premium=urgent?1.35:needed>0?1.0:(.78-.45*b.policy.selectivity);
  const spending=perSlot*premium*(1.2-.4*b.policy.discipline);
  const cap=Math.max(o.lot.minimum,Math.min(Math.max(market,spending),perSlot*(urgent?1.7:1.25)));
  if(b.holdings>=b.target&&needed===0)return 0;
  return Math.max(0,Math.floor(Math.min(ceiling,cap)));
}
export function decide(o:Observation):Decision {
  if(!Number.isFinite(o.bid)||o.bid<=0||o.now>=o.deadline)return {kind:"withdraw"};
  const future=o.future.filter(p=>p.id!==o.lot.id&&Number.isFinite(p.minimum)&&p.minimum>0).sort((a,b)=>a.minimum-b.minimum||a.id.localeCompare(b.id));
  const market=median(o.market[o.lot.category]||[]);
  let chosen:{id:string;at:number}|undefined;
  const duration=Math.max(1,o.deadline-o.openedAt);
  for(const b of o.bidders){
    const max=willingness(b,o,future,market);
    if(max<o.bid)continue;
    const noise=sample(o.seed,b.id+":"+o.lot.id+":"+o.bidCount);
    const headroom=Math.min(1,(max-o.bid)/Math.max(1,max));
    const fraction=Math.max(.08,Math.min(.78,.12+.52*b.policy.patience+.2*noise-.22*headroom));
    const at=o.openedAt+Math.min(Math.max(0,duration-350),Math.max(250,Math.round(duration*fraction)));
    if(!chosen||at<chosen.at||(at===chosen.at&&b.id<chosen.id))chosen={id:b.id,at};
  }
  if(!chosen)return {kind:"withdraw"};
  if(chosen.at>o.now)return {kind:"wait",at:chosen.at};
  return {kind:"bid",bidder:chosen.id,amount:o.bid};
}
