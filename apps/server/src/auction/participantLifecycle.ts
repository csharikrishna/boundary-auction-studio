import type { RoomState } from "../types.js";
import { invalidateTeamTrades } from "./transfers.js";

/** Claims or updates a franchise seat for a participant, calibrating purse for mid-game joiners. */
export function joinRoomParticipant(
  state: RoomState,
  payload: { participantId: string; managerName: string; teamCode: string; connected?: boolean },
): { targetTeamCode: string; targetTeamName: string; calibratedPurseNote: string } {
  const participantId = payload.participantId.trim();
  const managerName = payload.managerName.trim().replace(/\s+/g, " ");
  const teamCode = payload.teamCode.trim().toUpperCase();

  if (!participantId) throw new Error("Participant ID is required.");
  if (managerName.length < 2 || managerName.length > 24) {
    throw new Error("Manager name must be between 2 and 24 characters.");
  }

  const previousSeat = state.participants?.find((p) => p.id === participantId);
  if (state.status !== "waiting" && previousSeat && previousSeat.teamCode !== teamCode) {
    throw new Error("Cannot switch franchises after the auction starts.");
  }
  if (state.status === "complete") throw new Error("Auction has completed.");
  const targetTeam = state.teams.find((item) => item.code === teamCode);
  if (!targetTeam) throw new Error("Select a valid IPL franchise.");

  const participants = state.participants || (state.participants = []);
  const duplicateName = participants.find(
    (item) => item.id !== participantId && item.name.toLowerCase() === managerName.toLowerCase(),
  );
  if (duplicateName) {
    throw new Error(`Manager name "${managerName}" is already taken in this room.`);
  }
  if (targetTeam.ownerParticipantId && targetTeam.ownerParticipantId !== participantId) {
    throw new Error(`${targetTeam.name} is already managed by ${targetTeam.ownerName}.`);
  }

  for (const team of state.teams) {
    if (team.ownerParticipantId === participantId && team.code !== teamCode) {
      invalidateTeamTrades(state, team.code);
      team.ownerName = null;
      team.ownerParticipantId = null;
      team.isAiControlled = Boolean(state.settings.aiBotsEnabled);
    }
  }

  targetTeam.ownerName = managerName;
  targetTeam.ownerParticipantId = participantId;
  targetTeam.isAiControlled = false;

  const existing = participants.find((item) => item.id === participantId);
  let calibratedPurseNote = "";
  if (!existing && state.status !== "waiting" && targetTeam.spentLakh === 0 && targetTeam.squad.length === 0) {
    const activePeers = state.teams.filter(
      (t) => t.code !== targetTeam.code && (t.ownerParticipantId || t.spentLakh > 0 || t.squad.length > 0),
    );
    if (activePeers.some((t) => t.spentLakh > 0 || t.squad.length > 0)) {
      const avgRemaining = activePeers.reduce((sum, t) => sum + t.purseLakh, 0) / activePeers.length;
      const fairPurse = Math.min(targetTeam.purseLakh, Math.max(200, Math.round(avgRemaining / 5) * 5));
      if (fairPurse < targetTeam.purseLakh) {
        targetTeam.purseLakh = fairPurse;
        calibratedPurseNote = ` Starting purse calibrated to ₹${(fairPurse / 100).toFixed(2)} Cr (room average).`;
      }
    }
  }

  if (existing) {
    existing.name = managerName;
    existing.teamCode = teamCode;
    existing.connected = existing.connected || payload.connected !== false;
  } else {
    const isHost = !state.hostParticipantId;
    if (isHost) state.hostParticipantId = participantId;
    participants.push({
      id: participantId,
      name: managerName,
      teamCode,
      isHost,
      connected: payload.connected !== false,
      joinedAt: new Date().toISOString(),
    });
  }

  return { targetTeamCode: targetTeam.code, targetTeamName: targetTeam.name, calibratedPurseNote };
}

/** Revokes a participant seat (self sign-out or host kick) and transfers host if needed. */
export function revokeRoomParticipant(
  state: RoomState,
  opts: { targetSeatId?: string; actorParticipantId: string | symbol; selfSignOut?: boolean },
  seatId: (raw?: string | null) => string | null,
): { revokedRawParticipantId: string; revokedSeatId: string; systemMessages: string[] } {
  const participants = state.participants || (state.participants = []);
  let targetIndex = -1;

  if (opts.selfSignOut) {
    const actor = typeof opts.actorParticipantId === "string" ? opts.actorParticipantId.trim() : "";
    if (!actor) throw new Error("Join the room before signing out.");
    targetIndex = participants.findIndex((p) => p.id === actor);
    if (targetIndex < 0) throw new Error("Active room session not found.");
  } else {
    const targetSeat = (opts.targetSeatId || "").trim();
    if (!targetSeat) throw new Error("Specify a participant seat to revoke.");
    targetIndex = participants.findIndex((p) => seatId(p.id) === targetSeat);
    if (targetIndex < 0) throw new Error("Participant seat not found.");
    if (typeof opts.actorParticipantId === "string" && participants[targetIndex].id === opts.actorParticipantId.trim()) {
      throw new Error("Use Sign Out to revoke your own session.");
    }
  }

  const target = participants[targetIndex];
  const revokedRawParticipantId = target.id;
  const revokedSeatId = seatId(target.id) || target.id;
  const wasHost = state.hostParticipantId === target.id || target.isHost;

  for (const team of state.teams) {
    if (team.ownerParticipantId === target.id) {
      invalidateTeamTrades(state, team.code);
      team.ownerParticipantId = null;
      if (state.status === "waiting") {
        team.ownerName = null;
        team.isAiControlled = Boolean(state.settings.aiBotsEnabled);
      }
    }
  }

  if (state.status === "waiting") {
    participants.splice(targetIndex, 1);
  } else {
    target.connected = false;
    target.isHost = false;
  }

  const systemMessages: string[] = [];
  if (wasHost) {
    const remainingHost =
      participants.find((p) => p.id !== revokedRawParticipantId && p.connected) ||
      participants.find((p) => p.id !== revokedRawParticipantId) ||
      null;
    state.hostParticipantId = remainingHost ? remainingHost.id : null;
    for (const p of participants) p.isHost = Boolean(remainingHost && p.id === remainingHost.id);
    if (remainingHost) {
      systemMessages.push(`${target.name} session ended. Host transferred to ${remainingHost.name}.`);
    }
  }

  systemMessages.push(
    opts.selfSignOut ? `${target.name} signed out of ${target.teamCode}.` : `Host revoked ${target.name}'s session.`,
  );
  return { revokedRawParticipantId, revokedSeatId, systemMessages };
}

/** Updates a participant's connection state and transfers host if the active host disconnects. */
export function applyParticipantConnectionState(
  state: RoomState,
  participantId: string,
  connected: boolean,
): { changed: boolean; allDisconnected: boolean; autoHostMessage?: string } {
  if (state.status === "complete" || !state.participants) {
    return { changed: false, allDisconnected: false };
  }
  const participant = state.participants.find((item) => item.id === participantId);
  if (!participant || participant.connected === connected) {
    return { changed: false, allDisconnected: false };
  }
  participant.connected = connected;
  let autoHostMessage: string | undefined;
  if (!connected && state.hostParticipantId === participantId) {
    const nextHost = state.participants.find((item) => item.id !== participantId && item.connected);
    if (nextHost) {
      participant.isHost = false;
      nextHost.isHost = true;
      state.hostParticipantId = nextHost.id;
      autoHostMessage = `Auto (host away) changed host to ${nextHost.name}`;
    }
  } else if (connected && !state.hostParticipantId) {
    for (const p of state.participants) p.isHost = false;
    participant.isHost = true;
    state.hostParticipantId = participant.id;
  }
  return {
    changed: true,
    allDisconnected: !connected && state.participants.every((item) => !item.connected),
    autoHostMessage,
  };
}
