import { createHash } from "node:crypto";
import type { ChatMessage, RoomState, RoomStats } from "../types.js";
import type { PersistedRoomSnapshot } from "./engineTypes.js";
import { computeNextBidLakh } from "./rules.js";
import { championshipPlan } from "./resultPolicy.js";

/** Deterministically derives an opaque seat identifier from a raw participant credential. */
export function computeSeatId(seatSalt: string, rawParticipantId?: string | null): string | null {
  const clean = rawParticipantId?.trim();
  if (!clean) return null;
  if (clean === "system" || clean.startsWith("seat_")) return clean;
  const digest = createHash("sha256").update(`${seatSalt}:${clean}`).digest("hex").slice(0, 16);
  return `seat_${digest}`;
}

/** Projects a public RoomState snapshot with participant secrets and webhooks stripped. */
export function sanitizePublicRoomState(
  state: RoomState,
  stats: RoomStats,
  seatId: (id?: string | null) => string | null,
  viewerParticipantId?: string,
): RoomState {
  const seats = new Map<string, string | null>();
  const seat = (id: string) => {
    if (!seats.has(id)) seats.set(id, seatId(id));
    return seats.get(id) ?? null;
  };
  const settings = { ...state.settings };
  delete settings.webhookUrl;

  const teams = state.teams.map((t) => ({
    ...t,
    squad: [...t.squad],
    ...(t.playingXI ? { playingXI: [...t.playingXI] } : {}),
    ownerParticipantId: t.ownerParticipantId ? seat(t.ownerParticipantId) : null,
  }));

  const participants = state.participants
    ? state.participants.map((p) => ({
        ...p,
        id: seat(p.id) || p.id,
      }))
    : undefined;

  const chat = state.chat
    ? state.chat.map((msg) =>
        !msg.isSystem && msg.senderId && msg.senderId !== "system"
          ? { ...msg, senderId: seat(msg.senderId) || msg.senderId }
          : msg,
      )
    : undefined;

  const transfers = state.transfers
    ? state.transfers.map((listing) => ({
        ...listing,
        offers: listing.offers.map((o) => ({ ...o })),
        ...(listing.agreement ? { agreement: { ...listing.agreement, sellerSeat: "", buyerSeat: "" } } : {}),
      }))
    : undefined;

  const swaps = state.swaps
    ? state.swaps.map((swap) => ({ ...swap, fromSeat: "", toSeat: "" }))
    : undefined;

  return {
    ...state,
    serverNow: Date.now(),
    ...(state.status!=="complete"&&state.resultPolicy==="championship-v1"?{resultPreview:championshipPlan(state)}:{}),
    settings,
    currentAuction: state.currentAuction ? { ...state.currentAuction } : null,
    teams,
    participants,
    chat,
    transfers,
    swaps,
    stats,
    hostParticipantId: state.hostParticipantId ? seat(state.hostParticipantId) : null,
    ...(viewerParticipantId?.trim() ? { viewerSeatId: seat(viewerParticipantId) } : {}),
  };
}

/** Replays trailing append-only audit events onto an older hydrated room snapshot. */
export function replayTrailingAuditEvents(opts: {
  roomId: string;
  initialVersion: number;
  events: Array<{ version: number; event_type: string; payload_json: Record<string, unknown>; snapshot_json?: PersistedRoomSnapshot | null }>;
  getState: () => RoomState;
  applySnapshot: (snap: PersistedRoomSnapshot) => void;
  incrementTotalBids: () => void;
}): boolean {
  let recovered = false;
  let curVersion = opts.initialVersion;

  for (const ev of opts.events) {
    if (ev.version <= curVersion) continue;
    if (ev.snapshot_json?.state?.roomId === opts.roomId && ev.snapshot_json.state.version === ev.version && ev.version > curVersion) {
      opts.applySnapshot(ev.snapshot_json);
      curVersion = ev.snapshot_json.state.version ?? ev.version;
      recovered = true;
      continue;
    }
    if (ev.version !== curVersion + 1) continue;
    const latestState = opts.getState();
    if (ev.event_type === "BID_PLACED" && latestState.status === "active" && latestState.currentAuction) {
      const p = ev.payload_json;
      const playerId = String(p.playerId || "");
      const teamCode = String(p.teamCode || "");
      const amountLakh = Number(p.currentBidLakh || 0);
      if (playerId === latestState.currentAuction.player.id && amountLakh > 0 && teamCode) {
        latestState.currentAuction.currentBidLakh = amountLakh;
        latestState.currentAuction.highestTeamCode = teamCode;
        if (latestState.auctionBidCounts) {
          latestState.auctionBidCounts[teamCode] = (latestState.auctionBidCounts[teamCode] || 0) + 1;
        }
        latestState.currentAuction.bidCount = Number(p.bidCount || latestState.currentAuction.bidCount + 1);
        latestState.currentAuction.nextBidLakh = Number(
          p.nextBidLakh || computeNextBidLakh(latestState.currentAuction, latestState.settings),
        );
        latestState.currentAuction.deadlineAt = Number(p.deadlineAt || 0);
        if (p.topEvent && typeof p.topEvent === "object") {
          const event = p.topEvent as RoomState["events"][number];
          latestState.events = [event, ...latestState.events.filter(item => item.id !== event.id)].slice(0, 40);
        }
        if (p.auctionBidCounts && typeof p.auctionBidCounts === "object") latestState.auctionBidCounts = p.auctionBidCounts as Record<string, number>;
        if ("lastMeaningfulActivityAt" in p) latestState.lastMeaningfulActivityAt = typeof p.lastMeaningfulActivityAt === "number" ? p.lastMeaningfulActivityAt : undefined;
        if ("inactivityWarningAt" in p) latestState.inactivityWarningAt = typeof p.inactivityWarningAt === "number" ? p.inactivityWarningAt : null;
        if ("inactivityPauseAt" in p) latestState.inactivityPauseAt = typeof p.inactivityPauseAt === "number" ? p.inactivityPauseAt : null;
        opts.incrementTotalBids();
        latestState.version = ev.version;
        curVersion = ev.version;
        recovered = true;
      }
    } else if (ev.event_type === "CHAT_SENT" && ev.payload_json.msg && typeof ev.payload_json.msg === "object") {
      const chatMsg = ev.payload_json.msg as ChatMessage;
      const chat = latestState.chat || (latestState.chat = []);
      if (!chat.some((c) => c.id === chatMsg.id)) {
        chat.push(chatMsg);
        if (chat.length > 60) latestState.chat = chat.slice(-60);
      }
      latestState.version = ev.version;
      if (chatMsg.roomPoolVersion !== undefined) latestState.poolVersion = chatMsg.roomPoolVersion;
      curVersion = ev.version;
      recovered = true;
    }
  }
  if (opts.events.some(ev => ev.version > curVersion)) throw new Error("Incomplete room audit history; a newer checkpoint is required.");
  return recovered;
}
