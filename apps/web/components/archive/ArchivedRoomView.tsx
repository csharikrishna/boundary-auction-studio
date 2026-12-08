"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
import {Download} from "lucide-react";
import {api,type ArchiveResult} from "../../lib/api";
import {downloadSquadCardPng,renderSquadCardBlob} from "../../lib/squadCard";
import {buildZipBlob} from "../../lib/zipClient";
import {formatMoney} from "../../lib/teams";
import type {Franchise} from "../../lib/types";
import {PlayerAvatar} from "../auction/PlayerAvatar";
import {TeamLogo} from "../auction/TeamLogo";

export function ArchivedRoomView({roomId}:{roomId:string}){
  const [data,setData]=useState<ArchiveResult|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(""),[savingTeam,setSavingTeam]=useState(""),[retry,setRetry]=useState(0),[theme,setTheme]=useState<"light"|"dark">("light");
  useEffect(()=>{try{if(localStorage.getItem("boundary-theme")==="dark")setTheme("dark");}catch{}},[]);
  useEffect(()=>{let alive=true;setError("");setData(null);api.archive(roomId).then(d=>{if(alive)setData(d);}).catch(e=>{if(alive)setError(e.message);});return()=>{alive=false;};},[roomId,retry]);
  const download=async(format:"pdf"|"xlsx")=>{setBusy(format);setError("");try{await api.exportArchive(roomId,format);}catch(e){setError(e instanceof Error?e.message:"Export failed");}finally{setBusy("");}};

  const downloadAllSquadsZip=async()=>{
    if(!data)return;
    setBusy("zip");setError("");
    try{
      const entries:Array<{name:string;data:Uint8Array}>=[];
      for(const t of data.teams){
        const blob=await renderSquadCardBlob(toFranchise(t),roomId);
        if(blob)entries.push({name:`${t.code}-${roomId}-squad.png`,data:new Uint8Array(await blob.arrayBuffer())});
      }
      if(!entries.length)throw new Error("No squad cards available to package.");
      const zip=buildZipBlob(entries);
      const url=URL.createObjectURL(zip);
      const a=document.createElement("a");a.href=url;a.download=`Boundary-${roomId}-Squad-Cards.zip`;a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){
      setError(e instanceof Error?e.message:"ZIP export failed");
    }finally{
      setBusy("");
    }
  };

  const toFranchise=(team:ArchiveResult["teams"][number]):Franchise=>({
    code:team.code,
    name:team.name,
    color:team.color,
    purseLakh:team.purseLakh,
    spentLakh:team.spentLakh,
    maxSquadSize:team.maxSquadSize??25,
    maxOverseasPlayers:team.maxOverseasPlayers??8,
    ownerName:team.manager||null,
    playingXI:team.lineup.map(p=>p.id),
    squad:team.squad.map((p,idx)=>({
      playerIndex:idx+1,
      playerId:p.id,
      playerName:p.name,
      teamName:team.name,
      teamCode:team.code,
      role:p.role,
      priceLakh:p.priceLakh,
      priceCrore:p.priceLakh/100,
      basePriceLakh:p.priceLakh,
      basePriceCrore:p.priceLakh/100,
      bidCount:1,
      country:p.country,
      isOverseas:p.overseas,
      isCapped:true,
      auctionSet:"",
      primaryImage:p.imageUrl?{url:p.imageUrl,sourceUrl:p.imageUrl,provider:"Boundary Archive",attribution:"Boundary Archive"}:null,
    })),
  });

  const saveTeamSheet=async(team:ArchiveResult["teams"][number])=>{
    setSavingTeam(team.code);
    try{
      await downloadSquadCardPng(toFranchise(team),roomId);
    }finally{
      setSavingTeam("");
    }
  };

  return (
    <main className="arena-shell archive-page" data-theme={theme}>
      <header className="arena-card archive-section">
        <span className="section-kicker">BOUNDARY · FINAL RESULTS</span>
        <h1>Completed auction · {roomId}</h1>
        <p>Read-only finalized results. {data?.expiresAt&&"Available until "+new Date(data.expiresAt).toLocaleDateString()}</p>
        <div className="archive-actions">
          <Link href="/" className="secondary-button">Lobby</Link>
          <Link href="/archive" className="secondary-button">My auctions</Link>
          {data&&<>
            <button type="button" className="primary-cta" disabled={!!busy} onClick={()=>void download("pdf")}>Download PDF</button>
            <button type="button" className="secondary-button" disabled={!!busy} onClick={()=>void download("xlsx")}>Download Excel</button>
            <button type="button" className="secondary-button" disabled={!!busy} onClick={()=>void downloadAllSquadsZip()}>Download Squad Cards (.zip)</button>
          </>}
        </div>
        {busy&&<p role="status">Preparing {busy.toUpperCase()}…</p>}
        {error&&<p role="alert">{error} <button type="button" className="secondary-button" onClick={()=>setRetry(n=>n+1)}>Retry</button></p>}
        {!data&&!error&&<p role="status">Loading finalized results…</p>}
      </header>

      {data&&<>
        <section className="arena-card archive-section">
          <h2>Final standings</h2>
          <div className="archive-standings">
            {data.rankings.map(r=>(
              <div key={r.code} className="archive-rank">
                <strong>{r.rank}. {r.name}</strong>
                <span>{r.score} · Grade {r.grade}</span>
              </div>
            ))}
          </div>
        </section>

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
                      <small>{t.manager?`${t.code} (${t.manager})`:t.code}{rank?` · #${rank.rank} (${rank.grade})`:""}</small>
                    </div>
                  </div>
                  <button type="button" className="secondary-button" disabled={savingTeam===t.code} onClick={()=>void saveTeamSheet(t)} title="Download squad sheet image with player portraits">
                    <Download size={14}/> {savingTeam===t.code?"Saving…":"Save Squad PNG"}
                  </button>
                </div>

                <div className="archive-team-kpis">
                  <span className="archive-kpi-pill">{t.squad.length}/{t.maxSquadSize??25} Players</span>
                  <span className="archive-kpi-pill">{osCount}/{t.maxOverseasPlayers??8} OS</span>
                  <span className="archive-kpi-pill">Spent {formatMoney(t.spentLakh)}</span>
                  <span className="archive-kpi-pill">Left {formatMoney(t.purseLakh)}</span>
                </div>

                <details open>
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
          <h2>Recorded trades</h2>
          {data.trades.length?data.trades.map((t,i)=><p key={i}>{t.player} · {t.priceLakh===0?"No cash compensation":t.cashPayer&&t.cashRecipient?`${t.cashPayer} pays ${t.cashRecipient} ${formatMoney(t.priceLakh)}`:`${t.from} → ${t.to} · ${formatMoney(t.priceLakh)}`}</p>):<p>No completed trades recorded.</p>}
        </section>
      </>}
    </main>
  );
}
