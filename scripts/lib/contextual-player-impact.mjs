/**
 * Experimental offline, catalogue-independent T20 impact model.
 * Not a calibrated win probability or a production evidence provider.
 * Context is observed before each delivery; the outcome is never a winner bonus.
 */
const credited = new Set(["bowled","caught","caught and bowled","lbw","stumped","hit wicket"]);
const nonDismissal = new Set(["retired hurt","retired not out","obstructing the field"]); // latter excluded from striker attribution
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const clamp = (x,lo,hi) => Math.max(lo, Math.min(hi,x));
const day = 86400000;
function validDate(x) {
  if (typeof x !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const t = Date.parse(x);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0,10) === x;
}
function count(x) {
  if (!Number.isSafeInteger(x) || x < 0) throw new Error("Invalid delivery count");
  return x;
}
function positive(x) { return Number.isFinite(x) && x > 0; }
function isText(x) { return typeof x === "string" && x.trim().length > 0; }

export const DEFAULT_IMPACT_POLICY = Object.freeze({
  version:"context-impact-experiment-v1",
  minCellEvents:300, eraYears:3, wicketRunValue:8,
  pressureMultiplier:1.5, residualCap:4, matchCap:5,
  priorMatches:15, priorEvents:120, temperature:1.5,
  allRounderBatWeight:0.5,
});

function validatePolicy(p) {
  if (!isText(p.version) || !Number.isSafeInteger(p.minCellEvents) || p.minCellEvents < 2 ||
      !Number.isSafeInteger(p.eraYears) || p.eraYears < 1 ||
      ![p.wicketRunValue,p.residualCap,p.matchCap,p.priorMatches,p.priorEvents,p.temperature].every(positive) ||
      !Number.isFinite(p.pressureMultiplier) || p.pressureMultiplier < 1 || p.pressureMultiplier > 3 ||
      !Number.isFinite(p.allRounderBatWeight) || p.allRounderBatWeight <= 0 || p.allRounderBatWeight >= 1)
    throw new Error("Invalid impact policy");
}

/** Only standard men's 20-over innings. Exclude altered targets, super overs and
 * matches with incomplete/ambiguous conditions. Match ID must come from source. */
export function* cricsheetImpactEvents(match, matchId) {
  if (!isText(matchId)) throw new Error("Missing source match ID");
  const info=match?.info;
  const date=info?.dates?.[0];
  const innings=(match?.innings??[]).filter(i=>!i.super_over);
  const competition=info?.team_type==="international" ? "T20I" : info?.event?.name?.trim().replace(/\s+/g," ");
  if (!validDate(date) || !isText(competition) || info.gender!=="male" ||
      info.match_type!=="T20" || info.overs!==20 || info.balls_per_over!==6 ||
      innings.length!==2 || info.outcome?.method || info.outcome?.result==="no result") return;
  const target=innings[1]?.target;
  if (!target || target.overs!==20 || !Number.isSafeInteger(target.runs) || target.runs<=0) return;
  const firstRuns=(innings[0].overs??[]).flatMap(o=>o.deliveries??[]).reduce((s,d)=>s+count(d.runs?.total),0);
  // Penalty runs or revised targets not represented by ordinary deliveries need a separate policy.
  if (target.runs!==firstRuns+1 || innings.some(i=>i.penalty_runs)) return;
  const people=info.registry?.people??{};
  const season=Number(date.slice(0,4));
  for (let i=0;i<2;i++) {
    let balls=0, score=0, wickets=0, sequence=0;
    for (const over of innings[i].overs??[]) for (const d of over.deliveries??[]) {
      if (balls>=120 || wickets>=10 || (i===1&&score>=target.runs)) throw new Error("Delivery after innings completion "+matchId);
      const phase=balls<36?"powerplay":balls<90?"middle":"death";
      const needed=i===1?Math.max(0,target.runs-score):0;
      // Pressure proxy, NOT win probability: late chase asking above its initial pace.
      const pressure=i===1&&phase==="death"&&needed*120>target.runs*(120-balls)?"high":"normal";
      const common={matchId,date,season,competition,innings:i+1,phase,pressure};
      const extras=d.extras??{};
      const wide=count(extras.wides??0), noBall=count(extras.noballs??0);
      const total=count(d.runs?.total), batterRuns=count(d.runs?.batter);
      const excluded=count(extras.byes??0)+count(extras.legbyes??0)+count(extras.penalty??0);
      if (excluded>total || batterRuns>total || (wide&&noBall)) throw new Error("Malformed delivery "+matchId);
      const ds=d.wickets??[];
      const batWickets=ds.filter(w=>w.player_out===d.batter&&!nonDismissal.has(w.kind)).length;
      const bowlWickets=ds.filter(w=>credited.has(w.kind)).length;
      const batter=people[d.batter], bowler=people[d.bowler];
      if (!wide&&isText(batter)) yield {...common,eventId:matchId+":"+i+":"+sequence+":bat",skill:"bat",registryId:batter,runs:batterRuns,wickets:batWickets};
      if (isText(bowler)) yield {...common,eventId:matchId+":"+i+":"+sequence+":bowl",skill:"bowl",registryId:bowler,runs:total-excluded,wickets:bowlWickets};
      score+=total;
      wickets+=ds.filter(w=>w.kind!=="retired hurt"&&w.kind!=="retired not out").length;
      if (!wide&&!noBall) balls++;
      sequence++;
    }
  }
}
function checkEvent(e) {
  if (!isText(e.eventId)||!isText(e.matchId)||!isText(e.registryId)||!isText(e.competition)||
      !validDate(e.date)||Number(e.date.slice(0,4))!==e.season||
      !["bat","bowl"].includes(e.skill)||![1,2].includes(e.innings)||
      !["powerplay","middle","death"].includes(e.phase)||!["normal","high"].includes(e.pressure))
    throw new Error("Invalid contextual event");
  count(e.runs);count(e.wickets);
}
function keys(e,p) {
  const base=[e.competition,e.skill,e.innings,e.phase];
  const era=Math.floor(e.season/p.eraYears)*p.eraYears;
  return [JSON.stringify([...base,era,e.pressure]),JSON.stringify([...base,era]),JSON.stringify([...base,e.pressure]),JSON.stringify(base)];
}
function value(e,p) {
  const v=e.runs-p.wicketRunValue*e.wickets;
  return e.skill==="bat"?v:-v;
}
function addMoment(m,x) {
  m.n++;
  const delta=x-m.mean;
  m.mean+=delta/m.n;
  m.m2+=delta*(x-m.mean);
}

/** Train using the entire historical reference population, never the auction pool.
 * Caller must supply unique source deliveries in canonical source order. */
export function fitImpactReference(events,{trainThrough,policy=DEFAULT_IMPACT_POLICY}) {
  validatePolicy(policy);
  if(!validDate(trainThrough)) throw new Error("Invalid training cutoff");
  const cells=new Map();
  let observations=0;
  for(const e of events) {
    checkEvent(e);
    if(e.date>trainThrough) continue;
    observations++;
    for(const k of keys(e,policy)) {
      const m=cells.get(k)??{n:0,mean:0,m2:0};
      addMoment(m,value(e,policy));cells.set(k,m);
    }
  }
  if(!observations) throw new Error("No reference observations");
  const usable=Object.fromEntries([...cells].filter(([,m])=>m.n>=policy.minCellEvents&&m.m2>0)
    .sort(([a],[b])=>cmp(a,b)).map(([k,m])=>[k,{n:m.n,mean:m.mean,sd:Math.sqrt(m.m2/(m.n-1))}]));
  return {trainThrough,policy:{...policy},observations,cells:usable};
}
function normalizeRole(role) {
  const r=String(role).toLowerCase();
  if(r==="wk"||r.includes("keeper")) return "wk";
  if(r==="ar"||r.includes("all")) return "ar";
  if(r==="bowl"||r.includes("bowler")) return "bowl";
  if(r==="bat"||r.includes("batsman")||r.includes("batter")) return "bat";
  throw new Error("Unknown role "+role);
}
function preparePlayers(players) {
  const ids=new Set(), registry=new Set(), selected=new Map();
  for(const p of players) {
    if(!isText(p.playerId)||ids.has(p.playerId)) throw new Error("Duplicate/invalid player ID");
    ids.add(p.playerId);
    normalizeRole(p.role);
    if(p.approved!==true) continue;
    if(!isText(p.registryId)||registry.has(p.registryId)) throw new Error("Duplicate/invalid approved registry ID");
    registry.add(p.registryId);selected.set(p.registryId,p);
  }
  return selected;
}

/** Evaluate on a fixed reference. No pool-relative min/max or player-name rules.
 * By default only future (held-out) events are scored. In-sample career analysis
 * must be explicitly requested and is labeled descriptive, not validation.
 * halfLifeDays=null gives career mode, otherwise recent-form weighting. */
export function rateImpactPlayers(events,players,reference,{asOf,halfLifeDays=null,allowInSample=false}) {
  const p=reference.policy;
  validatePolicy(p);
  if(!validDate(asOf)||!validDate(reference.trainThrough)||asOf<reference.trainThrough||
      (halfLifeDays!==null&&!positive(halfLifeDays))) throw new Error("Invalid evaluation dates or half life");
  const selected=preparePlayers(players), groups=new Map();
  let unmatchedEvents=0, scoredEvents=0, fallbackEvents=0;
  // Unique event IDs are enforced upstream by canonical raw-file ingestion.
  for(const e of events) {
    checkEvent(e);
    if(e.date>asOf||(!allowInSample&&e.date<=reference.trainThrough)||!selected.has(e.registryId)) continue;
    const candidates=keys(e,p);
    const ix=candidates.findIndex(k=>Object.hasOwn(reference.cells,k));
    if(ix<0){unmatchedEvents++;continue;}
    const b=reference.cells[candidates[ix]];
    if(!positive(b.sd)||!Number.isFinite(b.mean)) throw new Error("Invalid reference cell");
    if(ix>0) fallbackEvents++;
    const z=clamp((value(e,p)-b.mean)/b.sd,-p.residualCap,p.residualCap);
    const w=e.pressure==="high"?p.pressureMultiplier:1;
    let skills=groups.get(e.registryId);
    if(!skills){skills=new Map();groups.set(e.registryId,skills);}
    let matches=skills.get(e.skill);
    if(!matches){matches=new Map();skills.set(e.skill,matches);}
    const m=matches.get(e.matchId)??{date:e.date,n:0,weightedZ:0,w:0,w2:0,clutchZ:0,clutchN:0};
    if(m.date!==e.date) throw new Error("Match date conflict");
    m.n++;m.weightedZ+=w*z;m.w+=w;m.w2+=w*w;
    if(e.pressure==="high"){m.clutchZ+=z;m.clutchN++;}
    matches.set(e.matchId,m);scoredEvents++;
  }
  function summarize(matches) {
    if(!matches?.size) return null;
    let sw=0,sw2=0,impact=0,events=0,weightedEvents=0,clutch=0,clutchN=0,eff=0;
    for(const [,m] of [...matches].sort(([a],[b])=>cmp(a,b))) {
      const age=(Date.parse(asOf)-Date.parse(m.date))/day;
      const w=halfLifeDays===null?1:2**(-age/halfLifeDays);
      if(w===0) continue;
      sw+=w;sw2+=w*w;events+=m.n;weightedEvents+=w*m.n;
      impact+=w*clamp(m.weightedZ/Math.sqrt(m.w2),-p.matchCap,p.matchCap);
      eff+=w*m.weightedZ/m.w;
      clutch+=w*m.clutchZ;clutchN+=w*m.clutchN;
    }
    if(!sw||!sw2) return null;
    const effectiveMatches=Math.min(sw,sw*sw/sw2);
    const confidence=(effectiveMatches/(effectiveMatches+p.priorMatches))*(weightedEvents/(weightedEvents+p.priorEvents));
    const mean=impact/sw;
    return {score:1/(1+Math.exp(-mean/p.temperature)),uncertainty:1-confidence,
      matches:matches.size,events,effectiveMatches,weightedEvents,
      impactPerMatch:mean,efficiency:eff/sw,pressureImpact:clutchN?clutch/clutchN:null};
  }
  const records=players.map(player=>{
    const skills=player.approved===true?groups.get(player.registryId):null;
    const bat=summarize(skills?.get("bat")),bowl=summarize(skills?.get("bowl"));
    const role=normalizeRole(player.role);
    const primary=role==="ar"?(bat&&bowl?{
      score:p.allRounderBatWeight*bat.score+(1-p.allRounderBatWeight)*bowl.score,
      uncertainty:Math.max(bat.uncertainty,bowl.uncertainty),events:bat.events+bowl.events}:null):role==="bowl"?bowl:bat;
    return {playerId:player.playerId,registryId:player.approved===true?player.registryId:null,role,bat,bowl,
      status:primary?"experimental":player.approved===true?"insufficient_evidence":"identity_review",
      score:primary?.score??null,uncertainty:primary?.uncertainty??null,sampleEvents:primary?.events??0,
      adjustedScore:primary?0.5+(1-primary.uncertainty)*(primary.score-0.5):null,
      keepingStatus:role==="wk"?"not_measured":null};
  }).sort((a,b)=>cmp(a.playerId,b.playerId));
  return {asOf,trainThrough:reference.trainThrough,mode:allowInSample?"descriptive":"held_out",
    halfLifeDays,scoredEvents,unmatchedEvents,fallbackEvents,records};
}
