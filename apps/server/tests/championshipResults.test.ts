import assert from "node:assert/strict";
import test from "node:test";
import { AuctionEngine } from "../src/auction/engine.js";
import { DataRepository } from "../src/data/repository.js";
import { SYSTEM_ACTOR } from "../src/auction/actor.js";
import { calculateChampionship, championshipAnnouncement, championshipRoleTargets, championshipTarget } from "../src/auction/resultPolicy.js";
import { selectBestPlayingXI, normalizeRole } from "../src/auction/ranking.js";
import { completeAuctionState } from "../src/auction/lotLifecycle.js";
import { projectArchive, reportSheets } from "../src/exports/projection.js";
import { renderPdf, renderXlsx } from "../src/exports/render.js";
import type { PerformanceEvidenceProvider } from "../src/auction-intelligence/decision.js";
import type { Purchase, RoomState } from "../src/types.js";

const snapshot=await new DataRepository().load();
const settings={bidTimerSeconds:20,startingPurseLakh:12000,bidIncrementLakh:20,maxSquadSize:25,maxOverseasPlayers:8,auctionMode:"quick" as const,aiBotsEnabled:false};
const unknown:PerformanceEvidenceProvider={sourceVersion:"fixture",evaluate:()=>({status:"unknown"})};
const makeRoom=()=>new AuctionEngine(snapshot).createRoom("CHAMP",{...settings});
const purchase=(id:string,role:string,overseas=false)=>({playerId:id,playerName:id,role,isOverseas:overseas,isCapped:true,auctionSet:"Marquee",priceLakh:100,basePriceLakh:100,teamCode:"CSK"}) as Purchase;
const balanced=(prefix:string)=>["WK","BAT","BAT","AR","AR","BOWL","BOWL"].map((role,i)=>purchase(prefix+i,role));
function setSquad(state:RoomState,index:number,squad:Purchase[],spent=700){
 const t=state.teams[index];t.squad=squad;t.spentLakh=spent;t.purseLakh=state.settings.startingPurseLakh-spent;
}
function finished(){const s=makeRoom();s.currentPlayerIndex=s.queueLength-1;return s;}

test("format targets and exact role allocations scale to configured supply",()=>{
 assert.equal(championshipTarget(75,10,25),7);
 assert.equal(championshipTarget(75,15,25),5);
 assert.equal(championshipTarget(160,10,25),16);
 assert.equal(championshipTarget(466,15,25),18);
 assert.equal(championshipTarget(466,10,11),11);
 const engine=new AuctionEngine(snapshot);engine.createRoom("TARGET",{...settings});
 assert.equal(engine.getState("TARGET").resultPreview?.targetSquad,7);
 engine.addExpansionTeam("TARGET",{code:"NEW",name:"Expansion",participantId:SYSTEM_ACTOR});
 assert.equal(engine.getState("TARGET").resultPreview?.targetSquad,6);
 for(let i=1;i<=18;i++){
  const targets=championshipRoleTargets(i);
  assert.equal(Object.values(targets).reduce((a,b)=>a+b,0),i);
  if(i>=4)assert.ok(Object.values(targets).every(n=>n>=1));
 }
});
test("equal scores share championship and rank; empty franchises are unranked",()=>{
 const s=finished();setSquad(s,0,balanced("a"));setSquad(s,1,balanced("b"));
 const {result,leaderboard}=calculateChampionship(s,unknown);
 assert.equal(result.outcome,"shared_champion");
 assert.equal(result.leaderCodes.length,2);
 assert.deepEqual(leaderboard.slice(0,2).map(r=>r.rank),[1,1]);
 assert.ok(leaderboard.slice(2).every(r=>r.rank===0&&r.totalScore===0));
 assert.ok(result.awards.every(a=>a.teamCodes.length===2));
 assert.match(championshipAnnouncement(result),/Shared champions/);
 const reversed=calculateChampionship({...s,teams:[...s.teams].reverse()},unknown);
 assert.deepEqual(reversed,{result,leaderboard});
});
test("quality is evidence-weighted; price inflation cannot improve the same squad",()=>{
 const s=finished();setSquad(s,0,balanced("a"),700);setSquad(s,1,balanced("b").map(p=>({...p,priceLakh:1400})),9800);
 const {leaderboard,result}=calculateChampionship(s,unknown);
 assert.equal(result.outcome,"champion");assert.equal(result.leaderCodes[0],s.teams[0].code);
 const a=leaderboard.find(r=>r.teamCode===s.teams[0].code)!,b=leaderboard.find(r=>r.teamCode===s.teams[1].code)!;
 assert.equal(a.breakdown.starXI,b.breakdown.starXI);assert.equal(a.breakdown.balance,b.breakdown.balance);assert.ok(a.breakdown.efficiency>b.breakdown.efficiency);
 assert.equal(a.verifiedPlayers,0);assert.equal(a.breakdown.starXI,15);
 const strong:PerformanceEvidenceProvider={sourceVersion:"fixture",evaluate:id=>id.startsWith("a")?{status:"verified",score:1,uncertainty:0,sampleSize:200,provenance:"fixture"}:{status:"unknown"}};
 const q=calculateChampionship(s,strong).leaderboard.find(r=>r.teamCode===s.teams[0].code)!;
 assert.equal(q.breakdown.starXI,30);assert.equal(q.verifiedPlayers,7);
 assert.ok(q.totalScore<=100);
});
test("role-poor and overseas-constrained lineups cannot beat balanced quality on lineup score",()=>{
 const s=finished();setSquad(s,0,balanced("a"));
 setSquad(s,1,Array.from({length:7},(_,i)=>purchase("b"+i,"BAT")));
 setSquad(s,2,balanced("c").map(p=>({...p,isOverseas:true})));
 const entries=calculateChampionship(s,unknown).leaderboard;
 const a=entries.find(r=>r.teamCode===s.teams[0].code)!,b=entries.find(r=>r.teamCode===s.teams[1].code)!,c=entries.find(r=>r.teamCode===s.teams[2].code)!;
 assert.ok(a.breakdown.starXI>b.breakdown.starXI);assert.ok(a.breakdown.starXI>c.breakdown.starXI);
 assert.ok(c.bestXI.filter(p=>p.isOverseas).length<=4);
 assert.ok(a.totalScore>b.totalScore&&a.totalScore>c.totalScore);
});
test("empty and one-squad auctions have no champion; early finish has provisional leaders",()=>{
 const s=makeRoom();assert.equal(calculateChampionship(s,unknown).result.outcome,"no_contest");
 setSquad(s,0,balanced("a"));assert.equal(calculateChampionship(s,unknown).result.outcome,"no_contest");
 setSquad(s,1,balanced("b"));s.currentPlayerIndex=13;
 const r=calculateChampionship(s,unknown).result;
 assert.equal(r.outcome,"early_finish");assert.equal(r.processedLots,14);assert.equal(r.totalLots,75);
 assert.equal(r.leaderCodes.length,2);
});
test("authoritative full auction completion persists result and archive without recalculation",()=>{
 const e=new AuctionEngine(snapshot);e.createRoom("FULLCH",{...settings});
 e.joinRoom("FULLCH",{participantId:"p1",managerName:"One",teamCode:"CSK"});
 e.joinRoom("FULLCH",{participantId:"p2",managerName:"Two",teamCode:"MI"});
 e.start("FULLCH",SYSTEM_ACTOR);
 for(const team of ["CSK","MI"]){
  const live=e.getState("FULLCH");e.bid("FULLCH",team,SYSTEM_ACTOR);
  e.tickRoom("FULLCH",e.getState("FULLCH").currentAuction!.deadlineAt+1);
  e.next("FULLCH",SYSTEM_ACTOR);
  assert.equal(e.getState("FULLCH").currentPlayerIndex,live.currentPlayerIndex+1);
 }
 for(let i=2;i<75;i++)e.skip("FULLCH",SYSTEM_ACTOR);
 const final=e.getState("FULLCH");
 assert.equal(final.status,"complete");assert.equal(final.result?.processedLots,75);
 assert.ok(final.result?.outcome==="champion"||final.result?.outcome==="shared_champion");
 const saved=e.exportRoomSnapshot("FULLCH")!;
 const recovered=new AuctionEngine(snapshot);recovered.hydrateRoomSnapshot(saved);
 const restored=recovered.getState("FULLCH");
 assert.equal(final.resultPreview,undefined);assert.deepEqual(restored.result,final.result);assert.deepEqual(restored.leaderboard,final.leaderboard);
 assert.equal(restored.stats?.unsoldCount,73);assert.equal(restored.stats?.processedCount,75);
 const a=projectArchive(saved.state,null,null,saved);
 assert.equal(a.analytics.soldCount,2);
 assert.equal(a.analytics.unsoldCount,73);
 assert.equal(a.analytics.remainingCount,0);
 assert.deepEqual(a.result,final.result);assert.deepEqual(a.rankings.map(r=>r.score),final.leaderboard?.map(r=>r.totalScore));
 assert.ok(reportSheets(a).some(s=>s.name==="Scoring Lineup"));
 assert.ok(renderPdf(a).toString().includes("Auction champion")||renderPdf(a).toString().includes("Shared champions"));
 assert.equal(renderXlsx(a).readUInt32LE(),0x04034b50);
 const before=structuredClone(saved.state.result);
 completeAuctionState(saved.state,unknown);
 assert.deepEqual(saved.state.result,before);
});
test("historical rooms retain legacy standings and are not relabeled champions",()=>{
 const s=finished();delete s.resultPolicy;setSquad(s,0,balanced("a"));setSquad(s,1,balanced("b"));
 const old=completeAuctionState(s,unknown);assert.equal(s.result,undefined);assert.equal(old.length,10);
 assert.equal(projectArchive(s,null,null).result,undefined);
});

test("archive insights preserve original sale provenance and snapshot counts without inventing legacy prices",()=>{
 const s=finished();setSquad(s,0,balanced("a"));setSquad(s,1,balanced("b"));
 const p=s.teams[0].squad[0];
 Object.assign(p,{auctionTeamCode:s.teams[1].code,auctionPriceLakh:200,priceLakh:450,basePriceLakh:100,bidCount:3,playerIndex:1});
 const q=s.teams[1].squad[0];
 Object.assign(q,{auctionTeamCode:s.teams[1].code,auctionPriceLakh:200,basePriceLakh:100,bidCount:4,playerIndex:2});
 completeAuctionState(s,unknown);
 const telemetry={purchases:s.teams.flatMap(t=>t.squad),unsoldIndices:[],totalBids:11};
 const a=projectArchive(s,null,null,telemetry);
 assert.equal(a.analytics.knownSales,2);
 assert.equal(a.analytics.missingSales,12);
 assert.equal(a.analytics.knownAuctionSpendLakh,400);
 assert.equal(a.analytics.soldCount,14);
 assert.equal(a.analytics.unsoldCount,61);
 assert.equal(a.analytics.remainingCount,0);
 assert.equal(a.analytics.totalBids,11);
 assert.equal(a.analytics.sales.find(x=>x.id===p.playerId)?.currentTeam,s.teams[0].code);
 assert.equal(a.analytics.highlights.highest.length,2);
 assert.equal(a.analytics.highlights.bargains.length,2);
 assert.equal(a.analytics.highlights.contested[0]?.id,q.playerId);
 assert.equal(a.analytics.highlights.maxSaleBids,4);
 assert.deepEqual(a.analytics.highlights.topSpenders,[s.teams[1].code]);
 assert.equal(a.analytics.roles.reduce((n,r)=>n+r.spendLakh,0),400);
 assert.equal(a.analytics.sales.find(x=>x.id===p.playerId)?.saleSequence,1);
 assert.equal(a.analytics.teams.find(t=>t.code===s.teams[1].code)?.knownAuctionSpendLakh,400);
 assert.ok(reportSheets(a).some(x=>x.name==="Auction Purchases"));
 assert.equal(projectArchive(s,null,null).analytics.totalBids,null);
});

test("championship projected lineup maximizes actual points against exhaustive subsets",()=>{
 const roles=["WK","BAT","AR","BOWL","BAT","BOWL","AR","WK","BAT"];
 const squad=roles.map((r,i)=>purchase("x"+i,r,i%3===0));
 const values=[0.05,0.95,0.1,0.1,0.95,0.9,0.9,0.05,1];
 const score=(p:Purchase)=>values[Number(p.playerId.slice(1))];
 const quotas=[1,2,1,1],keys=["wk","bat","ar","bowl"];
 const objective=(ps:Purchase[])=>ps.reduce((n,p)=>n+score(p),0)*quotas.reduce((n,q,i)=>n+Math.min(q,ps.filter(p=>normalizeRole(p.role)===keys[i]).length),0);
 const selected=selectBestPlayingXI(squad,2,undefined,{maxPlayers:5,quotas,scorePlayer:score,maximizeWeightedCoverage:true});
 let optimum=0;
 for(let mask=0;mask<(1<<squad.length);mask++){const ps=squad.filter((_,i)=>mask&(1<<i));if(ps.length<=5&&ps.filter(p=>p.isOverseas).length<=2)optimum=Math.max(optimum,objective(ps));}
 assert.ok(Math.abs(objective(selected)-optimum)<1e-10);
 assert.deepEqual(selectBestPlayingXI([...squad].reverse(),2,undefined,{maxPlayers:5,quotas,scorePlayer:score,maximizeWeightedCoverage:true}),selected);
});

test("archive refuses conflicting sale provenance and incomplete bid totals",()=>{
 const s=finished();setSquad(s,0,balanced("a"));setSquad(s,1,balanced("b"));const p=s.teams[0].squad[0];
 Object.assign(p,{auctionTeamCode:s.teams[0].code,auctionPriceLakh:100});
 const records=structuredClone(s.teams.flatMap(t=>t.squad));records[0].auctionPriceLakh=200;
 s.auctionBidCounts={[s.teams[0].code]:3};completeAuctionState(s,unknown);
 const a=projectArchive(s,null,null,{purchases:records,unsoldIndices:[],totalBids:5});
 assert.equal(a.analytics.knownSales,0);assert.equal(a.analytics.highlights.mostActive.length,0);assert.equal(a.analytics.teams[0].bids,null);
 const b=projectArchive(s,null,null,{purchases:records,unsoldIndices:[],totalBids:3});assert.equal(b.analytics.teams[0].bids,3);
 assert.deepEqual(b.analytics.highlights.mostActive,[s.teams[0].code]);
});
