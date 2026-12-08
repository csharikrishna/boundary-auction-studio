"use client";

import { useState } from "react";
import { ArrowLeftRight, Search, Star, X } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import type { RoomPoolItem } from "../../lib/types";
import { formatMoney,teamManagerLabel } from "../../lib/teams";
import { PlayerAvatar } from "./PlayerAvatar";

export function PoolBrowserPanel({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    liveStats,
    poolData,
    poolLoading,
    poolStatus,
    setPoolStatus,
    poolCategory,
    setPoolCategory,
    poolSearch,
    setPoolSearch,
    poolSortBy,
    setPoolSortBy,
    poolPage,
    setPoolPage,
    watchlistIds,
    toggleWatchlist,
    setDossierPlayer,poolSet,setPoolSet,poolOrigin,setPoolOrigin,poolCapped,setPoolCapped,shortlistOnly,setShortlistOnly,teamLookup,
  } = ctrl;

  const [compareItems, setCompareItems] = useState<RoomPoolItem[]>([]);
  const [setsExpanded, setSetsExpanded] = useState(false);

  if (!room) return null;
  const totalPages = poolData ? Math.max(1, Math.ceil(poolData.total / 24)) : 1;
  const displayedItems = poolData?.items || [];
  const sets=poolData?.sets??[];
  const currentSet=room.currentAuction?.player.set??poolData?.currentSet;
  const nextSet=poolData?.nextSet??room.upcomingPlayers?.find(p=>p.set!==currentSet)?.set;
  const currentGroup=sets.find(s=>s.name===currentSet);
  const currentDone = currentGroup ? currentGroup.sold + currentGroup.unsold : 0;
  const currentTotal = currentGroup?.total ?? 0;
  const currentPct = currentTotal > 0 ? Math.min(100, Math.round((currentDone / currentTotal) * 100)) : 0;

  const toggleCompare = (player: RoomPoolItem) => {
    setCompareItems((prev) => {
      if (prev.some((x) => x.id === player.id)) return prev.filter((x) => x.id !== player.id);
      if (prev.length >= 2) return [prev[1], player];
      return [...prev, player];
    });
  };

  return (
    <section className="arena-card pool-browser-card" aria-label="Room player pool and pending list">
      <div className="pool-set-hero">
        <div className="pool-set-hero-top">
          <div>
            <small style={{ textTransform: "uppercase" }}>Current auction set</small>
            <strong>{currentSet ?? "Auction not started"}</strong>
          </div>
          <span className="pool-mode-tag">{(room.settings.auctionMode || "mega").toUpperCase()} POOL · {room.queueLength}</span>
        </div>
        {currentGroup && (
          <div className="pool-set-progress">
            <div className="pool-set-progress-head">
              <span>Set progress · {currentGroup.pending} remaining</span>
              <strong>{currentDone} / {currentTotal}</strong>
            </div>
            <div className="pool-set-progress-track" aria-hidden="true">
              <div className="pool-set-progress-fill" style={{ width: `${currentPct}%` }} />
            </div>
          </div>
        )}
        <div className="pool-set-hero-foot">
          <span>Next set: <b>{nextSet ?? "No further set in queue"}</b></span>
          <div className="pool-set-hero-actions">
            <button type="button" className="pool-hero-btn" disabled={!currentSet} onClick={() => { setPoolSet(currentSet ?? ""); setPoolStatus("pending"); }}>
              View current set
            </button>
            {sets.length > 0 && (
              <button type="button" className="pool-hero-btn ghost" onClick={() => setSetsExpanded((v) => !v)}>
                {setsExpanded ? "Hide sets" : `Browse sets (${sets.length})`}
              </button>
            )}
          </div>
        </div>
      </div>

      {setsExpanded && sets.length > 0 && (
        <div className="pool-sets-directory" aria-label="Auction sets">
          <button type="button" className={`pool-set-card ${poolSet === "" ? "active" : ""}`} onClick={() => { setPoolSet(""); setSetsExpanded(false); }}>
            <div><strong>All sets in auction order</strong><small>{room.queueLength} total players</small></div>
            <span>View all</span>
          </button>
          {sets.map((s) => {
            const isCurrent = s.name === currentSet;
            const isNext = s.name === nextSet;
            const isDone = s.pending === 0;
            return (
              <button
                key={s.name}
                type="button"
                className={`pool-set-card ${poolSet === s.name ? "active" : ""}`}
                onClick={() => { setPoolSet(s.name); setSetsExpanded(false); }}
              >
                <div>
                  <strong>{s.name}</strong>
                  <small>{isCurrent ? "Current set" : isNext ? "Upcoming" : isDone ? "Completed" : `Lots #${s.firstLot}–${s.lastLot}`}</small>
                </div>
                <span>{s.pending > 0 ? `${s.pending}/${s.total} left` : `${s.sold} sold`}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="pool-browser-head">
        <div className="pool-search-box">
          <Search size={14} />
          <input
            type="search"
            value={poolSearch}
            onChange={(e) => setPoolSearch(e.target.value)}
            placeholder="Search player, set, spin/seam, country..."
            aria-label="Search players in room pool"
          />
          <select
            value={poolSortBy}
            onChange={(e) => setPoolSortBy(e.target.value as typeof poolSortBy)}
            aria-label="Sort player pool"
            style={{
              background: "var(--surface)",
              color: "var(--text)",
              border: "1px solid var(--border-strong)",
              borderRadius: 8,
              padding: "4px 8px",
              fontSize: 12,
            }}
          >
            <option value="order">Sort: Auction Order</option>
            <option value="base-desc">Base: High to Low</option>
            <option value="base-asc">Base: Low to High</option>
            <option value="matches">IPL Matches</option>
            <option value="name">Name A–Z</option>
          </select>
        </div>
        <div className="pool-facet-row">
          <select aria-label="Filter by auction set" value={poolSet} onChange={e=>setPoolSet(e.target.value)}><option value="">All sets ({sets.length})</option>{sets.map(s=><option key={s.name} value={s.name}>{s.name} · {s.pending}/{s.total}</option>)}</select>
          <select aria-label="Player origin" value={poolOrigin} onChange={e=>setPoolOrigin(e.target.value as typeof poolOrigin)}><option value="all">All players</option><option value="domestic">Domestic (Indian)</option><option value="overseas">Overseas</option></select>
          <div className="pool-chip-strip" role="group" aria-label="Capped filter">
            {( [["capped","Capped"],["uncapped","Uncapped"]] as const ).map(([val,label]) => (
              <button key={val} type="button" className={`queue-filter-btn ${poolCapped === val ? "active" : ""}`} onClick={() => setPoolCapped(poolCapped === val ? "all" : val)}>{label}</button>
            ))}
          </div>
        </div>
        <div className="pool-status-pills">
          {(
            [
              ["pending", "Pending", poolData?.counts.pending ?? liveStats.remainingCount],
              ["sold", "Sold", poolData?.counts.sold ?? liveStats.soldCount],
              ["unsold", "Unsold", poolData?.counts.unsold ?? liveStats.unsoldCount],
              ["all", "All", poolData?.counts.all ?? room.queueLength],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              className={`pool-pill ${poolStatus === key ? "active" : ""}`}
              onClick={() => setPoolStatus(key)}
            >
              {label} <b>{count}</b>
            </button>
          ))}
          <button
            type="button"
            className={`pool-pill ${shortlistOnly ? "active" : ""}`}
            aria-pressed={shortlistOnly}
            onClick={() => setShortlistOnly((v) => !v)}
          >
            ★ Shortlist <b>{watchlistIds.length}</b>
          </button>
          <span className="pool-lo-tag" style={{ marginLeft: "auto", alignSelf: "center", padding: "4px 8px", fontSize: 10 }}>
            {(room.settings.auctionMode || "mega").toUpperCase()} POOL · {room.queueLength} PLAYERS
          </span>
        </div>
      </div>

      <div className="pool-category-pills">
        {(
          [
            [
              "all",
              "All",
              poolData
                ? poolData.counts.batsmen +
                  poolData.counts.bowlers +
                  poolData.counts.allRounders +
                  poolData.counts.wicketkeepers
                : null,
            ],
            ["batsman", "Batsmen", poolData?.counts.batsmen],
            ["bowler", "Bowlers", poolData?.counts.bowlers],
            ["all-rounder", "All-Rounders", poolData?.counts.allRounders],
            ["wicket-keeper", "WK", poolData?.counts.wicketkeepers],
            ["spin", "Spin", poolData?.counts.spin],
            ["pace", "Fast/Pace", poolData?.counts.pace],
          ] as const
        ).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            className={`queue-filter-btn ${poolCategory === key ? "active" : ""}`}
            onClick={() => setPoolCategory(key)}
          >
            {label}
            {typeof count === "number" ? ` (${count})` : ""}
          </button>
        ))}
      </div>

      {compareItems.length > 0 && (
        <div
          className="arena-card"
          style={{ margin: "8px 0 10px", padding: "10px 12px", border: "1px solid var(--border-strong)" }}
          aria-label="Player comparison"
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <strong style={{ fontSize: 12 }}>
              Player Comparison ({compareItems.length}/2 selected)
            </strong>
            <button type="button" className="secondary-button" onClick={() => setCompareItems([])}>
              <X size={12} /> Clear
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: compareItems.length === 2 ? "1fr 1fr" : "1fr", gap: 10 }}>
            {compareItems.map((cp) => (
              <div key={cp.id} style={{ padding: 8, borderRadius: 8, background: "var(--surface-2, rgba(255,255,255,0.03))" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <strong style={{ fontSize: 13 }}>{cp.name}</strong>
                  <span className="pool-badge pending">Base {formatMoney(cp.basePrice)}</span>
                </div>
                <small style={{ display: "block", color: "var(--muted)", marginTop: 4 }}>
                  {cp.specialization || cp.role} · {cp.country} {cp.isOverseas ? "(OS)" : ""}
                </small>
                <small style={{ display: "block", color: "var(--muted)", marginTop: 2 }}>
                  {cp.battingStyle || "—"} {cp.bowlingStyle ? `· ${cp.bowlingStyle}` : ""}
                  {typeof cp.stats?.matches === "number" ? ` · ${cp.stats.matches} IPL` : ""}
                </small>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="pool-list-scroll">
        {poolLoading && !poolData ? (
          <div className="feed-empty">Loading room players...</div>
        ) : !displayedItems.length ? (
          <div className="feed-empty">
            {shortlistOnly ? "No shortlisted players match these filters." : "No matching players in this filter."}
          </div>
        ) : (
          displayedItems.map((p,index) => {
            const isStarred = watchlistIds.includes(p.id);
            const isCompared = compareItems.some((c) => c.id === p.id);
            return (
              <div key={p.id} className="pool-group-entry">{poolSortBy==="order"&&(index===0||displayedItems[index-1].set!==p.set)&&<div className="pool-set-divider"><strong>{p.set}</strong><small>Lot #{p.auctionIndex}</small></div>}<div className={`pool-player-row ${p.poolStatus}`} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setDossierPlayer(p)}
                  title="Tap to view complete player profile & Excel record"
                  style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0, background: "transparent", border: "none", color: "inherit", textAlign: "left", padding: 0, cursor: "pointer" }}
                >
                  <PlayerAvatar
                    playerName={p.name}
                    imageUrl={p.primaryImage?.url}
                    className="pool-row-avatar"
                    fallbackClassName="pool-row-initials"
                  />
                  <div className="pool-row-info">
                    <div className="pool-row-title">
                      <strong>{p.name}</strong>
                      {p.isOverseas && <span className="pool-os-tag">OS</span>}
                      {typeof p.lastLoScore === "number" && <span className="pool-lo-tag">LO {p.lastLoScore}</span>}
                    </div>
                    <small>
                      {p.specialization || p.role} · {p.set}
                      {p.battingStyle ? ` · ${p.battingStyle}` : ""}
                      {typeof p.stats?.matches === "number" ? ` · ${p.stats.matches} IPL` : ""}
                    </small>
                  </div>
                  <div className="pool-row-status">
                    {p.poolStatus === "sold" ? (
                      <span className="pool-badge sold">
                        {p.soldToTeamCode?teamManagerLabel(p.soldToTeamCode,teamLookup.get(p.soldToTeamCode)):"—"} · {formatMoney(p.soldPriceLakh || 0)}
                      </span>
                    ) : p.poolStatus === "active" ? (
                      <span className="pool-badge active">ON STAGE</span>
                    ) : p.poolStatus === "unsold" ? (
                      <span className="pool-badge unsold">UNSOLD</span>
                    ) : (
                      <span className="pool-badge pending">Base {formatMoney(p.basePrice)}</span>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  className="arena-icon-btn"
                  aria-label={isStarred ? `Remove ${p.name} from shortlist` : `Shortlist ${p.name}`}
                  aria-pressed={isStarred}
                  title={isStarred ? "Remove from shortlist" : "Add to shortlist"}
                  onClick={() => toggleWatchlist(p.id)}
                  style={{ color: isStarred ? "#eab308" : undefined }}
                >
                  <Star size={14} fill={isStarred ? "currentColor" : "none"} />
                </button>
                <button
                  type="button"
                  className="arena-icon-btn"
                  aria-label={`Compare ${p.name}`}
                  aria-pressed={isCompared}
                  title="Compare player"
                  onClick={() => toggleCompare(p)}
                  style={{ color: isCompared ? "var(--accent, #eab308)" : undefined }}
                >
                  <ArrowLeftRight size={14} />
                </button>
              </div></div>
            );
          })
        )}
      </div>

      {poolData && poolData.total > 24 && (
        <div className="pool-pagination-bar">
          <button
            type="button"
            className="secondary-button"
            disabled={poolLoading || poolPage <= 0}
            onClick={() => setPoolPage((p) => Math.max(0, p - 1))}
          >
            Prev
          </button>
          <span>
            Page <strong>{poolPage + 1}</strong> of <strong>{totalPages}</strong> ({poolData.total} players)
          </span>
          <button
            type="button"
            className="secondary-button"
            disabled={poolLoading || poolPage + 1 >= totalPages}
            onClick={() => setPoolPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}
