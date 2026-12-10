import { randomUUID, randomInt } from "node:crypto";
import type {
  CurrentAuction,
  Franchise,
  LotStateDelta,
  Player,
  PlayerPrimaryImage,
  Purchase,
  RoomSettings,
  RoomState,
} from "../types.js";
import {
  computeNextBidLakh,
  DEFAULT_TEAMS,
  EXPANSION_COLORS,
  isAllowedWebhookDestination,
  MAX_TEAMS_PER_ROOM,
} from "./rules.js";
import { rankFranchises } from "./ranking.js";
import { calculateChampionship } from "./resultPolicy.js";
import { getDefaultEvidenceProvider, resolveRoomEvidenceProvider } from "./ai/playerEvidence.js";
import type { PerformanceEvidenceProvider } from "../auction-intelligence/decision.js";

/** Normalizes incoming room configuration within enforced bounds. */
export function normalizeRoomSettings(normalizedId: string, settings: RoomSettings): RoomSettings {
  return {
    bidTimerSeconds: Math.max(5, Math.min(60, Number(settings.bidTimerSeconds) || 20)),
    startingPurseLakh: Math.max(1000, Number(settings.startingPurseLakh) || 12000),
    bidIncrementLakh: Math.max(5, Number(settings.bidIncrementLakh) || 25),
    maxSquadSize: Math.max(11, Number(settings.maxSquadSize) || 25),
    maxOverseasPlayers: Math.max(1, Number(settings.maxOverseasPlayers) || 8),
    auctionMode: settings.auctionMode || "mega",
    bidIncrementMode: settings.bidIncrementMode || "fixed",
    autoAdvanceSeconds: settings.autoAdvanceSeconds ?? 0,
    aiBotsEnabled: Boolean(settings.aiBotsEnabled),
    ...(settings.aiDifficulty === "beginner" || settings.aiDifficulty === "pro" || settings.aiDifficulty === "elite"
      ? { aiDifficulty: settings.aiDifficulty }
      : {}),
    isPrivate: Boolean(settings.isPrivate),
    isOpenMatchmaking: Boolean(settings.isOpenMatchmaking) && !Boolean(settings.isPrivate) && !Boolean(settings.isTestRoom) && normalizedId !== "TEST" && normalizedId !== "STARTER",
    isTestRoom: Boolean(settings.isTestRoom) || normalizedId === "TEST",
    webhookUrl: isAllowedWebhookDestination(settings.webhookUrl) ? settings.webhookUrl : undefined,
  };
}

/** Builds the initial franchise lineup (10 core franchises + up to 5 expansion teams). */
export function buildInitialTeams(settings: RoomSettings, extraTeams?: RoomSettings["extraTeams"]): Franchise[] {
  const teams: Franchise[] = DEFAULT_TEAMS.map(({ code, name, color }) => ({
    code,
    name,
    color,
    purseLakh: settings.startingPurseLakh,
    spentLakh: 0,
    tradeNetLakh: 0,
    squad: [],
    maxSquadSize: settings.maxSquadSize,
    maxOverseasPlayers: settings.maxOverseasPlayers,
    ownerName: null,
    ownerParticipantId: null,
    isAiControlled: settings.aiBotsEnabled,
  }));

  const seenCodes = new Set(teams.map((t) => t.code));
  for (const [idx, extra] of (extraTeams || []).slice(0, MAX_TEAMS_PER_ROOM - DEFAULT_TEAMS.length).entries()) {
    const cleanCode = extra.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    const cleanName = extra.name.trim().replace(/\s+/g, " ");
    if (cleanCode.length < 2 || cleanCode.length > 5 || cleanName.length < 2) continue;
    if (seenCodes.has(cleanCode)) continue;
    seenCodes.add(cleanCode);
    teams.push({
      code: cleanCode,
      name: cleanName,
      color: extra.color || EXPANSION_COLORS[idx % EXPANSION_COLORS.length],
      purseLakh: settings.startingPurseLakh,
      spentLakh: 0,
      squad: [],
      maxSquadSize: settings.maxSquadSize,
      maxOverseasPlayers: settings.maxOverseasPlayers,
      ownerName: null,
      ownerParticipantId: null,
      isAiControlled: settings.aiBotsEnabled,
    });
  }
  return teams;
}

/** Opens the current queue lot into RoomState and initializes AI scheduling if enabled. */
export function openLotIntoState(
  state: RoomState,
  queue: Player[],
  enrichPlayer: (player: Player) => Player,
  aiStrategySeeds: Map<string, number>,
  aiNextActionAt: Map<string, number>,
  aiStepStartedAt?: Map<string, number>,
): boolean {
  const rawPlayer = queue[state.currentPlayerIndex];
  if (!rawPlayer) return false;
  const player = enrichPlayer(rawPlayer);
  state.upcomingPlayers = queue.slice(state.currentPlayerIndex + 1, state.currentPlayerIndex + 9).map((p) => enrichPlayer(p));
  const now = Date.now();
  const auction: CurrentAuction = {
    player,
    status: "active",
    currentBidLakh: player.basePrice,
    highestTeamCode: null,
    bidCount: 0,
    deadlineAt: now + state.settings.bidTimerSeconds * 1000,
  };
  auction.nextBidLakh = computeNextBidLakh(auction, state.settings);
  state.currentAuction = auction;

  if (state.settings.aiBotsEnabled) {
    if (!aiStrategySeeds.has(state.roomId)) aiStrategySeeds.set(state.roomId, randomInt(0, 2**32));
    aiStepStartedAt?.set(state.roomId, now);
    aiNextActionAt.set(state.roomId, now + 250);
  }
  return true;
}

/** Constructs an immutable purchase ledger record for a sold auction lot. */
export function buildPurchaseRecord(
  player: Player,
  team: Franchise,
  priceLakh: number,
  bidCount: number,
  resolveImage?: (playerId: string, playerName?: string) => PlayerPrimaryImage | null,
): Purchase {
  return {
    playerIndex: player.auctionIndex,
    playerId: player.id,
    playerName: player.name,
    teamName: team.name,
    teamCode: team.code,
    managerLabel: team.ownerName || undefined,
    role: player.role,
    priceLakh,
    auctionPriceLakh: priceLakh,
    auctionTeamCode: team.code,
    priceCrore: priceLakh / 100,
    basePriceLakh: player.basePrice,
    basePriceCrore: player.basePrice / 100,
    bidCount,
    country: player.country,
    isOverseas: player.isOverseas,
    isCapped: player.isCapped,
    auctionSet: player.set,
    previousTeam: player.previousTeam,
    specialization: player.specialization,
    bowlingCategory: player.bowlingCategory,
    battingStyle: player.battingStyle,
    bowlingStyle: player.bowlingStyle,
    primaryImage: resolveImage?.(player.id, player.name) ?? player.primaryImage ?? null,
  };
}

/** Cancels all open transfer listings and pending swap proposals when an auction completes. */
export function cancelOpenTradesOnComplete(state: RoomState): void {
  const nowIso = new Date().toISOString();
  for (const listing of state.transfers || []) {
    if (listing.status === "open") {
      listing.status = "cancelled";
      delete listing.agreement;
      listing.updatedAt = nowIso;
      for (const offer of listing.offers) {
        if (offer.status === "pending" || offer.status === "countered") {
          offer.status = "rejected";
          offer.updatedAt = listing.updatedAt;
        }
      }
    }
  }
  for (const swap of state.swaps || []) {
    if (swap.status === "pending") {
      swap.status = "cancelled";
      swap.resolutionReason = "Auction completed.";
      swap.revision = randomUUID();
      swap.updatedAt = nowIso;
    }
  }
}

/** Resolves an active lot as sold or unsold into RoomState and returns transition metadata. */
export function resolveCurrentLot(
  state: RoomState,
  queue: Player[],
  roomPurchases: Purchase[],
  roomUnsold: number[],
  scheduleAutoAdvance: boolean,
  resolveImage?: (playerId: string, playerName?: string) => PlayerPrimaryImage | null,
): {
  soldPurchase?: LotStateDelta["soldPurchase"];
  purchase?: Purchase;
  eventType: "PLAYER_SOLD" | "PLAYER_UNSOLD";
  eventMessage: string;
  teamCode?: string;
  playerId: string;
  playerName: string;
  priceLakh: number;
  webhookData?: Record<string, unknown>;
} | null {
  const auction = state.currentAuction;
  if (!auction || auction.status !== "active") return null;
  const nextUp = queue[state.currentPlayerIndex + 1];
  const nextNote = nextUp
    ? ` Next up: ${nextUp.name} (${nextUp.specialization || nextUp.role} · Base ₹${(nextUp.basePrice / 100).toFixed(2)} Cr).`
    : " Final lot complete.";

  let soldPurchase: LotStateDelta["soldPurchase"];
  let purchase: Purchase | undefined;
  let webhookData: Record<string, unknown> | undefined;
  let eventType: "PLAYER_SOLD" | "PLAYER_UNSOLD" = "PLAYER_UNSOLD";
  let eventMessage = `${auction.player.name} went unsold.${nextNote}`;
  let teamCode: string | undefined;
  let priceLakh = 0;

  if (auction.highestTeamCode) {
    const team = state.teams.find((item) => item.code === auction.highestTeamCode);
    if (!team || !Number.isSafeInteger(auction.currentBidLakh) || auction.currentBidLakh <= 0 || team.purseLakh < auction.currentBidLakh || team.squad.length >= team.maxSquadSize || (auction.player.isOverseas && team.squad.filter(p => p.isOverseas).length >= team.maxOverseasPlayers) || state.teams.some(t => t.squad.some(p => p.playerId === auction.player.id))) {
      throw new Error("Cannot settle lot: ownership, funds or squad constraints violated.");
    }
    const p = auction.player;
    priceLakh = auction.currentBidLakh;
    purchase = buildPurchaseRecord(p, team, priceLakh, auction.bidCount, resolveImage);
    team.purseLakh -= priceLakh;
    team.spentLakh += priceLakh;
    team.squad.push(purchase);
    soldPurchase = {
      teamCode: team.code,
      purseLakh: team.purseLakh,
      spentLakh: team.spentLakh,
      purchase: { ...purchase },
    };
    roomPurchases.push(purchase);
    auction.status = "sold";
    state.lastLot = {
      playerName: p.name,
      teamCode: team.code,
      priceLakh,
      status: "sold",
      loScore: p.lastLoScore,
    };
    eventType = "PLAYER_SOLD";
    teamCode = team.code;
    eventMessage = `${p.name} sold to ${team.code} for ₹${(priceLakh / 100).toFixed(2)} Cr.${nextNote}`;
    webhookData = {
      roomId: state.roomId,
      playerName: p.name,
      teamCode: team.code,
      ownerName: team.ownerName || null,
      priceCrore: priceLakh / 100,
    };
  } else {
    auction.status = "unsold";
    state.lastLot = {
      playerName: auction.player.name,
      teamCode: null,
      priceLakh: 0,
      status: "unsold",
      loScore: auction.player.lastLoScore,
    };
    roomUnsold.push(auction.player.auctionIndex);
  }

  state.status = "ready";
  const autoSec = state.settings.autoAdvanceSeconds || 0;
  state.readyAdvanceAt = scheduleAutoAdvance && autoSec > 0 ? Date.now() + autoSec * 1000 : null;
  return {
    soldPurchase,
    purchase,
    eventType,
    eventMessage,
    teamCode,
    playerId: auction.player.id,
    playerName: auction.player.name,
    priceLakh,
    webhookData,
  };
}

/** Builds the initial waiting RoomState for a newly created room. */
export function buildInitialRoomState(
  normalizedId: string,
  normalizedSettings: RoomSettings,
  queue: Player[],
  teams: Franchise[],
): RoomState {
  const now = Date.now();
  const isOpen = Boolean(normalizedSettings.isOpenMatchmaking);
  return {
    roomId: normalizedId,
    status: "waiting",
    version: 1,
    poolVersion: 1,
    evidenceVersion: getDefaultEvidenceProvider().sourceVersion,
    resultPolicy: "championship-v1",
    paused: false,
    pausedRemainingMs: null,
    pausedReason: null,
    readyAdvanceAt: null,
    waitingExpiresAt: isOpen ? now + 120 * 1000 : null,
    autoStartAt: null,
    ...(isOpen ? { lastMeaningfulActivityAt: now } : {}),
    inactivityWarningAt: null,
    inactivityPauseAt: null,
    allDisconnectedAt: null,
    disbandAt: null,
    settings: normalizedSettings,
    currentPlayerIndex: -1,
    currentAuction: null,
    lastLot: null,
    upcomingPlayers: queue.slice(0, 8),
    teams,
    participants: [],
    hostParticipantId: null,
    events: [],
    chat: [],
    transfers: [],
    swaps: [],
    auctionBidCounts: {},
    queueLength: queue.length,
  };
}

/** Marks a room complete, closes open trades, and computes final franchise rankings. */
export function completeAuctionState(state: RoomState, evidenceProvider?: PerformanceEvidenceProvider) {
  const existingLeaderboard = state.status === "complete" && Array.isArray(state.leaderboard) && state.leaderboard.length > 0
    ? state.leaderboard
    : null;
  const provider = existingLeaderboard ? undefined : evidenceProvider ?? resolveRoomEvidenceProvider(state.evidenceVersion);
  const championship = !existingLeaderboard && provider && state.resultPolicy === "championship-v1" ? calculateChampionship(state,provider) : null;
  state.status = "complete";
  state.paused = false;
  state.pausedRemainingMs = null;
  state.pausedReason = null;
  state.readyAdvanceAt = null;
  state.waitingExpiresAt = null;
  state.autoStartAt = null;
  state.inactivityWarningAt = null;
  state.inactivityPauseAt = null;
  state.allDisconnectedAt = null;
  state.disbandAt = null;
  state.currentAuction = null;
  cancelOpenTradesOnComplete(state);
  if (existingLeaderboard) return existingLeaderboard;
  const leaderboard = championship?.leaderboard ?? rankFranchises(state.teams, state.settings.startingPurseLakh, provider);
  if (championship) state.result = championship.result;
  state.leaderboard = leaderboard;
  return leaderboard;
}
