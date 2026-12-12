"use client";

import { useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import { Check, Clock, Copy, Eye, Gavel, Link2, Play, Plus, Share2, UserX } from "lucide-react";
import type { AuctionRoomController } from "../../hooks/useAuctionRoom";
import { api } from "../../lib/api";
import { EXPANSION_TEAM_PRESETS, formatMoney, getTeamMeta } from "../../lib/teams";
import { TeamLogo } from "./TeamLogo";
import { ChampionshipRules } from "./ChampionshipSummary";

export function WaitingLobbySection({ ctrl }: { ctrl: AuctionRoomController }) {
  const {
    room,
    normalizedRoomId,
    myParticipant,
    participantId,
    joinName,
    setJoinName,
    joinTeam,
    setJoinTeam,
    joinBusy,
    handleJoinTeam,
    isHost,
    busy,
    setBusy,
    emitWsOrRest,
    applyRoomState,
    shareUrl,
    copyText,
    shareWhatsApp,
    newTeamCode,
    setNewTeamCode,
    newTeamName,
    setNewTeamName,
    newTeamColor,
    setNewTeamColor,
    handleAddTeamInRoom,
    handleRevokeParticipant,
    showToast,
  } = ctrl;

  const [linkCopied, setLinkCopied] = useState(false);
  const [entryChoice, setEntryChoice] = useState<"prompt" | "play" | "spectate">("prompt");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!room || room.status !== "waiting" || !room.settings.isOpenMatchmaking) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [room?.status, room?.settings.isOpenMatchmaking]);

  const openTeams = room ? room.teams.filter((t) => !t.ownerParticipantId) : [];
  const hasOpenTeam = openTeams.length > 0;
  const isLiveVisitor = Boolean(room && !myParticipant && room.status !== "waiting" && room.status !== "complete");

  useEffect(() => {
    if (!room || typeof window === "undefined") return;
    try {
      const saved = window.sessionStorage.getItem(`boundary-entry:${room.roomId}`);
      if (saved === "spectate") setEntryChoice("spectate");
      else if (saved === "play") setEntryChoice("play");
    } catch {
      /* Ignore storage restrictions */
    }
  }, [room?.roomId]);

  useEffect(() => {
    if (!room || myParticipant || !openTeams.length) return;
    if (!openTeams.some((t) => t.code === joinTeam)) {
      setJoinTeam(openTeams[0].code);
    }
  }, [room, myParticipant, openTeams, joinTeam, setJoinTeam]);

  if (!room) return null;
  const activePeers = room.teams.filter((t) => t.ownerParticipantId || t.spentLakh > 0 || t.squad.length > 0);
  const hasRoomSpend = activePeers.some((t) => t.spentLakh > 0 || t.squad.length > 0);
  const fairMidJoinLakh = hasRoomSpend
    ? Math.min(
        room.settings.startingPurseLakh,
        Math.max(0, Math.round(activePeers.reduce((s, t) => s + t.purseLakh, 0) / activePeers.length / 5) * 5),
      )
    : null;
  const liveManagers = room.teams.filter((t) => Boolean(t.ownerParticipantId)).length;
  const effectiveLiveChoice = !hasOpenTeam ? "spectate" : entryChoice;
  const showSpectatorBar = isLiveVisitor && effectiveLiveChoice !== "play";
  const visibleTeams = isLiveVisitor ? openTeams : room.teams;
  const selectedTeam = openTeams.find(t => t.code === joinTeam);
  const inheriting = Boolean(selectedTeam && (selectedTeam.hasManagedBefore || selectedTeam.spentLakh > 0 || selectedTeam.squad.length > 0));
  const leadingCommitment = selectedTeam && room.currentAuction?.status === "active" && room.currentAuction.highestTeamCode === selectedTeam.code ? room.currentAuction.currentBidLakh : 0;

  const chooseEntryMode = (mode: "play" | "spectate") => {
    setEntryChoice(mode);
    try {
      window.sessionStorage.setItem(`boundary-entry:${room.roomId}`, mode);
    } catch {
      /* Ignore storage restrictions */
    }
  };

  const handleCopyShareLink = () => {
    void copyText(shareUrl, "Shareable room link copied!");
    setLinkCopied(true);
    window.setTimeout(() => setLinkCopied(false), 2000);
  };

  return (
    <>
      {isLiveVisitor && hasOpenTeam && entryChoice === "prompt" && (
        <div className="live-entry-backdrop" role="dialog" aria-modal="true" aria-labelledby="live-entry-title">
          <div className="live-entry-modal">
            <span className="spectator-live-pill">LIVE AUCTION · ROOM {room.roomId}</span>
            <h2 id="live-entry-title">Play or Spectate?</h2>
            <p>
              This auction is already underway with <strong>{openTeams.length}</strong> open franchise{" "}
              {openTeams.length === 1 ? "seat" : "seats"} ({liveManagers}/{room.teams.length} managers active).
            </p>
            <div className="live-entry-actions">
              <button type="button" className="primary-cta" onClick={() => chooseEntryMode("play")}>
                <Gavel size={15} /> Play &amp; Pick a Team
              </button>
              <button type="button" className="secondary-button" onClick={() => chooseEntryMode("spectate")}>
                <Eye size={15} /> Watch as Spectator
              </button>
            </div>
          </div>
        </div>
      )}

      {!myParticipant && room.status !== "complete" && (() => {
        const isLiveModal = isLiveVisitor && !showSpectatorBar;
        const gateCard = (
        <section className={`arena-card join-gate-card ${showSpectatorBar ? "spectator-compact" : ""} ${isLiveModal ? "live-entry-modal wide" : ""}`}>
          {showSpectatorBar ? (
            <div className="spectator-broadcast-bar">
              <div className="spectator-status">
                <span className="spectator-live-dot" aria-hidden="true" />
                <strong>Spectating</strong>
                <span className="spectator-meta">
                  {liveManagers}/{room.teams.length} managers · {ctrl.spectatorCount} watching{!hasOpenTeam ? " · Full" : ""}
                </span>
              </div>
              {hasOpenTeam && (
                <button type="button" className="spectator-claim-btn" onClick={() => chooseEntryMode("play")}>
                  <Gavel size={12} /> Claim Seat
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="join-gate-head">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <h2 id={isLiveModal ? "live-join-title" : undefined}>{isLiveVisitor ? "Pick an Available Franchise" : "Choose Your Franchise Table"}</h2>
                  {isLiveVisitor && (
                    <button type="button" className="secondary-button" onClick={() => chooseEntryMode("spectate")}>
                      <Eye size={13} /> Spectate Instead
                    </button>
                  )}
                </div>
                <p>
                  {isLiveVisitor
                    ? `${openTeams.length} open ${openTeams.length === 1 ? "team" : "teams"} available in Room ${room.roomId}.`
                    : `Pick an open team and set your unique manager name for Room ${room.roomId}.`}
                  {fairMidJoinLakh !== null &&
                    ` First-time, untouched teams may start at the room-average purse. Previously managed teams retain their actual purse and squad.`}
                </p>
              </div>
              {!hasOpenTeam && (
                <div className="open-lifecycle-banner is-warning" role="status" style={{ marginBottom: 12 }}>
                  <Clock size={16} aria-hidden="true" />
                  <div>
                    <strong>Room is currently full</strong>
                    <p>All franchise seats are claimed. You can browse other tables in Open Rooms or wait for a seat to open.</p>
                  </div>
                  <Link href="/open-rooms" className="secondary-button">Open Rooms</Link>
                </div>
              )}
              <form onSubmit={handleJoinTeam} className="join-gate-form">
                <div className="lobby-field">
                  <label htmlFor="join-manager-name">YOUR UNIQUE MANAGER NAME</label>
                  <input
                    id="join-manager-name"
                    type="text"
                    maxLength={24}
                    value={joinName}
                    onChange={(e) => setJoinName(e.target.value)}
                    placeholder="Enter your name..."
                    required
                  />
                </div>
                <div className="team-picker-grid">
                  {visibleTeams.map((team) => {
                    const meta = getTeamMeta(team.code, team);
                    const taken = Boolean(team.ownerParticipantId);
                    const displayPurseLakh =
                      isLiveVisitor && fairMidJoinLakh !== null && !team.hasManagedBefore && team.spentLakh === 0 && team.squad.length === 0
                        ? Math.min(team.purseLakh, Math.max(fairMidJoinLakh, room.currentAuction?.status === "active" && room.currentAuction.highestTeamCode === team.code ? room.currentAuction.currentBidLakh : 0))
                        : team.purseLakh;
                    return (
                      <button
                        key={team.code}
                        type="button"
                        disabled={taken}
                        className={`team-pick-btn ${joinTeam === team.code ? "selected" : ""} ${taken ? "taken" : ""}`}
                        style={{ "--team-color": meta.color } as CSSProperties}
                        onClick={() => setJoinTeam(team.code)}
                      >
                        <TeamLogo code={team.code} team={team} size="sm" rounded="square" />
                        <div className="team-pick-copy">
                          <strong>{team.code}</strong>
                          <small>
                            {taken
                              ? team.ownerName
                              : isLiveVisitor
                                ? team.hasManagedBefore || team.spentLakh > 0 || team.squad.length > 0
                                  ? `${formatMoney(displayPurseLakh)} · ${team.squad.length} players · Take over`
                                  : `${formatMoney(displayPurseLakh)} · Open`
                                : meta.shortName}
                          </small>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {isLiveVisitor && selectedTeam && (inheriting || leadingCommitment > 0) && <div role="status" className="open-lifecycle-banner" style={{marginTop:8}}>
                  <div><strong>You inherit this franchise</strong><p>{selectedTeam.squad.length} players · {formatMoney(selectedTeam.purseLakh)} remaining purse.{leadingCommitment > 0 ? ` Current leading bid: ${formatMoney(leadingCommitment)} (remains binding if won).` : ""} Existing squad and auction history stay with the team.</p></div>
                </div>}
                <button type="submit" className="primary-cta" disabled={joinBusy || !hasOpenTeam || !ctrl.online}>
                  {joinBusy ? "JOINING..." : `ENTER AS ${joinTeam}`}
                </button>
              </form>
            </>
          )}
        </section>
        );
        return isLiveModal ? (
          <div className="live-entry-backdrop" role="dialog" aria-modal="true" aria-labelledby="live-join-title">
            {gateCard}
          </div>
        ) : gateCard;
      })()}

      {room.status === "waiting" && (
        <section className="arena-card waiting-room-card">
          <div className="waiting-head">
            <div>
              <span className="section-kicker">
                WAITING ROOM · {room.teams.length} FRANCHISES · {room.settings.auctionMode?.toUpperCase() || "MEGA"} AUCTION
              </span>
              <h2>Invite friends &amp; lock in franchise tables</h2>
              <div className="waiting-meta-pills">
                <span className="waiting-meta-pill"><strong>{room.teams.filter(t=>Boolean(t.ownerParticipantId)).length}/{room.teams.length}</strong> managers joined</span>
                <span className="waiting-meta-pill">
                  Purse <strong>{formatMoney(room.settings.startingPurseLakh)}</strong>
                </span>
                <span className="waiting-meta-pill">
                  Timer <strong>{room.settings.bidTimerSeconds}s</strong>
                </span>
                <span className={`waiting-meta-pill ${room.settings.aiBotsEnabled ? "is-ai" : "is-friends"}`}>
                  {room.settings.aiBotsEnabled
                    ? `AI Rivals · ${room.settings.aiDifficulty === "elite" ? "Elite" : room.settings.aiDifficulty === "beginner" ? "Beginner" : "Pro"}`
                    : "Friends Only"}
                </span>
                {room.settings.isOpenMatchmaking && (
                  <span className="waiting-meta-pill is-open-match">Open Matchmaking</span>
                )}
                {room.settings.isPrivate && (
                  <span className="waiting-meta-pill">Private Passcode</span>
                )}
              </div>
            </div>
            {isHost && (
              <button
                type="button"
                className="primary-cta"
                disabled={busy}
                onClick={() => void emitWsOrRest("room:start", { roomId: normalizedRoomId }, () => api.start(normalizedRoomId))}
              >
                <Play size={16} /> START AUCTION
              </button>
            )}
          </div>

          <ChampionshipRules room={room} />

          {room.settings.isOpenMatchmaking && (() => {
            const serverNow = nowMs + (ctrl.clockOffsetMs || 0);
            const autoStartSec = room.autoStartAt ? Math.max(0, Math.ceil((room.autoStartAt - serverNow) / 1000)) : null;
            const disbandSec = room.waitingExpiresAt ? Math.max(0, Math.ceil((room.waitingExpiresAt - serverNow) / 1000)) : null;
            if (autoStartSec !== null) {
              return (
                <div className="open-lifecycle-banner is-starting" role="status" aria-live="polite">
                  <Clock size={16} aria-hidden="true" />
                  <div>
                    <strong>Auto-starting in {autoStartSec}s</strong>
                    <p>
                      {liveManagers} managers are ready. The auction begins automatically when the timer hits zero.
                      If a manager leaves before start, the room returns to waiting for a 2nd manager.
                    </p>
                  </div>
                </div>
              );
            }
            if (disbandSec !== null) {
              return (
                <div className="open-lifecycle-banner is-warning" role="status" aria-live="polite">
                  <Clock size={16} aria-hidden="true" />
                  <div>
                    <strong>Waiting for a 2nd manager · Disbands in {disbandSec}s</strong>
                    <p>
                      Open matchmaking rooms need at least 2 human managers to start. Share the link below or wait for
                      someone from Open Rooms—if no 2nd manager joins within 120 seconds, this room closes automatically.
                    </p>
                  </div>
                </div>
              );
            }
            return null;
          })()}

          <div className={`share-box kinetic-invite-box ${linkCopied ? "is-copied" : ""}`}>
            <button
              type="button"
              className="kinetic-link-trigger"
              onClick={handleCopyShareLink}
              title="Click to copy invite link"
            >
              <span className="kinetic-live-pill">
                <span className="kinetic-live-dot" aria-hidden="true" />
                <Link2 size={11} />
                {linkCopied ? "COPIED" : "ROOM LINK"}
              </span>
              <span className="kinetic-url-wrap">
                <span className="kinetic-url-prefix">{shareUrl.replace(new RegExp(`${normalizedRoomId}$`), "")}</span>
                <span className="kinetic-url-code" data-text={normalizedRoomId}>
                  {normalizedRoomId}
                </span>
              </span>
            </button>
            <div className="share-box-actions">
              <button type="button" className="secondary-button kinetic-copy-btn" onClick={handleCopyShareLink}>
                {linkCopied ? <Check size={13} /> : <Copy size={13} />}
                {linkCopied ? "Copied!" : "Copy Link"}
              </button>
              <button type="button" className="arena-share-wa" onClick={shareWhatsApp}>
                <Share2 size={13} /> WhatsApp
              </button>
            </div>
          </div>

          {isHost && room.teams.length < 15 && (
            <div className="expansion-builder" style={{ marginBottom: "14px" }}>
              <div className="expansion-head">
                <span>+ Add Expansion Franchise ({room.teams.length}/15):</span>
                <div className="expansion-presets">
                  {EXPANSION_TEAM_PRESETS.filter((p) => !room.teams.some((t) => t.code === p.code)).map((preset) => (
                    <button
                      key={preset.code}
                      type="button"
                      disabled={busy}
                      className="expansion-preset-btn"
                      onClick={() => void handleAddTeamInRoom(preset.code, preset.fullName, preset.color)}
                    >
                      <Plus size={11} /> {preset.code}
                    </button>
                  ))}
                </div>
              </div>
              <div className="expansion-custom-row">
                <input
                  type="text"
                  maxLength={5}
                  value={newTeamCode}
                  onChange={(e) => setNewTeamCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                  placeholder="Code (e.g. VZG)"
                />
                <input
                  type="text"
                  maxLength={32}
                  value={newTeamName}
                  onChange={(e) => setNewTeamName(e.target.value)}
                  placeholder="Custom franchise name"
                />
                <input
                  type="color"
                  value={newTeamColor}
                  onChange={(e) => setNewTeamColor(e.target.value)}
                  className="expansion-color-input"
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => void handleAddTeamInRoom(newTeamCode, newTeamName, newTeamColor)}
                >
                  Add
                </button>
              </div>
            </div>
          )}

          <div className="waiting-teams-grid waiting-franchise-cards">
            {room.teams.map((team) => {
              const meta = getTeamMeta(team.code, team);
              const owner = (room.participants || []).find((p) => p.id === team.ownerParticipantId);
              return (
                <div
                  key={team.code}
                  className={`waiting-team-tile ${team.ownerParticipantId ? "claimed" : ""}`}
                  style={{ "--team-color": meta.color } as CSSProperties}
                >
                  <TeamLogo code={team.code} team={team} size="sm" rounded="square" />
                  <div className="waiting-team-info">
                    <strong>
                      {meta.shortName} ({team.code})
                    </strong>
                    <small className={owner ? "status-claimed" : team.isAiControlled ? "status-ai" : "status-open"}>
                      {owner ? `${owner.name}${owner.isHost ? " · HOST" : ""}${owner.connected ? " · Connected" : " · Reconnecting"}` : team.isAiControlled ? "AI Rival" : "Open Slot"}
                    </small>
                  </div>
                  {isHost && owner && !owner.isHost && (
                    <button
                      type="button"
                      className="switch-team-btn"
                      disabled={busy || !ctrl.online}
                      title={`Moderate ${owner.name} — permanently release the franchise`}
                      onClick={() => void handleRevokeParticipant(owner.id, owner.name, false)}
                    >
                      <UserX size={11} style={{ display: "inline", verticalAlign: "-1px", marginRight: 3 }} />
                      Revoke
                    </button>
                  )}
                  {myParticipant && !team.ownerParticipantId && (
                    <button
                      type="button"
                      className="switch-team-btn"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          applyRoomState(
                            await api.joinRoom(normalizedRoomId, {
                              participantId,
                              managerName: myParticipant.name,
                              teamCode: team.code,
                            }),
                          );
                        } catch (err) {
                          showToast(err instanceof Error ? err.message : "Could not switch team.");
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Switch
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
