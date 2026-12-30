"use client";

import { useState } from "react";
import { ArrowRight, Download, Gavel, X } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { downloadSquadCardPng } from "../../lib/squadCard";
import { formatRelativeAgo, getSquadRoleSummary, getTeamNeeds, getTeamSafeMaxLakh, groupSquadByRole } from "../../lib/squadUtils";
import { formatMoney, getTeamMeta, teamManagerLabel } from "../../lib/teams";
import { PlayerAvatar } from "./PlayerAvatar";
import { TeamLogo } from "./TeamLogo";

type InspectorTab = "overview" | "squad" | "picks" | "history";

export function TeamInspectorPanel({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    inspectedTeam,
    myTeam,
    setInspectedTeamCode,
    setDesktopSection,
    setSquadFilter,
    setExpandedTeams,
    openSellPlayerInTradeDesk,
  } = ctrl;
  const [subTab, setSubTab] = useState<InspectorTab>("overview");

  if (!room || !inspectedTeam) return null;

  const meta = getTeamMeta(inspectedTeam.code, inspectedTeam);
  const roles = getSquadRoleSummary(inspectedTeam.squad);
  const osCount = inspectedTeam.squad.filter((p) => p.isOverseas).length;
  const safeMaxLakh = getTeamSafeMaxLakh(inspectedTeam);
  const startPurse = inspectedTeam.purseLakh + inspectedTeam.spentLakh;
  const spentPct = startPurse > 0 ? Math.min(100, (inspectedTeam.spentLakh / startPurse) * 100) : 0;
  const squadPct = Math.min(100, (inspectedTeam.squad.length / Math.max(1, inspectedTeam.maxSquadSize)) * 100);
  const groups = groupSquadByRole(inspectedTeam.squad);
  const needs = getTeamNeeds(inspectedTeam);
  const slotsLeft = Math.max(0, inspectedTeam.maxSquadSize - inspectedTeam.squad.length);
  const avgSpendLakh = inspectedTeam.squad.length ? Math.round(inspectedTeam.spentLakh / inspectedTeam.squad.length) : 0;
  const afterNextBidLakh =
    myTeam?.code === inspectedTeam.code && ctrl.auction?.status === "active"
      ? Math.max(0, inspectedTeam.purseLakh - ctrl.nextBidLakh)
      : null;
  const teamEvents = (room.events || [])
    .filter((ev) => ev.teamCode === inspectedTeam.code || ev.message.includes(inspectedTeam.code))
    .slice(-12)
    .reverse();

  return (
    <aside className="desk-inspector-card" aria-label={`Inspecting ${inspectedTeam.name}`}>
      <div className="desk-inspector-head">
        <div className="desk-inspector-title">
          <TeamLogo code={inspectedTeam.code} team={inspectedTeam} size="md" rounded="square" />
          <div>
            <strong>{teamManagerLabel(inspectedTeam.code,inspectedTeam)}</strong>
            <small>{meta.fullName}</small>
          </div>
        </div>

        {myTeam && myTeam.code !== inspectedTeam.code && (
          <button
            type="button"
            className="arena-icon-btn"
            onClick={() => setInspectedTeamCode(myTeam.code)}
            title={`Switch back to your team (${myTeam.code})`}
            aria-label={`Back to ${myTeam.code}`}
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="desk-inspector-tabs" role="tablist" aria-label="Team inspector tabs">
        {(["overview", "squad", "picks", "history"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={subTab === tab}
            className={`desk-subtab-btn ${subTab === tab ? "active" : ""}`}
            onClick={() => setSubTab(tab)}
          >
            {tab.charAt(0).toUpperCase() + tab.slice(1)}
          </button>
        ))}
      </div>

      <div className="desk-inspector-body">
        {subTab === "overview" && (
          <>
            <div className="desk-purse-grid">
              <div className="desk-purse-box">
                <small>Purse Left</small>
                <strong className="green">{formatMoney(inspectedTeam.purseLakh)}</strong>
              </div>
              <div className="desk-purse-box">
                <small>Max Safe Bid</small>
                <strong>{formatMoney(safeMaxLakh)}</strong>
              </div>
              <div className="desk-purse-box">
                <small>Avg / Player</small>
                <strong>{inspectedTeam.squad.length ? formatMoney(avgSpendLakh) : "—"}</strong>
              </div>
              <div className="desk-purse-box">
                <small>{afterNextBidLakh !== null ? "After Next Bid" : "Slots Open"}</small>
                <strong>{afterNextBidLakh !== null ? formatMoney(afterNextBidLakh) : `${slotsLeft} left`}</strong>
              </div>
            </div>

            {needs.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }} aria-label="Squad needs">
                {needs.slice(0, 3).map((need) => (
                  <span key={need} className="pool-lo-tag" style={{ fontSize: 10.5 }}>
                    Need {need}
                  </span>
                ))}
              </div>
            )}

            <div className="desk-progress-block">
              <small>
                <span>Squad Progress</span>
                <b>
                  {inspectedTeam.squad.length} / {inspectedTeam.maxSquadSize}
                </b>
              </small>
              <div className="desk-meter-track">
                <div className="desk-meter-fill" style={{ width: `${squadPct}%` }} />
              </div>
            </div>

            <div className="desk-comp-list">
              <div className="desk-comp-row">
                <span className="desk-comp-label">
                  <span className="desk-comp-dot" style={{ background: "#ef4444" }} /> Batters
                </span>
                <b>{roles.bat} / 8</b>
              </div>
              <div className="desk-comp-row">
                <span className="desk-comp-label">
                  <span className="desk-comp-dot" style={{ background: "#10b981" }} /> Bowlers
                </span>
                <b>{roles.bowl} / 8</b>
              </div>
              <div className="desk-comp-row">
                <span className="desk-comp-label">
                  <span className="desk-comp-dot" style={{ background: "#f59e0b" }} /> All-rounders
                </span>
                <b>{roles.ar} / 6</b>
              </div>
              <div className="desk-comp-row">
                <span className="desk-comp-label">
                  <span className="desk-comp-dot" style={{ background: "#ec4899" }} /> Wicket-keepers
                </span>
                <b>{roles.wk} / 3</b>
              </div>
              <div className="desk-comp-row">
                <span className="desk-comp-label">
                  <span className="desk-comp-dot" style={{ background: "#eab308" }} /> Overseas
                </span>
                <b>
                  {osCount} / {inspectedTeam.maxOverseasPlayers}
                </b>
              </div>
            </div>

            <div className="desk-progress-block">
              <small>
                <span>Purse Utilization</span>
                <b>{spentPct.toFixed(1)}%</b>
              </small>
              <div className="desk-meter-track">
                <div className="desk-meter-fill" style={{ width: `${spentPct}%`, background: meta.color }} />
              </div>
              <small style={{ marginTop: 4, color: "var(--muted)", marginBottom: 0 }}>
                <span>{formatMoney(inspectedTeam.spentLakh)}</span>
                <span>{formatMoney(startPurse)}</span>
              </small>
            </div>

            <button
              type="button"
              className="secondary-button"
              style={{ width: "100%", justifyContent: "center" }}
              onClick={() => {
                setDesktopSection("squads");
                setSquadFilter("all");
                setExpandedTeams((prev) => ({ ...prev, [inspectedTeam.code]: true }));
              }}
            >
              View Full Squad <ArrowRight size={14} />
            </button>
          </>
        )}

        {subTab === "squad" && (
          <>
            {groups.length === 0 ? (
              <div className="feed-empty">No players signed by {inspectedTeam.code} yet.</div>
            ) : (
              groups.map((g) => (
                <div key={g.label} className="role-group">
                  <div className="role-group-label">
                    {g.label} ({g.items.length})
                  </div>
                  {g.items.map((p) => (
                    <div key={p.playerId} className="squad-player-pill">
                      <div className="squad-player-lead">
                        <PlayerAvatar
                          playerName={p.playerName}
                          imageUrl={p.primaryImage?.url}
                          className="squad-pill-avatar"
                        />
                        <div className="squad-player-copy">
                          <span>
                            {p.playerName}
                            {p.isOverseas ? " 🌐" : ""}
                          </span>
                          <small>{p.specialization || p.role}</small>
                        </div>
                      </div>
                      <strong>{formatMoney(p.priceLakh)}</strong>
                      {myTeam?.code === inspectedTeam.code && (room.status === "active" || room.status === "ready") && (
                        <button
                          type="button"
                          className="squad-sell-chip"
                          onClick={() => openSellPlayerInTradeDesk(p.playerId)}
                          title={`Sell ${p.playerName} open on Trade Desk`}
                        >
                          Sell
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ))
            )}
          </>
        )}

        {subTab === "picks" && (
          <>
            <div className="insight-roles-grid" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
              <div>
                <small>PACE BOWLERS</small>
                <strong>{roles.pace}</strong>
              </div>
              <div>
                <small>SPINNERS</small>
                <strong>{roles.spin}</strong>
              </div>
            </div>
            {needs.length > 0 && (
              <div className="insight-needs-row">
                {needs.map((n) => (
                  <span key={n} className="insight-need-pill">
                    Need {n}
                  </span>
                ))}
              </div>
            )}
            <button
              type="button"
              className="secondary-button"
              onClick={() => downloadSquadCardPng(inspectedTeam, room.roomId)}
            >
              <Download size={13} /> Save {inspectedTeam.code} Card PNG
            </button>
          </>
        )}

        {subTab === "history" && (
          <>
            {teamEvents.length === 0 ? (
              <div className="feed-empty">No recent activity for {inspectedTeam.code}.</div>
            ) : (
              teamEvents.map((ev) => (
                <div key={ev.id} className="feed-event-line">
                  <span className="feed-event-icon">
                    <Gavel size={12} />
                  </span>
                  <span className="feed-event-text">{ev.message}</span>
                  <time className="feed-event-time">{formatRelativeAgo(ev.at)}</time>
                </div>
              ))
            )}
          </>
        )}
      </div>
    </aside>
  );
}
