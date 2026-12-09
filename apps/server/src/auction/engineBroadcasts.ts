import { randomUUID } from "node:crypto";
import type {
  AuctionEvent,
  BidTickDelta,
  ChatMessage,
  CurrentAuction,
  LotStateDelta,
  PresenceDelta,
  Purchase,
  RoomState,
  RoomStats,
} from "../types.js";
import type { EngineAuditEvent, PersistedRoomSnapshot } from "./engineTypes.js";
import { computeNextBidLakh } from "./rules.js";

/** Determines whether an audit event should attach a milestone checkpoint snapshot. */
export function isAuditMilestone(eventType: string, version: number): boolean {
  return (
    eventType === "ROOM_CREATED" ||
    eventType === "AUCTION_STARTED" ||
    eventType === "AUCTION_COMPLETED" ||
    eventType === "PARTICIPANT_JOINED" ||
    eventType === "PARTICIPANT_REVOKED" ||
    eventType.startsWith("TRADE_") ||
    eventType.startsWith("SWAP_") ||
    version % 100 === 0
  );
}

/** Builds an EngineAuditEvent, optionally attaching a compact milestone snapshot. */
export function buildAuditEventRecord(
  roomId: string,
  version: number,
  eventType: string,
  actorSeat: string | null,
  payload: Record<string, unknown>,
  includeSnapshot: boolean,
  exportSnapshot: () => PersistedRoomSnapshot | null,
): EngineAuditEvent {
  const attachSnapshot = includeSnapshot && isAuditMilestone(eventType, version);
  return {
    roomId,
    version: version || 1,
    eventType,
    actorSeat,
    payload,
    ...(attachSnapshot ? { snapshot: exportSnapshot() ?? undefined } : {}),
  };
}

/** Builds a compact BidTickDelta payload from the current active auction. */
export function buildBidTickDelta(state: RoomState, auction: CurrentAuction, totalBids: number): BidTickDelta {
  return {
    roomId: state.roomId,
    version: state.version!,
    serverNow: Date.now(),
    lastMeaningfulActivityAt: state.lastMeaningfulActivityAt ?? null,
    inactivityWarningAt: state.inactivityWarningAt ?? null,
    inactivityPauseAt: state.inactivityPauseAt ?? null,
    currentBidLakh: auction.currentBidLakh,
    nextBidLakh: auction.nextBidLakh ?? computeNextBidLakh(auction, state.settings),
    highestTeamCode: auction.highestTeamCode,
    bidCount: auction.bidCount,
    deadlineAt: auction.deadlineAt,
    totalBids,
    topEvent: state.events[0],
    auctionBidCounts: state.auctionBidCounts ? { ...state.auctionBidCounts } : undefined,
  };
}

/** Builds a compact LotStateDelta payload for lot transitions, pauses, and timer edits. */
export function buildLotStateDelta(
  state: RoomState,
  stats: RoomStats,
  opts?: { includeUpcoming?: boolean; bidTimerSeconds?: number; soldPurchase?: LotStateDelta["soldPurchase"] },
): LotStateDelta {
  return {
    roomId: state.roomId,
    version: state.version!,
    poolVersion: state.poolVersion || 1,
    serverNow: Date.now(),
    status: state.status,
    paused: Boolean(state.paused),
    pausedRemainingMs: state.pausedRemainingMs ?? null,
    pausedReason: state.pausedReason ?? null,
    lastMeaningfulActivityAt: state.lastMeaningfulActivityAt ?? null,
    readyAdvanceAt: state.readyAdvanceAt ?? null,
    inactivityWarningAt: state.inactivityWarningAt ?? null,
    inactivityPauseAt: state.inactivityPauseAt ?? null,
    disbandAt: state.disbandAt ?? null,
    currentPlayerIndex: state.currentPlayerIndex,
    currentAuction: state.currentAuction ? { ...state.currentAuction } : null,
    lastLot: state.lastLot ?? null,
    ...(opts?.includeUpcoming && state.upcomingPlayers ? { upcomingPlayers: [...state.upcomingPlayers] } : {}),
    ...(opts?.bidTimerSeconds !== undefined ? { bidTimerSeconds: opts.bidTimerSeconds } : {}),
    ...(opts?.soldPurchase ? { soldPurchase: opts.soldPurchase } : {}),
    topEvent: state.events[0],
    stats,
  };
}

/** Builds a sanitized PresenceDelta payload with opaque seat IDs. */
export function buildPresenceDelta(state: RoomState, getSeatId: (raw?: string | null) => string | null): PresenceDelta {
  return {
    roomId: state.roomId,
    version: state.version!,
    serverNow: Date.now(),
    participants: (state.participants || []).map((p) => ({ ...p, id: getSeatId(p.id) || p.id })),
    hostParticipantId: state.hostParticipantId ? getSeatId(state.hostParticipantId) : null,
    allDisconnectedAt: state.allDisconnectedAt ?? null,
    disbandAt: state.disbandAt ?? null,
    autoStartAt: state.autoStartAt ?? null,
    waitingExpiresAt: state.waitingExpiresAt ?? null,
  };
}

/** Formats a Discord/Slack webhook summary message for auction milestones. */
export function formatWebhookSummary(roomId: string, event: string, data: Record<string, unknown>): string {
  return event === "PLAYER_SOLD"
    ? `🔨 SOLD: ${data.playerName} → ${data.teamCode} for ₹${Number(data.priceCrore || 0).toFixed(2)} Cr`
    : `🏆 Auction Completed in Room ${roomId}`;
}

/** Appends a capped recent event entry to RoomState.events. */
export function appendRoomEvent(
  state: RoomState,
  type: string,
  message: string,
  extra: Partial<Pick<AuctionEvent, "teamCode" | "playerName" | "priceLakh">> = {},
): void {
  state.events.unshift({
    id: randomUUID(),
    type,
    message,
    ...extra,
    managerName: extra.teamCode ? state.teams.find((t) => t.code === extra.teamCode)?.ownerName ?? undefined : undefined,
    at: new Date().toISOString(),
  });
  state.events = state.events.slice(0, 40);
}

/** Validates and appends a participant chat message, returning its seat-sanitized copy. */
export function appendUserChatMessage(
  state: RoomState,
  participantId: string,
  message: string,
  getSeatId: (raw?: string | null) => string | null,
): ChatMessage {
  if (state.status === "complete") throw new Error("Completed auction is read-only.");
  const text = message.trim();
  if (!text || text.length > 280) throw new Error("Chat message must be 1–280 characters.");
  const participant = (state.participants || []).find((item) => item.id === participantId);
  if (!participant) throw new Error("Join a team before sending chat messages.");
  const msg: ChatMessage = {
    id: randomUUID(),
    senderId: participant.id,
    senderName: participant.name,
    teamCode: participant.teamCode,
    message: text,
    at: new Date().toISOString(),
  };
  const chat = state.chat || (state.chat = []);
  chat.push(msg);
  if (chat.length > 60) state.chat = chat.slice(-60);
  return { ...msg, senderId: getSeatId(msg.senderId) || msg.senderId };
}

/** Appends a capped system chat message to RoomState.chat and returns it. */
export function appendSystemChatRecord(state: RoomState, message: string): ChatMessage {
  const chat = state.chat || (state.chat = []);
  const msg: ChatMessage = {
    id: randomUUID(),
    senderId: "system",
    senderName: "System",
    teamCode: null,
    message,
    isSystem: true,
    at: new Date().toISOString(),
  };
  chat.push(msg);
  if (chat.length > 60) state.chat = chat.slice(-60);
  return msg;
}

/** Emits purchase, event, webhook, lotDelta, and audit outputs for a finalized lot. */
export function emitLotFinalizeBroadcasts(
  roomId: string,
  state: RoomState,
  outcome: {
    soldPurchase?: LotStateDelta["soldPurchase"];
    purchase?: Purchase;
    eventType: string;
    eventMessage: string;
    teamCode?: string;
    playerId: string;
    playerName: string;
    priceLakh: number;
    webhookData?: Record<string, unknown>;
  },
  ops: {
    emitPurchase: (purchase: Purchase) => void;
    addEvent: (type: string, message: string, extra: Partial<Pick<AuctionEvent, "teamCode" | "playerName" | "priceLakh">>) => void;
    dispatchWebhook: (event: string, data: Record<string, unknown>) => void;
    publishLotDelta: (soldPurchase?: LotStateDelta["soldPurchase"]) => void;
    emitAudit: (eventType: string, payload: Record<string, unknown>) => void;
  },
): void {
  if (outcome.purchase) ops.emitPurchase(outcome.purchase);
  ops.addEvent(outcome.eventType, outcome.eventMessage, {
    ...(outcome.teamCode ? { teamCode: outcome.teamCode } : {}),
    playerName: outcome.playerName,
    ...(outcome.priceLakh ? { priceLakh: outcome.priceLakh } : {}),
  });
  if (outcome.webhookData) ops.dispatchWebhook("PLAYER_SOLD", outcome.webhookData);
  ops.publishLotDelta(outcome.soldPurchase);
  ops.emitAudit(outcome.eventType, {
    playerId: outcome.playerId,
    playerName: outcome.playerName,
    teamCode: outcome.teamCode ?? null,
    priceLakh: outcome.priceLakh,
  });
}

/** Executes a trade domain action and emits its event, publish, and audit outputs. */
export function executeRoomTradeCommand(
  state: RoomState,
  purchases: Purchase[],
  actorSeat: string,
  exec: (state: RoomState, purchases: Purchase[]) => { noop?: boolean; type: string; message: string; teamCode?: string | null; playerName?: string; priceLakh?: number },
  includePrice: boolean,
  ops: {
    addEvent: (type: string, message: string, extra: Partial<Pick<AuctionEvent, "teamCode" | "playerName" | "priceLakh">>) => void;
    publish: (forcePoolBump: boolean) => void;
    emitAudit: (eventType: string, actorSeat: string, payload: Record<string, unknown>) => void;
  },
): boolean {
  const ev = exec(state, purchases);
  if (ev.noop) return false;
  ops.addEvent(ev.type, ev.message, {
    teamCode: ev.teamCode,
    playerName: ev.playerName,
    ...(includePrice ? { priceLakh: ev.priceLakh } : {}),
  });
  ops.publish(ev.type === "TRADE_COMPLETED" || ev.type === "SWAP_ACCEPTED");
  ops.emitAudit(ev.type, actorSeat, {
    teamCode: ev.teamCode,
    playerName: ev.playerName,
    ...(includePrice ? { priceLakh: ev.priceLakh } : {}),
  });
  return true;
}
