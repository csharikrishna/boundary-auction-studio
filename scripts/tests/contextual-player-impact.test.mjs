import assert from "node:assert/strict";
import test from "node:test";
import { cricsheetImpactEvents, DEFAULT_IMPACT_POLICY, fitImpactReference, fitCompetitionBridge, rateImpactPlayers } from "../lib/contextual-player-impact.mjs";

const policy={...DEFAULT_IMPACT_POLICY,minCellEvents:4};
const row=(i,overrides={})=>({
  eventId:"event-"+i,matchId:"match-"+i,registryId:"reference",
  date:"2024-01-01",season:2024,competition:"IPL",skill:"bat",
  innings:2,phase:"death",pressure:"high",runs:i%4,wickets:0,...overrides,
});
const training=Array.from({length:40},(_,i)=>row(i));
const reference=fitImpactReference(training,{trainThrough:"2024-12-31",policy});
const player=(id,role="bat",approved=true)=>({playerId:id,registryId:id,role,approved});
const future=(i,id,runs,overrides={})=>row("f"+i,{
  date:"2025-06-01",season:2025,registryId:id,runs,...overrides,
});
const evaluate=(events,players,options={})=>rateImpactPlayers(events,players,reference,{asOf:"2025-12-31",...options});

test("low-volume high-rate finishing is not judged by total career runs",()=>{
  // Same number of match opportunities; six runs off three high-pressure balls
  // versus ten runs off ten balls per match. A rate/impact signal separates them.
  const a=[],b=[];
  for(let m=0;m<10;m++){
    for(let i=0;i<3;i++)a.push(future("a"+m+":"+i,"finisher",2,{matchId:"a"+m}));
    for(let i=0;i<10;i++)b.push(future("b"+m+":"+i,"accumulator",1,{matchId:"b"+m}));
  }
  const r=evaluate([...a,...b],[player("finisher"),player("accumulator")]).records;
  const f=r.find(x=>x.playerId==="finisher"),g=r.find(x=>x.playerId==="accumulator");
  assert.ok(f.bat.impactPerMatch>g.bat.impactPerMatch);
  assert.ok(f.adjustedScore>g.adjustedScore);
  assert.ok(f.uncertainty>g.uncertainty);
  assert.equal(f.bat.events,30);
});
test("score is stable when the player pool changes or order reverses",()=>{
  const events=[future(1,"p",4),future(2,"q",0)];
  const first=evaluate(events,[player("p")]).records[0];
  const second=evaluate(events,[player("q"),player("p"),player("new")]).records.find(x=>x.playerId==="p");
  assert.deepEqual(first,second);
});
test("held-out cutoff excludes training and future events, unapproved IDs stay unknown",()=>{
  const r=evaluate([row(1,{registryId:"p"}),future(1,"p",6),future(2,"p",6,{date:"2026-01-01",season:2026}),future(3,"q",6)],
    [player("p"),player("q","bat",false),player("unknown")]).records;
  assert.equal(r.find(x=>x.playerId==="p").sampleEvents,1);
  assert.equal(r.find(x=>x.playerId==="q").status,"identity_review");
  assert.equal(r.find(x=>x.playerId==="unknown").score,null);
  assert.equal(r.find(x=>x.playerId==="unknown").status,"insufficient_evidence");
});
test("one highlight cannot turn into a high-confidence superstar rating",()=>{
  const r=evaluate([future(1,"p",6)],[player("p")]).records[0];
  assert.ok(r.uncertainty>0.95);
  assert.ok(Math.abs(r.adjustedScore-0.5)<0.02);
});
test("older evidence is discounted in current mode but not career mode",()=>{
  const events=[future(1,"p",6,{date:"2025-01-01"}),future(2,"p",0,{date:"2025-12-30"})];
  const career=evaluate(events,[player("p")]).records[0];
  const recent=evaluate(events,[player("p")],{halfLifeDays:30}).records[0];
  assert.ok(career.score>recent.score);
  assert.ok(career.uncertainty<recent.uncertainty);
});
test("all-rounder without both samples is unknown; unseen league does not fabricate benchmarks",()=>{
  const r=evaluate([future(1,"p",4),future(2,"q",6,{competition:"unseen"})],[player("p","ar"),player("q")]);
  assert.equal(r.records[0].score,null);
  assert.equal(r.records[1].score,null);
  assert.equal(r.unmatchedEvents,1);
});
test("duplicate catalogue IDs and approved registry collisions fail closed",()=>{
  assert.throws(()=>evaluate([],[player("p"),player("p")]),/Duplicate/);
  assert.throws(()=>evaluate([],[player("p"),{...player("q"),registryId:"p"}]),/Duplicate/);
});
test("Cricsheet extraction uses pre-delivery legal ball state and bowling extras",()=>{
  const delivery=(runs,extras={},wickets=[])=>({batter:"A",bowler:"B",non_striker:"C",runs:{batter:runs,total:runs+Object.values(extras).reduce((a,b)=>a+b,0)},extras,wickets});
  const first=Array.from({length:20},(_,over)=>({over,deliveries:Array.from({length:6},()=>delivery(1))}));
  const second=Array.from({length:20},(_,over)=>({over,deliveries:Array.from({length:6},()=>delivery(0))}));
  second[15].deliveries=[delivery(0,{wides:1}),delivery(0,{byes:1}),delivery(4),delivery(0,{},[{player_out:"A",kind:"bowled"}]),delivery(0),delivery(0),delivery(0)];
  const m={info:{dates:["2025-06-01"],gender:"male",match_type:"T20",overs:20,balls_per_over:6,
    event:{name:"IPL"},outcome:{winner:"X"},registry:{people:{A:"a",B:"b",C:"c"}}},
    innings:[{overs:first},{target:{overs:20,runs:121},overs:second}]};
  const rows=[...cricsheetImpactEvents(m,"1")];
  const chaseDeath=rows.filter(x=>x.innings===2&&x.phase==="death").slice(0,7);
  assert.equal(chaseDeath.length,7);
  assert.ok(chaseDeath.every(x=>x.pressure==="high"));
  assert.deepEqual(chaseDeath.filter(x=>x.skill==="bowl").map(x=>x.runs),[1,0,4,0]);
  assert.equal(chaseDeath.at(-1).wickets,1);
  assert.equal([...cricsheetImpactEvents({...m,info:{...m.info,match_type:"MDM"}},"2")].length,0);
  const truncated={...m,innings:[m.innings[0],{...m.innings[1],overs:second.slice(0,16)}]};
  assert.equal([...cricsheetImpactEvents(truncated,"3")].length,0);
});

test("shared-player bridge learns league adjustment and excludes disconnected leagues",()=>{
  const train=[];
  for(const league of ["IPL","weaker","isolated"]){
    for(let i=0;i<10;i++) for(let j=0;j<4;j++){
      train.push(row("ref-"+league+"-"+i+"-"+j,{competition:league,registryId:"ref-"+league+i,runs:j}));
    }
  }
  // Independent reference isolates the comparison from the shared-player fit.
  const ref=fitImpactReference(train,{trainThrough:"2024-12-31",policy});
  const shared=[];
  for(let i=0;i<5;i++) for(let j=0;j<4;j++) for(const league of ["IPL","weaker"]){
    shared.push(row("shared-"+league+i+":"+j,{registryId:"shared-"+i,competition:league,runs:league==="IPL"?1:3}));
  }
  const bridge=fitCompetitionBridge([...shared,...train],ref,{anchor:"IPL",minEvents:2,minMatches:2,minPlayers:5});
  assert.equal(bridge.offsets.bat.IPL,0);
  assert.ok(bridge.offsets.bat.weaker>1);
  assert.ok(bridge.disconnected.bat.includes("isolated"));
  const rated=rateImpactPlayers([
    future("a","a",1),future("b","b",3,{competition:"weaker"}),future("c","c",4,{competition:"isolated"})
  ],[player("a"),player("b"),player("c")],ref,{asOf:"2025-12-31",bridge});
  assert.ok(Math.abs(rated.records[0].score-rated.records[1].score)<1e-10);
  assert.equal(rated.records[2].score,null);
  assert.equal(rated.disconnectedEvents,1);
});
