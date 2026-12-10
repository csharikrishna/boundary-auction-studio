import { Trophy } from "lucide-react";
import type { AuctionResult, LeaderboardEntry, RoomState } from "../../lib/types";

type ResultStanding = { code:string; name:string; score:number; manager?:string };
const awardNames={balance:"Best role balance",lineup:"Best projected lineup",efficiency:"Best purse discipline"};
const awardMax={balance:30,lineup:30,efficiency:15};

export function ChampionshipRules({room}:{room:RoomState}) {
  if(room.resultPolicy!=="championship-v1")return null;
  return <details className="championship-rules">
    <summary>How to win this auction{room.resultPreview?` · ${room.resultPreview.targetSquad}-player target`:""}</summary>
    {room.resultPreview&&<p><strong>Your target:</strong> {room.resultPreview.targetSquad} squad members · {room.resultPreview.targetLineup} scoring lineup · WK {room.resultPreview.roleTargets.wk}, BAT {room.resultPreview.roleTargets.bat}, AR {room.resultPreview.roleTargets.ar}, BOWL {room.resultPreview.roleTargets.bowl}.</p>}
    <p>Build the strongest balanced roster for the format, not the most expensive one. All franchises follow the same 100-point scoring policy.</p>
    <p><strong>25</strong> squad depth · <strong>30</strong> role balance · <strong>30</strong> projected lineup · <strong>15</strong> purse discipline.</p>
    <p>The squad target is the smaller of 18, the squad cap and the available lots divided by configured franchises (rounded down, minimum one). The scoring lineup uses up to 11 players and at most four overseas players. The projected lineup score reflects quality, completeness and role coverage. Verified cricket evidence is confidence-weighted; missing evidence is neutral, not measured skill.</p>
    <p>All lots must be processed and at least two franchises must acquire players for a champion to be declared. Equal scores share the rank. Ending early records provisional leaders, not a championship.</p>
  </details>;
}

export function ChampionshipSummary({result,standings}:{result?:AuctionResult;standings:ResultStanding[]}) {
  if(!result)return <p className="championship-legacy">Historical standings · original scores preserved; no championship declaration was recorded.</p>;
  const leads=result.leaderCodes.map(code=>standings.find(s=>s.code===code)).filter((s):s is ResultStanding=>!!s);
  const isChampion=result.outcome==="champion"||result.outcome==="shared_champion";
  const title=result.outcome==="champion"?"Auction champion":result.outcome==="shared_champion"?"Shared champions":result.outcome==="early_finish"?"Early finish · provisional results":"No contest";
  return <section className="championship-summary" aria-label="Championship result">
    <div className="championship-head">
      <div className="championship-emblem"><Trophy size={28} aria-hidden="true"/></div>
      <div><span className="section-kicker">{isChampion?"OFFICIAL AUCTION RESULT":"FINALIZED AUCTION RECORD"}</span><h2>{title}</h2>
        <p>{result.outcome==="no_contest"?"At least two franchises must acquire players to declare a winner.":result.outcome==="early_finish"?"The auction ended before all lots were processed. Standings are final for this session, but no champion is declared.":"Highest total auction score. Equal scores share the title."}</p>
      </div>
    </div>
    {!!leads.length&&<div className="championship-leaders">{leads.map(s=><div key={s.code} className="championship-leader">
      <div><small>{isChampion?"Champion":"Provisional leader"} · {s.code}</small><strong>{s.name}</strong>{s.manager&&<small>{s.manager}</small>}</div>
      <div className="championship-score">{s.score.toFixed(1)}<small>/100</small></div>
    </div>)}</div>}
    <div className="championship-facts"><span><strong>{result.processedLots}/{result.totalLots}</strong> lots processed</span><span><strong>{result.competingTeams}</strong> competing squads</span><span><strong>{result.targetSquad}</strong> squad target</span><span><strong>{result.targetLineup}</strong> scoring lineup target</span></div>
    <p className="championship-context">Role targets: WK {result.roleTargets.wk} · BAT {result.roleTargets.bat} · AR {result.roleTargets.ar} · BOWL {result.roleTargets.bowl}. This is an auction-building score, not a prediction of IPL match results.</p>
    {!!result.awards.length&&<div className="championship-awards">{result.awards.map(a=><div key={a.category}><small>{awardNames[a.category]}</small><strong>{a.teamCodes.join(" · ")}</strong><span>{a.points}/{awardMax[a.category]} points{a.teamCodes.length>1?" · shared":""}</span></div>)}</div>}
  </section>;
}
export function RoomChampionship({room}:{room:RoomState}) {
  return <ChampionshipSummary result={room.result} standings={(room.leaderboard??[]).map(r=>({code:r.teamCode,name:r.teamName,score:r.totalScore,manager:r.ownerName}))}/>;
}

export function ChampionshipBreakdown({breakdown}:{breakdown:LeaderboardEntry["breakdown"]}) {
  return <div className="score-breakdown-grid">
    <div><small>Squad depth</small><strong>{breakdown.depth}/25</strong></div>
    <div><small>Role balance</small><strong>{breakdown.balance}/30</strong></div>
    <div><small>Projected lineup</small><strong>{breakdown.starXI}/30</strong></div>
    <div><small>Purse discipline</small><strong>{breakdown.efficiency}/15</strong></div>
  </div>;
}
