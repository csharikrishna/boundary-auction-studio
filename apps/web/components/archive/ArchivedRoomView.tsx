"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
import {Download,Share2} from "lucide-react";
import {api,fetchArchiveFile,type ArchiveResult} from "../../lib/api";
import {downloadSquadCardPng,renderSquadCardBlob,downloadResultCardPng,renderResultCardBlob,type SquadCardTeam} from "../../lib/squadCard";
import {buildZipBlob} from "../../lib/zipClient";
import {formatMoney} from "../../lib/teams";
import {PlayerAvatar} from "../auction/PlayerAvatar";
import {TeamLogo} from "../auction/TeamLogo";
import {ChampionshipSummary,ChampionshipBreakdown} from "../auction/ChampionshipSummary";
import {ResultsInsights} from "./ResultsInsights";

export function ArchivedRoomView({roomId}:{roomId:string}){
  const [data,setData]=useState<ArchiveResult|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(""),[savingTeam,setSavingTeam]=useState(""),[retry,setRetry]=useState(0),[theme,setTheme]=useState<"light"|"dark">("light");
  useEffect(()=>{try{if(localStorage.getItem("boundary-theme")==="dark")setTheme("dark");}catch{}},[]);
  useEffect(()=>{let alive=true;setError("");setData(null);api.archive(roomId).then(d=>{if(alive)setData(d);}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;};},[roomId,retry]);
  const [shareStatus,setShareStatus]=useState("");
  const [shareFallback,setShareFallback]=useState("");
  useEffect(()=>{setShareStatus("");setShareFallback("");},[roomId]);
  const shareResults=async()=>{
    if(!data)return;
    const result=data.result;
    const title=result?.outcome==="champion"?"Auction champion":result?.outcome==="shared_champion"?"Shared champions":result?.outcome==="early_finish"?"Early finish — provisional leaders":result?.outcome==="no_contest"?"No contest":"Historical standings";
    const leaders=result?.leaderCodes.map(code=>data.rankings.find(r=>r.code===code)).filter(Boolean).map(r=>`${r!.name} — ${r!.score}/100`)??[];
    const awards=result?.awards.map(a=>`${{balance:"Role balance",lineup:"Projected lineup",efficiency:"Purse discipline"}[a.category]}: ${a.teamCodes.join(", ")}`)??[];
    const text=[`Boundary Auction Studio · ${data.roomId}`,title,...leaders,...(result?[`${result.processedLots}/${result.totalLots} lots processed`]:[]),...awards,`${window.location.origin}/room/${encodeURIComponent(data.roomId)}`].join("\n");
    setShareStatus("");setShareFallback("");
    try{
      if(navigator.share){await navigator.share({title:"Boundary auction results",text});setShareStatus("Results shared.");return;}
    }catch(e){if(e instanceof Error&&e.name==="AbortError")return;}
    try{await navigator.clipboard.writeText(text);setShareStatus("Result summary copied.");}
    catch{setShareFallback(text);setShareStatus("Copy the summary below.");}
  };
  const download=async(format:"pdf"|"xlsx")=>{setBusy(format);setError("");try{await api.exportArchive(roomId,format);}catch(e){setError(e instanceof Error?e.message:"Export failed");}finally{setBusy("");}};

  const saveResultsCard=async()=>{if(!data)return;setBusy("png");setError("");try{await downloadResultCardPng(data);}catch(e){setError(e instanceof Error?e.message:"Image export failed");}finally{setBusy("");}};

  const downloadAllSquadsZip=async(full=false)=>{
    if(!data)return;
    setBusy(full?"complete package":"zip");setError("");
    try{
      const entries:Array<{name:string;data:Uint8Array}>=[];
      let total=0;
      const add=async(name:string,blob:Blob)=>{
        total+=blob.size;
        if(total>40*1024*1024)throw new Error("Package exceeds 40 MB. Download files individually instead.");
        entries.push({name,data:new Uint8Array(await blob.arrayBuffer())});
      };
      if(full){
        setBusy("package · PDF");await add("auction.pdf",await fetchArchiveFile(roomId,"pdf"));
        setBusy("package · Excel");await add("auction.xlsx",await fetchArchiveFile(roomId,"xlsx"));
        await add("results.png",await renderResultCardBlob(data));
        // Projected public/archive fields only; do not include access metadata or credentials.
        const {canExport:_canExport,...record}=data;
        await add("results.json",new Blob([JSON.stringify(record,null,2)],{type:"application/json"}));
      }
      for(const [index,t] of data.teams.entries()){
        setBusy(`package · squad ${index+1}/${data.teams.length}`);
        const blob=await renderSquadCardBlob(toFranchise(t),roomId);
        if(!blob)throw new Error(`Unable to render ${t.code} squad card.`);
        await add(`${t.code}-${roomId}-squad.png`,blob);
      }
      if(!entries.length)throw new Error("No squad cards available to package.");
      const zip=buildZipBlob(entries);
      const url=URL.createObjectURL(zip);
      const a=document.createElement("a");a.href=url;a.download=`Boundary-${roomId}-${full?"Complete-Results":"Squad-Cards"}.zip`;
      document.body.appendChild(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    }catch(e){
      setError(e instanceof Error?e.message:"ZIP export failed");
    }finally{
      setBusy("");
    }
  };

  const toFranchise=(team:ArchiveResult["teams"][number]):SquadCardTeam=>({
    code:team.code,
    name:team.name,
    color:team.color,
    purseLakh:team.purseLakh,
    spentLakh:team.spentLakh,
    maxSquadSize:team.maxSquadSize,
    maxOverseasPlayers:team.maxOverseasPlayers,
    ownerName:team.manager||null,
    playingXI:team.lineup.map(p=>p.id),
    squad:team.squad.map(p=>({
      playerId:p.id,
      playerName:p.name,
      role:p.role,
      priceLakh:p.priceLakh,
      country:p.country,
      isOverseas:p.overseas,
      primaryImage:p.imageUrl?{url:p.imageUrl}:null,
    })),
  });

  const saveTeamSheet=async(team:ArchiveResult["teams"][number])=>{
    setSavingTeam(team.code);
    try{
      setError("");await downloadSquadCardPng(toFranchise(team),roomId);
    }catch(e){setError(e instanceof Error?e.message:"Squad image export failed");}finally{
      setSavingTeam("");
    }
  };

  const normalizedRoomId=roomId.trim().toUpperCase();
  const isStarterOrTest=normalizedRoomId==="STARTER"||normalizedRoomId==="TEST";

  return (
    <main className="arena-shell archive-page" data-theme={theme}>
      <header className="arena-card archive-section">
        <span className="section-kicker">
          {isStarterOrTest?`BOUNDARY · ${normalizedRoomId==="STARTER"?"STARTER DEMO":"TEST ROOM"} RESULTS`:"BOUNDARY · FINAL RESULTS"}
        </span>
        <h1>Completed auction · {roomId}</h1>
        <p>
          {isStarterOrTest
            ?"Demo / test room results remain available during the active server session and are not stored in long-term 14-day archives."
            :`Read-only finalized results. ${data?.expiresAt?`Available until ${new Date(data.expiresAt).toLocaleDateString()}`:""}`}
        </p>
        <div className="archive-actions">
          <Link href="/" className={data ? "primary-cta" : "secondary-button"}>{data ? "Play another auction" : "Lobby"}</Link>
          {data && <>
            <button type="button" className="btn-focus" onClick={() => void shareResults()}><Share2 size={14}/> Share results</button>
            <details className="results-download-menu">
              <summary className="secondary-button"><Download size={14}/> Downloads ▾</summary>
              <div className="results-download-popover">
                <button type="button" className="secondary-button" disabled={!!busy||!!savingTeam} onClick={()=>void saveResultsCard()}>Download Result PNG</button>
                <button type="button" className="secondary-button" disabled={!!busy||!!savingTeam||data.canExport===false} onClick={()=>void download("pdf")}>Download PDF</button>
                <button type="button" className="secondary-button" disabled={!!busy||!!savingTeam||data.canExport===false} onClick={()=>void download("xlsx")}>Download Excel</button>
                <button type="button" className="secondary-button" disabled={!!busy||!!savingTeam} onClick={()=>void downloadAllSquadsZip()}>Download Squad Cards (.zip)</button>
                <button type="button" className="secondary-button" disabled={!!busy||!!savingTeam||data.canExport===false} onClick={()=>void downloadAllSquadsZip(true)}>Download Complete Results (.zip)</button>
              </div>
            </details>
          </>}
          <Link href="/archive" className="secondary-button">My auctions</Link>
        </div>
        {data?.canExport===false&&<p className="championship-context">PDF, Excel and complete package downloads require participant or authorized viewer access. Public results and result images remain available.</p>}
        {shareStatus&&<p role="status">{shareStatus}</p>}
        {shareFallback&&<textarea className="championship-share-text" aria-label="Result summary to copy" readOnly value={shareFallback} rows={6} onFocus={e=>e.currentTarget.select()}/>}
        {busy&&<p role="status">Preparing {busy.toUpperCase()}…</p>}
        {error&&(
          <div className="arena-empty-card" role="alert" style={{maxWidth:"100%",alignItems:"flex-start",textAlign:"left",marginTop:8}}>
            <strong>{error}</strong>
            <p style={{margin:0,fontSize:13,color:"var(--muted)"}}>
              {isStarterOrTest
                ?"This is a temporary starter/test room, so its results reset when the server restarts or the session is cleared. Standard multiplayer rooms retain finalized results for 14 days."
                :"Completed multiplayer archives are retained for 14 days after an auction finishes, or may be unavailable if the room was disbanded."}
            </p>
            <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
              <button type="button" className="secondary-button" onClick={()=>setRetry(n=>n+1)}>Retry</button>
              <Link href="/" className="primary-cta">Open Lobby</Link>
            </div>
          </div>
        )}
        {!data&&!error&&<p role="status">Loading finalized results…</p>}
      </header>

      {data&&<>
        <ChampionshipSummary result={data.result} standings={data.rankings}/>
        <nav className="results-jump" aria-label="Results sections"><a href="#results-standings">Standings</a><a href="#results-insights">Analysis</a><a href="#results-squads">Squads</a><a href="#results-trades">Trades</a></nav>
        <section className="arena-card archive-section">
          <h2 id="results-standings">Final standings</h2>
          <div className="archive-standings">
            {data.rankings.map(r=>(
              <div key={r.code} className="archive-rank">
                <strong>{r.rank?`${r.rank}.`:"Unranked ·"} {r.name}</strong>
                <span>{r.score}/100 · Grade {r.grade}</span>
                {r.manager&&<small>{r.manager}</small>}
                {r.verifiedPlayers!==undefined&&<small>Verified evidence: {r.verifiedPlayers}/{r.playersCount} players</small>}
                {r.breakdown&&<details className="championship-rank-detail"><summary>Why this score?</summary><ChampionshipBreakdown breakdown={r.breakdown}/>
                  {!!r.scoringLineup?.length&&<p><strong>{data.result?"Projected scoring lineup":"Projected XI"}:</strong> {r.scoringLineup.map(p=>p.name).join(", ")}</p>}
                  {!!r.strengths?.length&&<p>{r.strengths.join(" · ")}</p>}
                  {!!r.gaps?.length&&<p>{r.gaps.join(" · ")}</p>}
                </details>}
              </div>
            ))}
          </div>
        </section>

        <ResultsInsights key={data.roomId} data={data}/>
        <h2 id="results-squads">Franchise squads</h2>
        <section className="archive-grid">
          {data.teams.map(t=>{
            const franchise=toFranchise(t);
            const rank=data.rankings.find(r=>r.code===t.code);
            const xiIds=new Set(t.lineup.map(p=>p.id));
            const osCount=t.squad.filter(p=>p.overseas).length;
            return (
              <article key={t.code} className="arena-card archive-section">
                <div className="archive-team-head">
                  <div className="archive-team-brand">
                    <TeamLogo code={t.code} team={franchise} size="md" rounded="circle"/>
                    <div>
                      <h2>{t.name}</h2>
                      <small>{t.manager?`${t.code} (${t.manager})`:t.code}{rank?.rank?` · #${rank.rank} (${rank.grade})`:""}</small>
                    </div>
                  </div>
                  <button type="button" className="secondary-button" disabled={!!savingTeam||!!busy} onClick={()=>void saveTeamSheet(t)} title="Download squad sheet image with player portraits">
                    <Download size={14}/> {savingTeam===t.code?"Saving…":"Save Squad PNG"}
                  </button>
                </div>

                <div className="archive-team-kpis">
                  <span className="archive-kpi-pill">{t.squad.length}{t.maxSquadSize!==undefined?`/${t.maxSquadSize}`:""} Players</span>
                  <span className="archive-kpi-pill">{osCount}{t.maxOverseasPlayers!==undefined?`/${t.maxOverseasPlayers}`:""} OS</span>
                  <span className="archive-kpi-pill">Spent {formatMoney(t.spentLakh)}</span>
                  <span className="archive-kpi-pill">Left {formatMoney(t.purseLakh)}</span>
                </div>

                {rank?.breakdown&&<details><summary>Franchise report · {rank.score.toFixed(1)}/100</summary><ChampionshipBreakdown breakdown={rank.breakdown}/>{rank.verifiedPlayers!==undefined&&<p>Verified evidence: {rank.verifiedPlayers}/{rank.playersCount} players</p>}{!!rank.strengths?.length&&<p><strong>Strengths:</strong> {rank.strengths.join(" · ")}</p>}{!!rank.gaps?.length&&<p><strong>Improvement areas:</strong> {rank.gaps.join(" · ")}</p>}</details>}
                <details>
                  <summary>Squad roster ({t.squad.length})</summary>
                  {t.squad.length===0?<p>No players acquired.</p>:(
                    <div className="archive-squad-list">
                      {t.squad.map(p=>(
                        <div key={p.id} className="archive-player-row">
                          <PlayerAvatar playerName={p.name} imageUrl={p.imageUrl} className="archive-player-avatar"/>
                          <div className="archive-player-meta">
                            <strong>
                              {p.name}
                              {xiIds.has(p.id)&&<span className="archive-xi-badge">XI</span>}
                            </strong>
                            <small>{p.role} · {p.country}{p.overseas?" · Overseas":""}</small>
                          </div>
                          <span className="archive-player-price">{formatMoney(p.priceLakh)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </details>

                <details>
                  <summary>Playing XI · {t.lineupStatus}</summary>
                  {t.lineup.length===0?<p>No Playing XI saved for this franchise.</p>:(
                    <div className="archive-squad-list">
                      {t.lineup.map((p,i)=>(
                        <div key={p.id} className="archive-player-row">
                          <PlayerAvatar playerName={p.name} imageUrl={p.imageUrl} className="archive-player-avatar"/>
                          <div className="archive-player-meta">
                            <strong>#{i+1} {p.name}</strong>
                            <small>{p.role}{p.overseas?" · Overseas":""}</small>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </details>
              </article>
            );
          })}
        </section>

        <section className="arena-card archive-section">
          <h2 id="results-trades">Recorded trades</h2>
          {data.trades.length?data.trades.map((t,i)=><p key={i}>{t.player} · {t.priceLakh===0?"No cash compensation":t.cashPayer&&t.cashRecipient?`${t.cashPayer} pays ${t.cashRecipient} ${formatMoney(t.priceLakh)}`:`${t.from} → ${t.to} · ${formatMoney(t.priceLakh)}`}</p>):<p>No completed trades recorded.</p>}
        </section>
      </>}
    </main>
  );
}
