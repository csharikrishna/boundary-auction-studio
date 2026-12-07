"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, CheckCircle2, Plus, Sparkles, Trash2, AlertTriangle } from "lucide-react";
import type { Franchise, Purchase } from "../../lib/types";
import { getSquadRoleSummary } from "../../lib/squadUtils";
import { formatMoney, getTeamMeta } from "../../lib/teams";
import { PlayerAvatar } from "./PlayerAvatar";

function normalizeRoleBucket(role: string): "wk" | "bat" | "ar" | "bowl" {
  const v = role.toLowerCase();
  if (v.includes("wicket") || v.includes("keeper") || v === "wk") return "wk";
  if (v.includes("all") || v === "ar") return "ar";
  if (v.includes("bowl")) return "bowl";
  return "bat";
}

function deterministicBestXI(squad: Purchase[]): string[] {
  if (!squad.length) return [];
  const score = (p: Purchase) =>
    Math.min(18, Math.sqrt(Math.max(20, p.priceLakh)) * 0.52) +
    (p.isCapped ? 5 : 1.5) +
    (p.auctionSet.toLowerCase().includes("marquee") ? 4 : 0) +
    Math.min(4, p.bidCount * 0.35);

  const ranked = [...squad].sort((a, b) => score(b) - score(a));
  const selected: Purchase[] = [];
  const ids = new Set<string>();
  let osCount = 0;

  const tryAdd = (p: Purchase) => {
    if (selected.length >= 11 || ids.has(p.playerId)) return false;
    if (p.isOverseas && osCount >= 4) return false;
    selected.push(p);
    ids.add(p.playerId);
    if (p.isOverseas) osCount += 1;
    return true;
  };

  const quotas: Array<["wk" | "bat" | "ar" | "bowl", number]> = [
    ["wk", 1],
    ["bat", 3],
    ["ar", 2],
    ["bowl", 3],
  ];
  for (const [role, count] of quotas) {
    let added = 0;
    for (const p of ranked) {
      if (added >= count) break;
      if (normalizeRoleBucket(p.role) === role && tryAdd(p)) added += 1;
    }
  }
  for (const p of ranked) {
    if (selected.length >= 11) break;
    tryAdd(p);
  }
  // Order batting-first: WK/BAT -> AR -> BOWL
  const orderWeight = { bat: 1, wk: 2, ar: 3, bowl: 4 } as const;
  return selected
    .sort((a, b) => orderWeight[normalizeRoleBucket(a.role)] - orderWeight[normalizeRoleBucket(b.role)])
    .map((p) => p.playerId);
}

export function PlayingXIBuilder({
  teams,
  defaultTeamCode,
  canEdit,
  onSave,
}: {
  teams: Franchise[];
  defaultTeamCode?: string;
  canEdit?: string;
  onSave: (code:string,ids:string[])=>Promise<void>;
}) {
  const initialCode = useMemo(() => {
    if (defaultTeamCode && teams.some((t) => t.code === defaultTeamCode)) return defaultTeamCode;
    return teams.find((t) => t.squad.length > 0)?.code || teams[0]?.code || "";
  }, [teams, defaultTeamCode]);

  const [selectedTeamCode, setSelectedTeamCode] = useState(initialCode);
  const [xiByTeam, setXiByTeam] = useState<Record<string, string[]>>({});
  const [saving,setSaving]=useState(false);
  const [message,setMessage]=useState("");

  useEffect(() => {
    if (!selectedTeamCode && initialCode) setSelectedTeamCode(initialCode);
  }, [initialCode, selectedTeamCode]);

  const team = teams.find((t) => t.code === selectedTeamCode) || teams[0];
  const squad = team?.squad || [];
  const squadMap = useMemo(() => new Map(squad.map((p) => [p.playerId, p])), [squad]);

  const editable=Boolean(team&&team.code===canEdit);
  const rawIds = xiByTeam[team?.code || ""] ?? team?.playingXI ?? deterministicBestXI(squad);
  const xiPlayers = rawIds.map((id) => squadMap.get(id)).filter((p): p is Purchase => Boolean(p)).slice(0, 11);
  const xiIdSet = new Set(xiPlayers.map((p) => p.playerId));
  const benchPlayers = squad.filter((p) => !xiIdSet.has(p.playerId));

  const roles = getSquadRoleSummary(xiPlayers);
  const osCount = xiPlayers.filter((p) => p.isOverseas).length;
  const maxOs = Math.min(4, team?.maxOverseasPlayers || 4);
  const warnings: string[] = [];
  if (xiPlayers.length < 11) warnings.push(`Need ${11 - xiPlayers.length} more player(s) for a full XI`);
  if (osCount > maxOs) warnings.push(`Exceeds ${maxOs}-overseas Playing XI limit`);
  if (roles.wk < 1) warnings.push("Needs at least 1 Wicket-Keeper");
  if (roles.bowl + roles.ar < 5) warnings.push("Light on bowling options (<5 bowlers/all-rounders)");

  const updateTeamXI = (nextIds: string[]) => {
    if (!team||!editable||saving) return;
    setMessage("");
    setXiByTeam((prev) => ({ ...prev, [team.code]: nextIds }));
  };

  const movePlayer = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= xiPlayers.length) return;
    const next = xiPlayers.map((p) => p.playerId);
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    updateTeamXI(next);
  };

  const removePlayer = (playerId: string) => {
    updateTeamXI(xiPlayers.filter((p) => p.playerId !== playerId).map((p) => p.playerId));
  };

  const addPlayer = (player: Purchase) => {
    if (xiPlayers.length >= 11) return;
    if (player.isOverseas && osCount >= maxOs) return;
    updateTeamXI([...xiPlayers.map((p) => p.playerId), player.playerId]);
  };

  if (!team) return null;
  const meta = getTeamMeta(team.code, team);

  return (
    <section className="arena-card" aria-label="Playing XI and batting order builder" style={{ padding: 16 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 14 }}>
        <div>
          <span className="section-kicker">MATCHDAY LINEUP BUILDER</span>
          <h2 style={{ margin: "2px 0 0", fontSize: 18 }}>
            {meta.shortName} ({team.code}) Playing XI
          </h2>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <select
            value={team.code}
            onChange={(e) => setSelectedTeamCode(e.target.value)}
            aria-label="Select franchise for Playing XI"
            style={{
              background: "var(--surface)",
              color: "var(--text)",
              border: "1px solid var(--border-strong)",
              borderRadius: 8,
              padding: "6px 10px",
              fontSize: 13,
            }}
          >
            {teams.map((t) => (
              <option key={t.code} value={t.code}>
                {t.code} ({t.squad.length} signed)
              </option>
            ))}
          </select>
          <button
            type="button"
            className="secondary-button"
            onClick={() => updateTeamXI(deterministicBestXI(squad))}
            disabled={!squad.length||!editable||saving}
          >
            <Sparkles size={14} /> Auto-Select XI
          </button>
          {editable&&<button type="button" className="primary-cta" disabled={saving} onClick={async()=>{setSaving(true);setMessage("");try{await onSave(team.code,xiPlayers.map(p=>p.playerId));setXiByTeam(prev=>{const next={...prev};delete next[team.code];return next;});setMessage("Lineup saved.");}catch(e){setMessage(e instanceof Error?e.message:"Save failed.");}finally{setSaving(false);}}}>{saving?"Saving…":"Save lineup"}</button>}
        </div>
      </div>
      <p role="status">{message || (editable?"Save before ending the auction.":team.playingXI?"Read-only saved lineup":"Suggested lineup · not saved")}</p>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
        <span className="pool-pill active">
          XI: <b>{xiPlayers.length}/11</b>
        </span>
        <span className="pool-pill">
          Overseas: <b>{osCount}/{maxOs}</b>
        </span>
        <span className="pool-pill">
          BAT {roles.bat} · AR {roles.ar} · WK {roles.wk} · BOWL {roles.bowl}
        </span>
        {warnings.length === 0 ? (
          <span className="pool-badge sold" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <CheckCircle2 size={13} /> Valid Match XI
          </span>
        ) : (
          <span className="pool-badge unsold" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <AlertTriangle size={13} /> {warnings[0]}
          </span>
        )}
      </div>

      {!squad.length ? (
        <div className="feed-empty">No players signed by {team.code} yet. Win players at auction to build your Playing XI.</div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16 }}>
          <div
            style={{
              borderRadius: 12,
              padding: 12,
              border: "1px solid var(--border-strong)",
              background: "linear-gradient(180deg, rgba(16, 185, 129, 0.08), rgba(15, 23, 42, 0.04))",
            }}
          >
            <div className="role-group-label" style={{ marginBottom: 8 }}>
              Batting Order ({xiPlayers.length}/11)
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {xiPlayers.map((player, idx) => (
                <div key={player.playerId} className="squad-player-pill" style={{ alignItems: "center", gap: 8 }}>
                  <span
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 6,
                      background: meta.color,
                      color: "#fff",
                      fontSize: 11,
                      fontWeight: 700,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      flexShrink: 0,
                    }}
                  >
                    {idx + 1}
                  </span>
                  <div className="squad-player-lead" style={{ flex: 1, minWidth: 0 }}>
                    <PlayerAvatar playerName={player.playerName} imageUrl={player.primaryImage?.url} className="squad-pill-avatar" />
                    <div className="squad-player-copy">
                      <span>
                        {player.playerName}
                        {player.isOverseas ? " 🌐" : ""}
                      </span>
                      <small>{player.specialization || player.role}</small>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <button
                      type="button"
                      className="arena-icon-btn"
                      onClick={() => movePlayer(idx, -1)}
                      disabled={!editable||saving||idx === 0}
                      aria-label={`Move ${player.playerName} up`}
                      title="Move up"
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      type="button"
                      className="arena-icon-btn"
                      onClick={() => movePlayer(idx, 1)}
                      disabled={!editable||saving||idx === xiPlayers.length - 1}
                      aria-label={`Move ${player.playerName} down`}
                      title="Move down"
                    >
                      <ArrowDown size={13} />
                    </button>
                    <button
                      type="button"
                      className="arena-icon-btn"
                      disabled={!editable||saving}
                      onClick={() => removePlayer(player.playerId)}
                      aria-label={`Move ${player.playerName} to bench`}
                      title="Move to bench"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div style={{ borderRadius: 12, padding: 12, border: "1px solid var(--border)" }}>
            <div className="role-group-label" style={{ marginBottom: 8 }}>
              Bench ({benchPlayers.length})
            </div>
            {!benchPlayers.length ? (
              <div className="feed-empty">All signed players are in the Playing XI.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {benchPlayers.map((player) => {
                  const blockedByOs = player.isOverseas && osCount >= maxOs;
                  const blockedByFull = xiPlayers.length >= 11;
                  return (
                    <div key={player.playerId} className="squad-player-pill" style={{ alignItems: "center", gap: 8 }}>
                      <div className="squad-player-lead" style={{ flex: 1, minWidth: 0 }}>
                        <PlayerAvatar playerName={player.playerName} imageUrl={player.primaryImage?.url} className="squad-pill-avatar" />
                        <div className="squad-player-copy">
                          <span>
                            {player.playerName}
                            {player.isOverseas ? " 🌐" : ""}
                          </span>
                          <small>
                            {player.specialization || player.role} · {formatMoney(player.priceLakh)}
                          </small>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={!editable||saving||blockedByOs || blockedByFull}
                        onClick={() => addPlayer(player)}
                        title={
                          blockedByFull
                            ? "Playing XI already has 11 players"
                            : blockedByOs
                              ? `Max ${maxOs} overseas players in Playing XI`
                              : `Add ${player.playerName} to XI`
                        }
                      >
                        <Plus size={13} /> XI
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
