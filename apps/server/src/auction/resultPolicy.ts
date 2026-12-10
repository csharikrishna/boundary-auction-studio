import type { AuctionResult, LeaderboardEntry, Purchase, RoleCounts, RoomState } from "../types.js";
import type { PerformanceEvidenceProvider } from "../auction-intelligence/decision.js";
import { gradeForScore, normalizeRole, selectBestPlayingXI } from "./ranking.js";

const roles = ["wk", "bat", "ar", "bowl"] as const;
const round = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const emptyRoles = (): RoleCounts => ({wk:0,bat:0,ar:0,bowl:0});
const byCode = (a: LeaderboardEntry,b: LeaderboardEntry) => a.teamCode.localeCompare(b.teamCode);

/** Fixed supply per configured franchise, not actual spend or number of sold lots.
 * Joining/leaving and deliberate unsold lots cannot alter the benchmark. */
export function championshipTarget(queueLength: number, teamCount: number, maxSquadSize: number): number {
  return Math.max(1, Math.min(18, maxSquadSize, Math.floor(queueLength / Math.max(1, teamCount))));
}

/** Allocate exact role targets, reserving one of each role where possible.
 * Largest-remainder allocation has a documented deterministic role order. */
export function championshipRoleTargets(target: number): RoleCounts {
  const weights = [2,5,4,5];
  const minimum = target >= 4 ? 1 : 0;
  const remaining = target - minimum * 4;
  const exact = weights.map(w => remaining * w / 16);
  const counts = exact.map(n => minimum + Math.floor(n));
  const order = roles.map((_,i)=>i).sort((a,b)=>(exact[b]-Math.floor(exact[b]))-(exact[a]-Math.floor(exact[a]))||a-b);
  for(let i=0,left=target-counts.reduce((a,b)=>a+b,0);i<left;i++) counts[order[i]]++;
  return {wk:counts[0],bat:counts[1],ar:counts[2],bowl:counts[3]};
}

/** Unknown is neutral, not a claim of measured ability. No prices, caps,
 * marquee flags or popularity enter player quality. */
function quality(p: Purchase, provider: PerformanceEvidenceProvider) {
  const ev = provider.evaluate(p.playerId);
  if (ev.status !== "verified" || !Number.isFinite(ev.score) || ev.score < 0 || ev.score > 1 ||
      !Number.isFinite(ev.uncertainty) || ev.uncertainty < 0 || ev.uncertainty > 1 ||
      !Number.isSafeInteger(ev.sampleSize) || ev.sampleSize < 1) return {score:0.5,verified:false};
  return {score:0.5 + (1-ev.uncertainty)*(ev.score-0.5),verified:true};
}

export function championshipPlan(state: RoomState) {
  const targetSquad=championshipTarget(state.queueLength,state.teams.length,state.settings.maxSquadSize);
  return {targetSquad,targetLineup:Math.min(11,targetSquad),roleTargets:championshipRoleTargets(targetSquad)};
}

export function calculateChampionship(state: RoomState, provider: PerformanceEvidenceProvider): { leaderboard: LeaderboardEntry[]; result: AuctionResult } {
  const {targetSquad,targetLineup,roleTargets}=championshipPlan(state);
  const coreTargets=championshipRoleTargets(targetLineup);
  const entries: LeaderboardEntry[]=state.teams.map(team=>{
    const squad=[...new Map(team.squad.map(p=>[p.playerId,p])).values()];
    const scores=new Map(squad.map(p=>[p.playerId,quality(p,provider)]));
    const roleCounts=emptyRoles();
    squad.forEach(p=>roleCounts[normalizeRole(p.role)]++);
    const overseasCount=squad.filter(p=>p.isOverseas).length;
    const bestXI=selectBestPlayingXI(squad,team.maxOverseasPlayers,undefined,{
      maxPlayers:targetLineup,quotas:roles.map(r=>coreTargets[r]),scorePlayer:p=>scores.get(p.playerId)!.score,maximizeWeightedCoverage:true
    });
    const coreCounts=emptyRoles();
    bestXI.forEach(p=>coreCounts[normalizeRole(p.role)]++);
    const coverage=clamp(squad.length/targetSquad);
    const depth=round(25*coverage);
    const balance=round(30*roles.reduce((sum,r)=>sum+Math.min(roleCounts[r],roleTargets[r]),0)/targetSquad);
    const coreCoverage=roles.reduce((sum,r)=>sum+Math.min(coreCounts[r],coreTargets[r]),0)/targetLineup;
    const starXI=round(30*bestXI.reduce((sum,p)=>sum+scores.get(p.playerId)!.score,0)/targetLineup*coreCoverage);
    const adjustedBudget=state.settings.startingPurseLakh+(team.purseAdjustmentLakh??0);
    // Purse is only rewarded in proportion to actual roster construction.
    const efficiency=round(15*coverage*(adjustedBudget>0?clamp(team.purseLakh/adjustedBudget):0));
    const totalScore=round(depth+balance+starXI+efficiency);
    const verifiedPlayers=[...scores.values()].filter(v=>v.verified).length;
    const strengths:string[]=[],gaps:string[]=[];
    if(squad.length>=targetSquad) strengths.push("Format squad target met");
    else gaps.push("Short of format squad target by "+(targetSquad-squad.length));
    if(roles.every(r=>coreCounts[r]>=coreTargets[r])&&bestXI.length===targetLineup) strengths.push("Balanced projected scoring lineup");
    else gaps.push("Projected lineup needs role or overseas-cap coverage");
    for(const r of roles)if(roleCounts[r]<roleTargets[r])gaps.push("Role shortage: "+r+" ("+roleCounts[r]+"/"+roleTargets[r]+")");
    if(verifiedPlayers<squad.length)gaps.push((squad.length-verifiedPlayers)+" player(s) have neutral, unverified quality");
    const mvpSigning=[...squad].filter(p=>scores.get(p.playerId)!.verified).sort((a,b)=>scores.get(b.playerId)!.score-scores.get(a.playerId)!.score||a.playerId.localeCompare(b.playerId))[0]??null;
    return {rank:0,teamCode:team.code,teamName:team.name,ownerName:team.ownerName||(team.isAiControlled?"AI Manager":"Unclaimed"),
      totalScore,grade:gradeForScore(totalScore),playersCount:squad.length,overseasCount,spentLakh:team.spentLakh,remainingLakh:team.purseLakh,
      roleCounts,breakdown:{depth,balance,starXI,efficiency},bestXI,mvpSigning,strengths,gaps,verifiedPlayers};
  }).sort((a,b)=>b.totalScore-a.totalScore||byCode(a,b));
  const competing=entries.filter(e=>e.playersCount>0);
  competing.forEach((entry,i)=>{entry.rank=i&&entry.totalScore===competing[i-1].totalScore?competing[i-1].rank:i+1;});
  const processedLots=Math.max(0,Math.min(state.queueLength,state.currentPlayerIndex+1));
  const leaders=competing.filter(e=>e.rank===1).map(e=>e.teamCode);
  const outcome:AuctionResult["outcome"]=competing.length<2?"no_contest":processedLots<state.queueLength?"early_finish":leaders.length>1?"shared_champion":"champion";
  const awards:AuctionResult["awards"]=[];
  if(competing.length>=2)for(const [category,key] of [["balance","balance"],["lineup","starXI"],["efficiency","efficiency"]] as const){
    const points=Math.max(...competing.map(e=>e.breakdown[key]));
    if(points>0)awards.push({category,points,teamCodes:competing.filter(e=>e.breakdown[key]===points).map(e=>e.teamCode)});
  }
  return {leaderboard:entries,result:{policy:"championship-v1",outcome,targetSquad,targetLineup,roleTargets,processedLots,totalLots:state.queueLength,
    competingTeams:competing.length,leaderCodes:outcome==="no_contest"?[]:leaders,awards}};
}

/** Completion event is generated from the same immutable server outcome. */
export function championshipAnnouncement(result?: AuctionResult): string {
  if(!result)return "Auction ended! Final franchise rankings are ready.";
  const leaders=result.leaderCodes.join(" & ");
  if(result.outcome==="champion")return "Auction ended! Auction champion: "+leaders+".";
  if(result.outcome==="shared_champion")return "Auction ended! Shared champions: "+leaders+".";
  if(result.outcome==="early_finish")return "Auction ended early. Provisional leader(s): "+leaders+".";
  return "Auction ended. No contest: fewer than two competing squads.";
}
