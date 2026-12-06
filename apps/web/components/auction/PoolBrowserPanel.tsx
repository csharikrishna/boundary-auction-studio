"use client";

import { Search } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { formatMoney } from "../../lib/teams";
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
    setDossierPlayer,
  } = ctrl;

  if (!room) return null;

  return (
    <section className="arena-card pool-browser-card" aria-label="Room player pool and pending list">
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

      <div className="pool-list-scroll">
        {poolLoading && !poolData ? (
          <div className="feed-empty">Loading room players...</div>
        ) : !poolData?.items.length ? (
          <div className="feed-empty">No matching players in this filter.</div>
        ) : (
          poolData.items.map((p) => (
            <button
              type="button"
              key={p.id}
              className={`pool-player-row ${p.poolStatus}`}
              onClick={() => setDossierPlayer(p)}
              title="Tap to view complete player profile & Excel record"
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
                    {p.specialization || p.role}
                    {p.battingStyle ? ` · ${p.battingStyle}` : ""}
                    {typeof p.stats?.matches === "number" ? ` · ${p.stats.matches} IPL` : ""}
                  </small>
                </div>
                <div className="pool-row-status">
                  {p.poolStatus === "sold" ? (
                    <span className="pool-badge sold">
                      {p.soldToTeamCode} · {formatMoney(p.soldPriceLakh || 0)}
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
            ))
        )}
      </div>
    </section>
  );
}
