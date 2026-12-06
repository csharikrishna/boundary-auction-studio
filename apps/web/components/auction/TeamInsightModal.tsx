"use client";

import type { CSSProperties } from "react";
import { Download, X } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { downloadSquadCardPng } from "../../lib/squadCard";
import { getSquadRoleSummary, getTeamNeeds, getTeamSafeMaxLakh, groupSquadByRole } from "../../lib/squadUtils";
import { formatMoney, getTeamMeta } from "../../lib/teams";
import { PlayerAvatar } from "./PlayerAvatar";

/** Modal inspecting a franchise's purse, safe max, role balance, needs, and acquired squad. */
export function TeamInsightModal({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    auction,
    myTeam,
    insightTeamCode,
    setInsightTeamCode,
    teamLookup,
    setActiveTab,
    setDesktopSection,
    setSquadFilter,
    setExpandedTeams,
  } = ctrl;

  if (!room || !insightTeamCode) return null;
  const team = teamLookup.get(insightTeamCode);
  if (!team) return null;

  const meta = getTeamMeta(team.code, team);
  const roles = getSquadRoleSummary(team.squad);
  const overseas = team.squad.filter((p) => p.isOverseas).length;
  const safeMax = getTeamSafeMaxLakh(team);
  const totalStart = team.purseLakh + team.spentLakh;
  const spentPct = totalStart > 0 ? Math.min(100, (team.spentLakh / totalStart) * 100) : 0;
  const groups = groupSquadByRole(team.squad);
  const needs = getTeamNeeds(team);

  return (
    <div className="controls-sheet-backdrop" onClick={() => setInsightTeamCode(null)}>
      <div
        className="insight-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={`${team.name} insights`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="insight-modal-head" style={{ "--team-color": meta.color } as CSSProperties}>
          <div className="insight-team-id">
            <span className="team-badge-sq" style={{ background: meta.color }}>
              {team.code.slice(0, 2)}
            </span>
            <div>
              <strong>
                {meta.fullName} ({team.code})
              </strong>
              <small>
                {team.ownerName || (team.isAiControlled ? "AI Manager" : "Open Seat")}
                {auction?.highestTeamCode === team.code ? " · Leading Bid" : ""}
                {myTeam?.code === team.code ? " · Your Table" : ""}
              </small>
            </div>
          </div>
          <button
            type="button"
            className="arena-icon-btn"
            onClick={() => setInsightTeamCode(null)}
            aria-label="Close insight"
          >
            <X size={15} />
          </button>
        </div>

        <div className="insight-modal-body">
          <div className="insight-kpis">
            <div>
              <small>PURSE LEFT</small>
              <strong className="green">{formatMoney(team.purseLakh)}</strong>
            </div>
            <div>
              <small>SPENT</small>
              <strong>{formatMoney(team.spentLakh)}</strong>
            </div>
            <div>
              <small>SAFE MAX</small>
              <strong>{formatMoney(safeMax)}</strong>
            </div>
            <div>
              <small>SQUAD / 8 OS LIMIT</small>
              <strong>
                {team.squad.length}/{team.maxSquadSize} · {overseas}/{team.maxOverseasPlayers} OS
              </strong>
            </div>
          </div>

          <div className="insight-budget-track">
            <div className="insight-budget-labels">
              <span>Budget Used</span>
              <b>{spentPct.toFixed(1)}%</b>
            </div>
            <div className="insight-track-bar">
              <span style={{ width: `${spentPct}%`, background: meta.color }} />
            </div>
          </div>

          <div className="insight-roles-grid">
            <div>
              <small>BATSMEN</small>
              <strong>{roles.bat}</strong>
            </div>
            <div>
              <small>BOWLERS</small>
              <strong>{roles.bowl}</strong>
            </div>
            <div>
              <small>ALL-ROUNDERS</small>
              <strong>{roles.ar}</strong>
            </div>
            <div>
              <small>WICKET-KEEPERS</small>
              <strong>{roles.wk}</strong>
            </div>
            <div>
              <small>PACE</small>
              <strong>{roles.pace}</strong>
            </div>
            <div>
              <small>SPIN</small>
              <strong>{roles.spin}</strong>
            </div>
          </div>

          {needs.length > 0 && (
            <div className="insight-needs-row">
              {needs.map((need) => (
                <span key={need} className="insight-need-pill">
                  {need}
                </span>
              ))}
            </div>
          )}

          <div className="insight-squad-wrap">
            {groups.length === 0 ? (
              <div className="feed-empty">No players signed by {team.code} yet.</div>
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
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="insight-modal-foot">
          <button type="button" className="secondary-button" onClick={() => downloadSquadCardPng(team, room.roomId)}>
            <Download size={13} /> Save Squad PNG
          </button>
          <button
            type="button"
            className="primary-cta"
            onClick={() => {
              setInsightTeamCode(null);
              setActiveTab("squads");
              setDesktopSection("squads");
              setSquadFilter("all");
              setExpandedTeams((prev) => ({ ...prev, [team.code]: true }));
            }}
          >
            Open in Squads Tab
          </button>
        </div>
      </div>
    </div>
  );
}
