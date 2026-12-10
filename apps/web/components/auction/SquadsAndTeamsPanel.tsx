"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { Camera, ChevronDown, ChevronUp, Clock, Download, Flag, Share2 } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { api } from "../../lib/api";
import { getSquadRoleSummary, getTeamSafeMaxLakh, groupSquadByRole } from "../../lib/squadUtils";
import { downloadSquadCardPng } from "../../lib/squadCard";
import { formatMoney, getTeamMeta } from "../../lib/teams";
import { BidTimerControl } from "../BidTimerControl";
import { PlayerAvatar } from "./PlayerAvatar";
import { PlayingXIBuilder } from "./PlayingXIBuilder";
import { ChampionshipRules, ChampionshipBreakdown } from "./ChampionshipSummary";

export function SquadsPanel({ ctrl }: { ctrl: AuctionRoomController }) {
  const { room, myTeam, squadFilter, setSquadFilter, expandedTeams, setExpandedTeams, shareWhatsApp, openSellPlayerInTradeDesk } = ctrl;
  const [viewMode, setViewMode] = useState<"rosters" | "xi" | "overview">("rosters");
  const [imageError,setImageError]=useState("");const [imageBusy,setImageBusy]=useState(false);
  if (!room) return null;

  return (
    <section className="squads-accordion">
      {imageError&&<p role="alert">{imageError}</p>}
      <div className="squads-filter-row" style={{ flexWrap: "wrap", gap: 8 }}>
        {(
          [
            ["overview", "Team Overview"],
            ["rosters", "Squad Rosters"],
            ["xi", "Playing XI Builder"],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            className={`pool-pill ${viewMode === mode ? "active" : ""}`}
            onClick={() => setViewMode(mode)}
          >
            {label}
          </button>
        ))}
        {viewMode === "rosters" &&
          (
            [
              ["all", `All Franchises (${room.teams.length})`],
              ["mine", myTeam ? `My Squad (${myTeam.code})` : "My Squad"],
              ["opponents", "Opponents Only"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              disabled={key === "mine" && !myTeam}
              className={`pool-pill ${squadFilter === key ? "active" : ""}`}
              onClick={() => setSquadFilter(key)}
            >
              {label}
            </button>
          ))}
      </div>
      {viewMode === "overview" ? <TeamsOverviewPanel ctrl={ctrl}/> : viewMode === "xi" ? (
        <PlayingXIBuilder teams={room.teams} defaultTeamCode={myTeam?.code || ctrl.inspectedTeamCode} canEdit={room.status!=="complete"?myTeam?.code:undefined} onSave={async(code,ids)=>{ctrl.applyRoomState(await api.saveLineup(room.roomId,code,ids));}} />
      ) : (
        <>
      {room.teams
        .filter((team) => {
          if (squadFilter === "mine") return team.code === myTeam?.code;
          if (squadFilter === "opponents") return team.code !== myTeam?.code;
          return true;
        })
        .map((team) => {
          const meta = getTeamMeta(team.code, team);
          const isOpen = expandedTeams[team.code] ?? myTeam?.code === team.code;
          const overseas = team.squad.filter((p) => p.isOverseas).length;
          const roles = getSquadRoleSummary(team.squad);
          const groups = groupSquadByRole(team.squad);
          return (
            <article key={team.code} className="arena-card squad-accordion-card">
              <button
                type="button"
                className="squad-accordion-head"
                onClick={() => setExpandedTeams((prev) => ({ ...prev, [team.code]: !isOpen }))}
              >
                <div className="squad-head-left">
                  <span className="team-badge-sq" style={{ background: meta.color }}>
                    {meta.code.slice(0, 1)}
                  </span>
                  <div>
                    <strong>
                      {meta.shortName} ({team.code})
                      {myTeam?.code === team.code && <em className="you-tag">YOU</em>}
                    </strong>
                    <small>{team.ownerName || (team.isAiControlled ? "AI Rival" : "Unclaimed")}</small>
                    <div className="squad-role-chips">
                      <span>Batsmen {roles.bat}</span>
                      <span>Bowlers {roles.bowl}</span>
                      <span>All-Rounders {roles.ar}</span>
                      <span>WK {roles.wk}</span>
                      {(roles.spin > 0 || roles.pace > 0) && (
                        <span className="sub">
                          ({roles.pace} Pace · {roles.spin} Spin)
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="squad-head-metrics">
                  <div>
                    <strong>
                      {team.squad.length}/{team.maxSquadSize}
                    </strong>
                    <small>{overseas}/{team.maxOverseasPlayers} OS Limit</small>
                  </div>
                  <div className="purse-green">
                    <strong>{formatMoney(team.purseLakh)}</strong>
                    <small>Left</small>
                  </div>
                  {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </div>
              </button>

              {isOpen && (
                <div className="squad-accordion-body">
                  <div className="squad-spent-bar">
                    <span>
                      Total Spent: <b>{formatMoney(team.spentLakh)}</b>
                    </span>
                    <strong>Purse Left: {formatMoney(team.purseLakh)}</strong>
                  </div>
                  {groups.length === 0 ? (
                    <div className="feed-empty">No players signed yet.</div>
                  ) : (
                    groups.map((group) => (
                      <div key={group.label} className="role-group">
                        <div className="role-group-label">
                          {group.label} ({group.items.length})
                        </div>
                        <div className="role-group-grid">
                          {group.items.map((player) => (
                            <div key={player.playerId} className="squad-player-pill">
                              <div className="squad-player-lead">
                                <PlayerAvatar
                                  playerName={player.playerName}
                                  imageUrl={player.primaryImage?.url}
                                  className="squad-pill-avatar"
                                />
                                <div className="squad-player-copy">
                                  <span>
                                    {player.playerName}
                                    {player.isOverseas ? " 🌐" : ""}
                                  </span>
                                  <small>{player.specialization || player.role}</small>
                                </div>
                              </div>
                              <strong>{formatMoney(player.priceLakh)}</strong>
                              {myTeam?.code === team.code && (room.status === "active" || room.status === "ready") && (
                                <button
                                  type="button"
                                  className="squad-sell-chip"
                                  onClick={() => openSellPlayerInTradeDesk(player.playerId)}
                                  title={`Sell ${player.playerName} open on Trade Desk`}
                                >
                                  Sell
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                  <div className="squad-export-row">
                    <button type="button" className="arena-share-wa" onClick={shareWhatsApp}>
                      <Share2 size={13} /> Share
                    </button>
                    <button type="button" className="secondary-button" disabled={imageBusy} onClick={async()=>{setImageBusy(true);setImageError("");try{await downloadSquadCardPng(team,room.roomId);}catch(e){setImageError(e instanceof Error?e.message:"Squad export failed.");}finally{setImageBusy(false);}}}>
                      <Download size={13} /> Save Image
                    </button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
        </>
      )}
    </section>
  );
}

export function TeamsOverviewPanel({ ctrl }: { ctrl: AuctionRoomController }) {
  const { room, myTeam, setInsightTeamCode } = ctrl;
  if (!room) return null;

  return (
    <section className="teams-overview-grid">
      {room.teams.map((team) => {
        const meta = getTeamMeta(team.code, team);
        const overseas = team.squad.filter((p) => p.isOverseas).length;
        const roles = getSquadRoleSummary(team.squad);
        const teamSafeMax = getTeamSafeMaxLakh(team);
        const isMine = myTeam?.code === team.code;
        return (
          <button
            type="button"
            key={team.code}
            className={`arena-card team-overview-tile ${isMine ? "mine" : ""}`}
            style={{ "--team-color": meta.color } as CSSProperties}
            onClick={() => setInsightTeamCode(team.code)}
          >
            <div className="team-overview-top">
              <span className="team-badge-sq" style={{ background: meta.color }}>
                {team.code.slice(0, 1)}
              </span>
              <div>
                <strong>
                  {team.name} {isMine && <em className="you-tag">YOU</em>}
                </strong>
                <small>{team.ownerName || (team.isAiControlled ? "AI Rival" : "Unclaimed")} · Tap for squad</small>
              </div>
            </div>
            <div className="team-overview-stats">
              <div>
                <small>Purse Left</small>
                <strong className="purse-val">{formatMoney(team.purseLakh)}</strong>
              </div>
              <div>
                <small>Spent</small>
                <strong>{formatMoney(team.spentLakh)}</strong>
              </div>
              <div>
                <small>Safe Max</small>
                <strong>{formatMoney(teamSafeMax)}</strong>
              </div>
            </div>
            <div className="team-overview-roles">
              <span>
                Squad <b>{team.squad.length}/{team.maxSquadSize}</b>
              </span>
              <span>
                OS <b>{overseas}/{team.maxOverseasPlayers}</b>
              </span>
              <span>
                BAT <b>{roles.bat}</b>
              </span>
              <span>
                BOWL <b>{roles.bowl}</b>
              </span>
              <span>
                AR <b>{roles.ar}</b>
              </span>
              <span>
                WK <b>{roles.wk}</b>
              </span>
            </div>
          </button>
        );
      })}
    </section>
  );
}

export function SettingsPanel({ ctrl }: { ctrl: AuctionRoomController }) {
  const { room, isHost, activePlayer, setMediaModalQuery, emitWsOrRest, normalizedRoomId, busy, updateBidTimer } = ctrl;
  const [draftTimer, setDraftTimer] = useState(room?.settings.bidTimerSeconds || 10);

  useEffect(() => {
    if (room?.settings.bidTimerSeconds) setDraftTimer(room.settings.bidTimerSeconds);
  }, [room?.settings.bidTimerSeconds]);

  if (!room) return null;

  return (
    <section className="arena-card settings-panel">
      <h3>Rules & room settings · {room.roomId}</h3>
      <ChampionshipRules room={room} />
      <p>Trades require a locked price and explicit confirmation from both managers. Purchases, purse limits, squad capacity and overseas eligibility are checked again on settlement. Auction bids follow the configured increment and timer.</p>
      <div className="settings-rows">
        <div>
          <span>Franchise Count</span>
          <strong>{room.teams.length} Teams</strong>
        </div>
        <div>
          <span>Auction Mode</span>
          <strong>{room.settings.auctionMode?.toUpperCase() || "MEGA"}</strong>
        </div>
        <div>
          <span>Starting Purse</span>
          <strong>{formatMoney(room.settings.startingPurseLakh)}</strong>
        </div>
        <div>
          <span>Bid Timer</span>
          <strong>{room.settings.bidTimerSeconds}s</strong>
        </div>
        <div>
          <span>Bid Increments</span>
          <strong>
            {room.settings.bidIncrementMode === "ipl" ? "IPL Dynamic Tiers" : `Flat ${formatMoney(room.settings.bidIncrementLakh)}`}
          </strong>
        </div>
        <div>
          <span>AI Rivals</span>
          <strong>
            {room.settings.aiBotsEnabled
              ? `Enabled · ${room.settings.aiDifficulty === "elite" ? "Elite" : room.settings.aiDifficulty === "beginner" ? "Beginner" : "Pro"}`
              : "Disabled"}
          </strong>
        </div>
        <div>
          <span>Squad / Overseas Cap</span>
          <strong>
            {room.settings.maxSquadSize} / {room.settings.maxOverseasPlayers}
          </strong>
        </div>
        {room.settings.webhookUrl && (
          <div>
            <span>Webhook</span>
            <strong>Configured (HTTPS)</strong>
          </div>
        )}
      </div>
      {isHost && room.status !== "complete" && (
        <div
          style={{
            marginTop: 12,
            padding: 12,
            borderRadius: 11,
            border: "1px solid var(--border-strong)",
            background: "var(--surface-2)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <strong style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
              <Clock size={14} /> Edit Live Bid Timer (Room Owner)
            </strong>
            <button
              type="button"
              className="primary-cta"
              style={{ padding: "6px 12px", fontSize: 11.5 }}
              disabled={busy || draftTimer === room.settings.bidTimerSeconds}
              onClick={() => updateBidTimer(draftTimer)}
            >
              {draftTimer === room.settings.bidTimerSeconds ? `Active (${draftTimer}s)` : `Apply ${draftTimer}s`}
            </button>
          </div>
          <BidTimerControl value={draftTimer} onChange={setDraftTimer} disabled={busy} label="Edit live bid timer" />
        </div>
      )}
      {isHost && (
        <div className="settings-host-footer">
          <button type="button" className="secondary-button" onClick={() => setMediaModalQuery(activePlayer?.name || "")}>
            <Camera size={13} /> Manage &amp; Upload Player Photos
          </button>
          {room.status !== "complete" && (
            <button
              type="button"
              className="host-btn danger"
              onClick={() => ctrl.setEndConfirmOpen(true)}
            >
              <Flag size={13} /> End Auction &amp; Compute Rankings
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function LeaderboardPanel({ ctrl }: { ctrl: AuctionRoomController }) {
  const { room, teamLookup } = ctrl;
  if (!room?.leaderboard) return null;

  return (
    <section className="leaderboard-list">
      {room.leaderboard.map((entry) => {
        const teamObj = teamLookup.get(entry.teamCode);
        const meta = getTeamMeta(entry.teamCode, teamObj);
        return (
          <article key={entry.teamCode} className={`arena-card leaderboard-card rank-${entry.rank}`}>
            <div className="leaderboard-head">
              <div className="leaderboard-title">
                <span className="rank-medal">{entry.rank ? "#"+entry.rank : "—"}</span>
                <span className="team-badge-sq" style={{ background: meta.color }}>
                  {entry.teamCode.slice(0, 1)}
                </span>
                <div>
                  <strong>{entry.teamName}</strong>
                  <small>
                    Manager: {entry.ownerName} · {entry.playersCount} Players · {entry.overseasCount} OS · Left{" "}
                    {formatMoney(entry.remainingLakh)}
                  </small>
                </div>
              </div>
              <div className="leaderboard-score">
                <span className={`grade-pill grade-${entry.grade}`}>{entry.grade}</span>
                <strong>
                  {entry.totalScore}
                  <span>/100</span>
                </strong>
              </div>
            </div>

            <ChampionshipBreakdown breakdown={entry.breakdown} />
            {entry.verifiedPlayers!==undefined&&<p className="championship-context">Verified historical evidence: {entry.verifiedPlayers}/{entry.playersCount} players. Unknown evidence is neutral.</p>}

            {entry.bestXI.length > 0 && (
              <div className="best-xi-box">
                <small>{room.result?"PROJECTED SCORING LINEUP":"PROJECTED PLAYING XI"} ({entry.bestXI.length}/{room.result?.targetLineup??11})</small>
                <div className="best-xi-chips">
                  {entry.bestXI.map((p) => (
                    <span key={p.playerId} className="xi-chip">
                      {p.playerName}
                      {p.isOverseas ? " ✈" : ""} · {formatMoney(p.priceLakh)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {(entry.strengths.length > 0 || entry.gaps.length > 0) && (
              <div className="ranking-notes">
                {entry.strengths.map((s) => (
                  <span key={s} className="note-good">
                    ✓ {s}
                  </span>
                ))}
                {entry.gaps.map((g) => (
                  <span key={g} className="note-gap">
                    • {g}
                  </span>
                ))}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
