import { createHash } from "node:crypto";
import type { RoomState } from "../types.js";
import { invalidateTeamTrades } from "./transfers.js";
import { OPEN_ROOM_AUTO_START_MS, OPEN_ROOM_WAIT_DISBAND_MS, OPEN_ROOM_DISCONNECT_GRACE_MS } from "./engineTypes.js";

export const SEAT_RELEASE_GRACE_MS = 60_000;

/** Preserve the existing idle-room pause policy; publication belongs to the engine. */
export function pauseDisconnectedRoom(state: RoomState, now: number): boolean {
  if (state.status !== "active" || state.paused || !state.currentAuction) return false;
  if ((state.participants || []).some(p => p.connected)) return false;
  state.paused = true;
  state.pausedReason = "disconnect";
  state.pausedRemainingMs = Math.max(2000, state.currentAuction.deadlineAt - now);
  return true;
}

export function reconcileOpenLobby(state: RoomState, now = Date.now()): void {
  if (!state.settings.isOpenMatchmaking || state.status === "complete") return;
  const connected = (state.participants ?? []).filter(p => p.connected).length;
  if (connected > 0) {
    state.allDisconnectedAt = null;
    state.disbandAt = null;
  } else if (state.status !== "waiting") {
    state.allDisconnectedAt ??= now;
    state.disbandAt ??= state.allDisconnectedAt + OPEN_ROOM_DISCONNECT_GRACE_MS;
  }
  if (state.status !== "waiting") return;
  if (connected >= 2) {
    state.waitingExpiresAt = null;
    state.autoStartAt ??= now + OPEN_ROOM_AUTO_START_MS;
  } else {
    state.autoStartAt = null;
    state.waitingExpiresAt ??= now + OPEN_ROOM_WAIT_DISBAND_MS;
  }
}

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
      team.hasManagedBefore = true;
      team.ownerName = null;
      team.ownerParticipantId = null;
      team.isAiControlled = Boolean(state.settings.aiBotsEnabled);
    }
  }

  const previouslyManaged = Boolean(targetTeam.hasManagedBefore || targetTeam.ownerParticipantId);
  targetTeam.hasManagedBefore = true;
  targetTeam.ownerName = managerName;
  targetTeam.ownerParticipantId = participantId;
  targetTeam.isAiControlled = false;

  const existing = participants.find((item) => item.id === participantId);
  let calibratedPurseNote = "";
  if (!existing && !previouslyManaged && state.status !== "waiting" && targetTeam.spentLakh === 0 && targetTeam.squad.length === 0) {
    const activePeers = state.teams.filter(
      (t) => t.code !== targetTeam.code && (t.ownerParticipantId || t.spentLakh > 0 || t.squad.length > 0),
    );
    if (activePeers.some((t) => t.spentLakh > 0 || t.squad.length > 0)) {
      const avgRemaining = activePeers.reduce((sum, t) => sum + t.purseLakh, 0) / activePeers.length;
      const reserved = state.currentAuction?.status === "active" && state.currentAuction.highestTeamCode === targetTeam.code ? state.currentAuction.currentBidLakh : 0;
      const fairPurse = Math.min(targetTeam.purseLakh, Math.max(reserved, Math.round(avgRemaining / 5) * 5, 0));
      if (fairPurse < targetTeam.purseLakh) {
        targetTeam.purseAdjustmentLakh = (targetTeam.purseAdjustmentLakh ?? 0) + fairPurse - targetTeam.purseLakh;
        targetTeam.purseLakh = fairPurse;
        calibratedPurseNote = ` Starting purse calibrated to ₹${(fairPurse / 100).toFixed(2)} Cr (room average).`;
      }
    }
  }

  if (existing) {
    existing.name = managerName;
    existing.teamCode = teamCode;
    existing.connected = existing.connected || payload.connected !== false;
    if (existing.connected) existing.awaySince = null;
    else existing.awaySince ??= Date.now();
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
      awaySince: payload.connected === false ? Date.now() : null,
    });
  }

  return { targetTeamCode: targetTeam.code, targetTeamName: targetTeam.name, calibratedPurseNote };
}

/** Revokes a participant seat (self sign-out or host kick) and transfers host if needed. */
export function revokeRoomParticipant(
  state: RoomState,
  opts: { targetSeatId?: string; actorParticipantId: string | symbol; selfSignOut?: boolean; onlyAway?: boolean },
  seatId: (raw?: string | null) => string | null,
): { revokedRawParticipantId: string; revokedSeatId: string; systemMessages: string[] } {
  if (state.status === "complete") throw new Error("Completed auction is read-only.");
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
  if (opts.onlyAway && (target.connected || target.awaySince == null || Date.now() - target.awaySince < SEAT_RELEASE_GRACE_MS)) {
    throw new Error("Manager is connected or still within the reconnect grace period.");
  }
  const revokedRawParticipantId = target.id;
  const revokedSeatId = seatId(target.id) || target.id;
  const wasHost = state.hostParticipantId === target.id || target.isHost;

  for (const team of state.teams) {
    if (team.ownerParticipantId === target.id) {
      invalidateTeamTrades(state, team.code);
      team.hasManagedBefore = true;
      team.ownerParticipantId = null;
      team.ownerName = null;
      team.isAiControlled = Boolean(state.settings.aiBotsEnabled);
    }
  }

  participants.splice(targetIndex, 1);

  if (state.kickVotes) {
    delete state.kickVotes[revokedSeatId];
    for (const key of Object.keys(state.kickVotes)) {
      const next = state.kickVotes[key].filter((id) => id !== revokedSeatId);
      if (next.length) state.kickVotes[key] = next;
      else delete state.kickVotes[key];
    }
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
  participant.awaySince = connected ? null : Date.now();
  let autoHostMessage: string | undefined;
  if (!connected && state.hostParticipantId === participantId) {
    const nextHost = state.participants.find((item) => item.id !== participantId && item.connected);
    if (nextHost) {
      participant.isHost = false;
      nextHost.isHost = true;
      state.hostParticipantId = nextHost.id;
      autoHostMessage = `Auto (host away) changed host to ${nextHost.name}`;
    }
  } else if (connected && (!state.hostParticipantId || (state.allDisconnectedAt != null && !state.participants.some(p => p.id === state.hostParticipantId && p.connected)))) {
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

/** Records or toggles a majority vote-kick against another manager and revokes on threshold. */
export function castVoteKick(
  state: RoomState,
  opts: { targetSeatId: string; actorParticipantId: string },
  seatId: (raw?: string | null) => string | null,
): {
  kicked: boolean;
  voteCount: number;
  requiredVotes: number;
  targetName: string;
  targetTeamCode: string;
  revokedRawParticipantId?: string;
  revokedSeatId?: string;
  systemMessages: string[];
} {
  if (state.status === "complete") throw new Error("Auction has completed.");
  const participants = state.participants || [];
  const actor = participants.find((p) => p.id === opts.actorParticipantId.trim());
  if (!actor) throw new Error("Only joined managers can vote to kick.");
  const targetSeat = opts.targetSeatId.trim();
  const target = participants.find((p) => seatId(p.id) === targetSeat);
  if (!target) throw new Error("Target manager not found.");
  if (target.id === actor.id) throw new Error("You cannot vote to kick yourself.");
  if (participants.length < 3) throw new Error("At least 3 human managers are required for a vote kick.");

  const actorSeat = seatId(actor.id) || actor.id;
  const requiredVotes = Math.floor((participants.length - 1) / 2) + 1;
  const kickVotes = state.kickVotes || (state.kickVotes = {});
  const validVoterSeats = new Set(participants.filter((p) => p.id !== target.id).map((p) => seatId(p.id) || p.id));
  const current = (kickVotes[targetSeat] || []).filter((id) => validVoterSeats.has(id));
  const idx = current.indexOf(actorSeat);
  if (idx >= 0) current.splice(idx, 1);
  else current.push(actorSeat);

  if (current.length) kickVotes[targetSeat] = current;
  else delete kickVotes[targetSeat];

  if (current.length >= requiredVotes) {
    const targetName = target.name;
    const targetTeamCode = target.teamCode;
    const revoked = revokeRoomParticipant(state, { targetSeatId: targetSeat, actorParticipantId: actor.id, selfSignOut: false }, seatId);
    return {
      kicked: true,
      voteCount: current.length,
      requiredVotes,
      targetName,
      targetTeamCode,
      revokedRawParticipantId: revoked.revokedRawParticipantId,
      revokedSeatId: revoked.revokedSeatId,
      systemMessages: [
        `🗳️ Majority vote (${current.length}/${requiredVotes}): ${targetName} was removed from ${targetTeamCode}.`,
        ...revoked.systemMessages.filter((m) => m.includes("Host transferred")),
      ],
    };
  }

  return {
    kicked: false,
    voteCount: current.length,
    requiredVotes,
    targetName: target.name,
    targetTeamCode: target.teamCode,
    systemMessages: [],
  };
}

/** Rotates a participant's credential in-place while preserving seat, host, franchise, and trade locks. */
export function rotateRoomParticipant(
  state: RoomState,
  oldRawParticipantId: string,
  newRawParticipantId: string,
  seatId: (raw?: string | null) => string | null,
): { teamCode: string; isHost: boolean } {
  const oldPid = oldRawParticipantId.trim();
  const newPid = newRawParticipantId.trim();
  if (state.status === "complete") throw new Error("Completed auction is read-only.");
  if (!oldPid || !newPid || oldPid === newPid) {
    throw new Error("Invalid credential rotation request.");
  }
  const participants = state.participants || (state.participants = []);
  if (participants.some(p => p.id === newPid) || state.teams.some(t => t.ownerParticipantId === newPid)) throw new Error("Prepared credential already owns a seat.");
  const participant = participants.find((p) => p.id === oldPid);
  if (!participant) {
    throw new Error("Participant session not found in this room.");
  }
  const ownedTeam = state.teams.find((t) => t.ownerParticipantId === oldPid);
  if (!ownedTeam) {
    throw new Error("Participant franchise seat not found.");
  }

  participant.id = newPid;
  if (state.hostParticipantId === oldPid) {
    state.hostParticipantId = newPid;
  }
  for (const team of state.teams) {
    if (team.ownerParticipantId === oldPid) {
      team.ownerParticipantId = newPid;
    }
  }

  const oldFp = createHash("sha256").update(oldPid).digest("hex");
  const newFp = createHash("sha256").update(newPid).digest("hex");
  for (const listing of state.transfers || []) {
    if (listing.agreement) {
      if (listing.agreement.sellerSeat === oldFp) listing.agreement.sellerSeat = newFp;
      if (listing.agreement.buyerSeat === oldFp) listing.agreement.buyerSeat = newFp;
    }
  }
  for (const swap of state.swaps || []) {
    if (swap.fromSeat === oldFp) swap.fromSeat = newFp;
    if (swap.toSeat === oldFp) swap.toSeat = newFp;
  }

  const oldSeat = seatId(oldPid);
  const newSeat = seatId(newPid);
  if (oldSeat && newSeat && oldSeat !== newSeat && state.kickVotes) {
    const nextKickVotes: Record<string, string[]> = {};
    for (const [target, voters] of Object.entries(state.kickVotes)) {
      const nextTarget = target === oldSeat ? newSeat : target;
      nextKickVotes[nextTarget] = voters.map((v) => (v === oldSeat ? newSeat : v));
    }
    state.kickVotes = nextKickVotes;
  }

  return { teamCode: ownedTeam.code, isHost: state.hostParticipantId === newPid };
}
