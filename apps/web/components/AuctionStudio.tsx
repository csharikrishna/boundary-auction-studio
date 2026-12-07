"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { io, type Socket } from "socket.io-client";
import type { CSSProperties } from "react";
import {
  Activity, ArrowUpRight, Camera, CheckCircle2, ChevronDown, CircleDot, Clock3, Gavel,
  Moon, Play, RefreshCw, ShieldCheck, Signal, SkipForward, Sun, Trophy, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { api, API_URL, SOCKET_URL } from "../lib/api";
import type { CurrentAuction, DashboardSummary, PlayerImageStatus, Purchase, RoomState, TeamSummary } from "../lib/types";
import ImageReviewPanel from "./ImageReviewPanel";
import PlayerImageGallery from "./PlayerImageGallery";

const ROOM_ID = "STARTER";
const TEAM_COLORS: Record<string, string> = {
  MI: "#2d75d5", CSK: "#e5b90b", RCB: "#dc5353", KKR: "#8154bd", DC: "#168cbb",
  PBKS: "#d84755", RR: "#c74591", SRH: "#e87827", GT: "#3c83c9", LSG: "#50a99e",
};

const defaultSummary: DashboardSummary = {
  players: 466, processed: 286, sold: 231, unsold: 55, notReached: 180, teams: 10,
  totalSpendCrore: 1111.95, totalBids: 5104,
  topPurchase: { playerName: "Virat Kohli", teamCode: "SRH", priceCrore: 23.75 },
};

function crore(lakh: number) {
  return `₹${(lakh / 100).toFixed(2)} Cr`;
}

function timeLeft(deadlineAt?: number, now = Date.now()) {
  if (!deadlineAt) return 0;
  return Math.max(0, Math.ceil((deadlineAt - now) / 1000));
}

function StatCard({ icon: Icon, label, value, detail }: { icon: LucideIcon; label: string; value: string; detail: string }) {
  return (
    <div className="stat-card">
      <div className="stat-top"><span className="stat-icon"><Icon size={17} /></span><span className="stat-label">{label}</span><ArrowUpRight size={15} className="muted-icon" /></div>
      <div className="stat-value">{value}</div>
      <div className="stat-detail">{detail}</div>
    </div>
  );
}

function TeamAvatar({ code }: { code: string }) {
  return <span className="team-avatar" style={{ "--team-color": TEAM_COLORS[code] || "#6d7a73" } as CSSProperties}>{code.slice(0, 1)}</span>;
}

export default function AuctionStudio() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [summary, setSummary] = useState<DashboardSummary>(defaultSummary);
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [selectedTeam, setSelectedTeam] = useState("PBKS");
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [apiReady, setApiReady] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importMessage, setImportMessage] = useState("");
  const [imageStatus, setImageStatus] = useState<PlayerImageStatus | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [imageRevision, setImageRevision] = useState(0);
  const workbookInput = useRef<HTMLInputElement>(null);
  const themeReadyRef = useRef(false);

  const handleManifestUpdated = useCallback((totals: PlayerImageStatus["totals"]) => {
    setImageStatus((prev) => ({ totals, generatedAt: prev?.generatedAt || new Date().toISOString() }));
    setImageRevision((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const saved = window.localStorage.getItem("boundary-theme");
    if (saved === "light" || saved === "dark") setTheme(saved);
    themeReadyRef.current = true;
  }, []);

  useEffect(() => {
    if (!themeReadyRef.current) return;
    window.localStorage.setItem("boundary-theme", theme);
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const refresh = useCallback(async () => {
    try {
      const [dash, teamList, buys, roomState, mediaStatus] = await Promise.all([
        api.summary(), api.teams(), api.purchases(), api.room(ROOM_ID), api.playerImageStatus(),
      ]);
      setSummary(dash);
      setTeams(teamList);
      setPurchases(buys);
      setRoom(roomState);
      setImageStatus(mediaStatus);
      setApiReady(true);
    } catch {
      setApiReady(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const socket: Socket = io(SOCKET_URL, { transports: ["websocket", "polling"], reconnectionAttempts: 8 });
    socket.on("connect", () => {
      setConnected(true);
      socket.emit("room:join", { roomId: ROOM_ID });
    });
    socket.on("disconnect", () => setConnected(false));
    socket.on("room:state", (state: RoomState) => setRoom(state));
    socket.on("room:error", (error: { message?: string }) => setToast(error.message || "Room connection error."));
    return () => { socket.disconnect(); };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const currentAuction: CurrentAuction | null = room?.currentAuction || null;
  const selectedFranchise = room?.teams.find((team) => team.code === selectedTeam);
  const remaining = timeLeft(currentAuction?.deadlineAt, now);
  const progress = currentAuction && room ? Math.min(100, Math.max(0, (remaining / room.settings.bidTimerSeconds) * 100)) : 100;
  const historicalTeam = teams.find((team) => team.code === selectedTeam);
  const nextBidLakh = currentAuction
    ? (currentAuction.highestTeamCode ? currentAuction.currentBidLakh + (room?.settings.bidIncrementLakh || 20) : currentAuction.player.basePrice)
    : 0;
  const canBid = room?.status === "active" && !!currentAuction && currentAuction.status === "active" && !!selectedFranchise &&
    selectedFranchise.purseLakh >= nextBidLakh && selectedFranchise.squad.length < selectedFranchise.maxSquadSize &&
    (!currentAuction.player.isOverseas || selectedFranchise.squad.filter((player) => player.isOverseas).length < selectedFranchise.maxOverseasPlayers);

  const latestActivity = useMemo(() => room?.events?.slice(0, 5) || [], [room?.events]);

  const runAction = async (action: () => Promise<RoomState>, success: string) => {
    setBusy(true);
    try {
      const updated = await action();
      setRoom(updated);
      setToast(success);
    } catch (error) {
      setToast(error instanceof Error ? error.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleStart = () => runAction(() => api.start(ROOM_ID), "Auction started.");
  const handleBid = () => {
    const lot = room?.currentAuction;
    if (lot) void runAction(() => api.bid(ROOM_ID, selectedTeam, lot.player.id, lot.nextBidLakh ?? lot.player.basePrice), `${selectedTeam} bid placed.`);
  };
  const handleNext = () => runAction(() => api.next(ROOM_ID), "Next player loaded.");
  const handleWorkbookUpload = async (file?: File) => {
    if (!file) return;
    setImportBusy(true);
    setImportMessage("");
    try {
      const form = new FormData();
      form.append("file", file);
      const response = await fetch(`${API_URL}/api/admin/import-xlsx`, { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Workbook validation failed.");
      const warning = Array.isArray(result.warnings) && result.warnings.length ? ` ${result.warnings.join(" ")}` : "";
      setImportMessage(`${result.message}${warning}`);
    } catch (error) {
      setImportMessage(error instanceof Error ? error.message : "Workbook validation failed.");
    } finally {
      setImportBusy(false);
      if (workbookInput.current) workbookInput.current.value = "";
    }
  };

  return (
    <main className="app-shell" data-theme={theme}>
      <aside className="sidebar">
        <a className="brand" href="#top" aria-label="Boundary home">
          <span className="brand-mark"><span /></span>
          <span className="brand-copy"><strong>BOUNDARY</strong><small>AUCTION STUDIO</small></span>
        </a>
        <div className="sidebar-section-label">WORKSPACE</div>
        <nav className="side-nav">
          <Link className="nav-item" href="/"><Gavel size={17}/><span>Play Auction Game</span></Link>
          <a className="nav-item active" href="#overview"><Activity size={17}/><span>Overview</span><i /></a>
          <a className="nav-item" href="#live-auction"><Gavel size={17}/><span>Live auction</span></a>
          <a className="nav-item" href="#franchises"><ShieldCheck size={17}/><span>Franchises</span></a>
          <a className="nav-item" href="#market"><Trophy size={17}/><span>Market activity</span></a>
        </nav>
        <div className="sidebar-section-label data-label">DATA & TOOLS</div>
        <div className="side-resource">
          <span className="resource-icon"><Users size={16}/></span>
          <div><strong>Player database</strong><small>{summary.players} indexed players</small></div>
          <span className="resource-dot"/>
        </div>
        <div className="side-resource">
          <span className="resource-icon"><Wallet size={16}/></span>
          <div><strong>Auction archive</strong><small>{summary.sold} recorded purchases</small></div>
          <span className="resource-dot"/>
        </div>
        <a
          className="side-resource side-resource-link"
          href="#image-library"
          onClick={() => setReviewOpen(true)}
        >
          <span className="resource-icon"><Camera size={16}/></span>
          <div><strong>Player image library</strong><small>Review up to 5 photos per player</small></div>
          <span className="resource-dot"/>
        </a>
        <div className="sidebar-bottom">
          <div className="environment-card">
            <div className="environment-head"><span className="pulse-dot"/> DATASET CONNECTED</div>
            <strong>R6Y88C · Historical seed</strong>
            <small>Imported from your auction capture</small>
          </div>
          <div className="profile-row"><span className="profile-avatar">A</span><div><strong>Auction Admin</strong><small>Local workspace</small></div><ChevronDown size={15}/></div>
        </div>
      </aside>

      <section className="main-area" id="top">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>Overview</strong></div>
          <div className="topbar-actions">
            <span className={`connection-pill ${connected ? "online" : "offline"}`}><span/> {connected ? "REALTIME CONNECTED" : "CONNECTING"}</span>
            <button className="theme-toggle" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label="Toggle light and dark theme">
              {theme === "dark" ? <Sun size={17}/> : <Moon size={17}/>}<span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
            </button>
            <button className="icon-button" onClick={() => void refresh()} aria-label="Refresh data"><RefreshCw size={16}/></button>
          </div>
        </header>

        <div className="content-wrap" id="overview">
          <div className="page-heading">
            <div>
              <div className="eyebrow"><span className="eyebrow-line"/> FRANCHISE MANAGEMENT PLATFORM</div>
              <h1>Build your franchise.<br/><em>Win the auction.</em></h1>
              <p className="page-subtitle">Your command center for live bidding, squad strategy and auction intelligence.</p>
            </div>
            <div className="heading-meta"><span className="room-chip"><span className="room-chip-dot"/> DEMO ROOM <b>{ROOM_ID}</b></span><span className="session-note">{apiReady ? "API data synced" : "Preview mode · API offline"}</span></div>
          </div>

          <div className="stats-grid">
            <StatCard icon={Users} label="PLAYER POOL" value={summary.players.toLocaleString("en-IN")} detail={`${summary.processed} players reached in source auction`} />
            <StatCard icon={Gavel} label="PLAYERS SOLD" value={summary.sold.toLocaleString("en-IN")} detail={`${summary.unsold} unsold · ${summary.notReached} not reached`} />
            <StatCard icon={Wallet} label="TOTAL SPEND" value={`₹${summary.totalSpendCrore.toFixed(2)} Cr`} detail={`${summary.totalBids.toLocaleString("en-IN")} recorded bids`} />
            <StatCard icon={Trophy} label="FRANCHISES" value={String(summary.teams)} detail="10 teams in the historical auction" />
          </div>

          <div className="section-header live-section-heading" id="live-auction">
            <div><div className="section-kicker">THE AUCTION FLOOR</div><h2>Live auction room</h2></div>
            <div className="live-heading-right"><span className={`live-indicator ${room?.status === "active" ? "is-live" : ""}`}><span/>{room?.status === "active" ? "LIVE BIDDING" : room?.status === "complete" ? "COMPLETED" : room?.status === "ready" ? "PLAYER CLOSED" : "READY TO START"}</span><span className="room-id-small">ROOM / {ROOM_ID}</span></div>
          </div>

          <div className="auction-layout">
            <section className="auction-card">
              <div className="auction-card-top"><div className="auction-label"><span className="auction-live-dot"/> {room?.status === "active" ? "BIDDING IN PROGRESS" : "AUCTION CONTROL"}</div><div className="auction-mode">MEGA AUCTION <span>•</span> 2027 SIMULATION</div></div>
              {room?.status === "complete" ? (
                <div className="empty-auction"><div className="empty-icon"><CheckCircle2 size={24}/></div><h3>Auction complete</h3><p>The demo queue has reached the end. Restart the API server to reset the STARTER room, or create a new room through the API.</p></div>
              ) : currentAuction ? (
                <>
                  <div className="player-spotlight">
                    <PlayerImageGallery playerId={currentAuction.player.id} playerName={currentAuction.player.name} refreshKey={imageRevision}/>
                    <div className="player-copy"><div className="player-tags"><span>{currentAuction.player.role.toUpperCase()}</span><span>{currentAuction.player.country}</span>{currentAuction.player.isOverseas && <span className="overseas-tag">OVERSEAS</span>}</div><h3>{currentAuction.player.name}</h3><p>{currentAuction.player.set} <span>·</span> {currentAuction.player.isCapped ? "Capped" : "Uncapped"}</p></div>
                    <div className="base-price"><small>BASE PRICE</small><strong>{crore(currentAuction.player.basePrice)}</strong></div>
                  </div>
                  <div className="bid-board">
                    <div><small>{currentAuction.highestTeamCode ? "HIGHEST BID" : "OPENING BID"}</small><strong>{crore(currentAuction.currentBidLakh)}</strong><span>{currentAuction.highestTeamCode ? `${currentAuction.highestTeamCode} is leading` : "No bids yet"}</span></div>
                    <div className={`timer-dial ${remaining <= 5 && room?.status === "active" ? "timer-warning" : ""}`}><Clock3 size={16}/><strong>{String(remaining).padStart(2, "0")}</strong><small>SECONDS</small></div>
                  </div>
                  <div className="timer-track"><span style={{ width: `${progress}%` }}/></div>
                  {room?.status === "active" ? (
                    <button className="primary-bid-button" disabled={!canBid || busy} onClick={handleBid}><Gavel size={18}/><span>BID {crore(nextBidLakh)}</span><kbd>ENTER</kbd></button>
                  ) : room?.status === "ready" ? (
                    <div className="closed-actions"><span className={`result-chip ${currentAuction.status}`}>{currentAuction.status === "sold" ? "SOLD" : "UNSOLD"} · {currentAuction.player.name}</span><button className="primary-bid-button" disabled={busy} onClick={handleNext}><SkipForward size={18}/> NEXT PLAYER</button></div>
                  ) : (
                    <button className="primary-bid-button start-button" disabled={busy} onClick={handleStart}><Play size={18} fill="currentColor"/> START DEMO AUCTION</button>
                  )}
                  <div className="auction-footnote"><ShieldCheck size={14}/> Server-authoritative bidding · {room?.settings.bidIncrementLakh ? `₹${room.settings.bidIncrementLakh}L bid increment` : "Validated bids"} · {room?.settings.maxOverseasPlayers || 8} overseas slots</div>
                </>
              ) : (
                <div className="empty-auction"><div className="empty-icon"><Gavel size={24}/></div><h3>Ready when you are</h3><p>Start the demo auction to load the first player from the imported player pool.</p><button className="primary-bid-button start-button" onClick={handleStart}><Play size={18} fill="currentColor"/> START DEMO AUCTION</button></div>
              )}
            </section>

            <aside className="franchise-card">
              <div className="franchise-card-header"><div><div className="section-kicker">YOUR FRANCHISE</div><h3>Team command</h3></div><span className="franchise-status"><span/> ACTIVE</span></div>
              <label className="select-label" htmlFor="franchise-select">SELECT FRANCHISE</label>
              <div className="team-select-wrap"><TeamAvatar code={selectedTeam}/><select id="franchise-select" value={selectedTeam} onChange={(e) => setSelectedTeam(e.target.value)}>{(room?.teams || []).map((team) => <option key={team.code} value={team.code}>{team.name} ({team.code})</option>)}</select><ChevronDown size={16}/></div>
              <div className="purse-panel"><div><span>AVAILABLE PURSE</span><strong>{selectedFranchise ? crore(selectedFranchise.purseLakh) : "₹120.00 Cr"}</strong></div><Wallet size={19}/></div>
              <div className="budget-meta"><span>Budget utilization</span><strong>{selectedFranchise ? `${((selectedFranchise.spentLakh / room!.settings.startingPurseLakh) * 100).toFixed(1)}%` : "0%"}</strong></div>
              <div className="budget-track"><span style={{ width: `${selectedFranchise && room ? Math.min(100, selectedFranchise.spentLakh / room.settings.startingPurseLakh * 100) : 0}%` }}/></div>
              <div className="squad-metrics"><div><small>SQUAD SIZE</small><strong>{selectedFranchise?.squad.length || 0}<i> / {room?.settings.maxSquadSize || 25}</i></strong></div><div><small>OVERSEAS</small><strong>{selectedFranchise?.squad.filter((p) => p.isOverseas).length || 0}<i> / {room?.settings.maxOverseasPlayers || 8}</i></strong></div></div>
              <div className="squad-preview"><div className="squad-preview-head"><span>RECENT SIGNINGS</span><span>{selectedFranchise?.squad.length || 0} PLAYERS</span></div>{selectedFranchise?.squad.length ? selectedFranchise.squad.slice(-4).reverse().map((player) => <div className="squad-preview-row" key={player.playerId}><span>{player.playerName}</span><small>{player.role}</small><strong>{crore(player.priceLakh)}</strong></div>) : <div className="squad-empty">No players signed yet. Winning bids will appear here.</div>}</div>
              <div className="franchise-footer"><span>Historical spend</span><strong>{historicalTeam ? `₹${historicalTeam.spentCrore.toFixed(2)} Cr` : "—"}</strong></div>
              <div className="franchise-hint">Demo room uses a fresh purse and squad. Historical numbers are shown separately below.</div>
            </aside>
          </div>

          <div className="lower-grid">
            <section className="panel franchise-panel" id="franchises">
              <div className="panel-heading"><div><div className="section-kicker">HISTORICAL SNAPSHOT</div><h3>Franchise standings</h3></div><a href="#market">View market <ArrowUpRight size={14}/></a></div>
              <div className="team-table-head"><span>FRANCHISE</span><span>PLAYERS</span><span>SPENT</span><span>REMAINING</span></div>
              <div className="team-table">{teams.map((team) => <div className={`team-row ${selectedTeam === team.code ? "team-row-selected" : ""}`} key={team.code} onClick={() => setSelectedTeam(team.code)} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setSelectedTeam(team.code)}><div className="team-name-cell"><TeamAvatar code={team.code}/><div><strong>{team.name}</strong><small>{team.code}</small></div></div><strong className="team-number">{team.playersBought}<small>/25</small></strong><strong className="team-money">₹{team.spentCrore.toFixed(2)} Cr</strong><strong className={`team-money ${team.remainingCrore < 1 ? "low-purse" : "positive"}`}>₹{team.remainingCrore.toFixed(2)} Cr</strong></div>)}</div>
              <div className="panel-footnote">Historical R6Y88C results · Selection changes your demo bidding franchise.</div>
            </section>

            <section className="panel activity-panel" id="market">
              <div className="panel-heading"><div><div className="section-kicker">LIVE ROOM FEED</div><h3>Recent activity</h3></div><span className="activity-count"><CircleDot size={12}/>{latestActivity.length || 0} EVENTS</span></div>
              {latestActivity.length ? <div className="activity-list">{latestActivity.map((event) => <div className="activity-item" key={event.id}><span className={`activity-symbol ${event.type.toLowerCase().replaceAll("_", "-")}`}><Activity size={14}/></span><div><strong>{event.message}</strong><small>{new Date(event.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</small></div></div>)}</div> : <div className="activity-empty"><Activity size={22}/><p>Room events will appear here as the auction runs.</p></div>}
              <div className="activity-divider"/>
              <div className="top-purchase"><div className="top-purchase-badge"><Trophy size={16}/></div><div><small>HIGHEST HISTORICAL PURCHASE</small><strong>{summary.topPurchase?.playerName || "No purchase yet"}</strong><span>{summary.topPurchase ? `${summary.topPurchase.teamCode} · ₹${summary.topPurchase.priceCrore.toFixed(2)} Cr` : "Awaiting auction data"}</span></div><ArrowUpRight size={16}/></div>
            </section>
          </div>

          <section className="panel purchase-panel">
            <div className="panel-heading"><div><div className="section-kicker">MARKET INTELLIGENCE</div><h3>Top recorded purchases</h3></div><span className="source-label"><Signal size={14}/> SOURCE: R6Y88C</span></div>
            <div className="purchase-grid">{purchases.slice(0, 8).map((purchase, index) => <div className="purchase-tile" key={`${purchase.playerId}-${purchase.teamCode}`}><span className="purchase-rank">{String(index + 1).padStart(2, "0")}</span><div className="purchase-player"><strong>{purchase.playerName}</strong><small>{purchase.role} · {purchase.auctionSet}</small></div><div className="purchase-team"><TeamAvatar code={purchase.teamCode}/><span>{purchase.teamCode}</span></div><strong className="purchase-price">₹{purchase.priceCrore.toFixed(2)} Cr</strong></div>)}</div>
          </section>

          <section className="panel import-panel">
            <div className="import-copy"><div className="section-kicker">DATA PIPELINE</div><h3>Validate an auction workbook</h3><p>Upload an Excel results file to inspect its purchase rows and team-summary reconciliation. This preview never overwrites the canonical seed automatically.</p>{importMessage && <div className="import-result">{importMessage}</div>}</div>
            <input ref={workbookInput} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(event) => void handleWorkbookUpload(event.target.files?.[0])}/>
            <button className="secondary-button" disabled={importBusy} onClick={() => workbookInput.current?.click()}>{importBusy ? <RefreshCw size={15} className="spin-icon"/> : <Wallet size={15}/>} {importBusy ? "VALIDATING..." : "VALIDATE .XLSX"}</button>
          </section>

          <section className="panel image-library-panel-wrap" id="image-library">
            <div className="image-library-panel">
              <div className="image-library-copy">
                <div className="section-kicker">MEDIA ENRICHMENT & REVIEW</div>
                <h3>Player image library</h3>
                <p>Five ranked photo slots per player, with local caching and source/licence attribution. Inspect candidates, reject wrong identities, approve licences, and choose primary portraits before the auction.</p>
                <div className="image-library-actions">
                  <code>npm run images:scrape -- --all</code>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setReviewOpen((open) => !open)}
                  >
                    <Camera size={14} /> {reviewOpen ? "HIDE IMAGE REVIEW" : "OPEN IMAGE REVIEW"}
                  </button>
                </div>
              </div>
              <div className="image-library-stats">
                <strong>{(imageStatus?.totals.withImages || 0).toLocaleString("en-IN")} <span>/ {summary.players}</span></strong>
                <small>players with image candidates</small>
                <div className="image-library-track"><span style={{ width: `${summary.players ? Math.min(100, ((imageStatus?.totals.withImages || 0) / summary.players) * 100) : 0}%` }}/></div>
                <small>{(imageStatus?.totals.downloaded || 0).toLocaleString("en-IN")} locally cached · {(imageStatus?.totals.pending ?? summary.players).toLocaleString("en-IN")} pending</small>
              </div>
            </div>
            {reviewOpen && <ImageReviewPanel onManifestUpdated={handleManifestUpdated} />}
          </section>

          <footer className="app-footer"><span>BOUNDARY AUCTION STUDIO <b>·</b> STARTER BUILD 0.2.1</span><span>Built for competitive drafts <b>·</b> Light & dark themes</span></footer>
        </div>
      </section>
      {toast && <div className="toast-message"><CheckCircle2 size={16}/>{toast}</div>}
      <div className="corner-connection"><span className={apiReady ? "connected" : ""}/>{apiReady ? "API SYNCED" : `API · ${API_URL.replace("http://", "")}`}</div>
    </main>
  );
}
