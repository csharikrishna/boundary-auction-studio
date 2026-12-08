import type { RoomState } from "../types.js";
import { SYSTEM_ACTOR, type AuctionActor } from "./actor.js";
import { computeNextBidLakh } from "./rules.js";

/** Validates and applies a live bid increment onto RoomState. */
export function applyBidToState(
  state: RoomState,
  teamCode: string,
  participantId: AuctionActor,
  expected?: { playerId: string; amountLakh: number },
  onExpired?: () => void,
): { teamCode: string; playerId: string; playerName: string; priceLakh: number; nextBidLakh: number; bidCount: number; deadlineAt: number } {
  const auction = state.currentAuction;
  if (state.status !== "active" || !auction || auction.status !== "active") {
    throw new Error("There is no active player to bid on.");
  }
  if (state.paused) throw new Error("The auction is currently paused by the host.");
  if (Date.now() >= auction.deadlineAt) {
    onExpired?.();
    throw new Error("The bidding timer has expired.");
  }

  const team = state.teams.find((item) => item.code === teamCode);
  if (!team) throw new Error("Select a valid franchise.");
  if (participantId !== SYSTEM_ACTOR) {
    const pid = typeof participantId === "string" ? participantId.trim() : "";
    if (team.ownerParticipantId) {
      if (!pid || team.ownerParticipantId !== pid) {
        throw new Error(`Only ${team.name} (${team.code}) manager can bid for ${team.code}.`);
      }
    } else {
      throw new Error(`Claim ${team.code} before placing bids on its behalf.`);
    }
  }
  if (auction.highestTeamCode === team.code) throw new Error(`${team.code} already holds the highest bid.`);
  if (team.squad.length >= team.maxSquadSize) throw new Error(`${team.name} has filled its squad slots.`);
  const overseasCount = team.squad.filter((item) => item.isOverseas).length;
  if (auction.player.isOverseas && overseasCount >= team.maxOverseasPlayers) {
    throw new Error(`${team.name} has reached its overseas-player limit.`);
  }

  const nextBid = computeNextBidLakh(auction, state.settings);
  if (expected && (expected.playerId !== auction.player.id || expected.amountLakh !== nextBid)) {
    throw new Error("The lot or bid price changed. Review the current bid before retrying.");
  }
  if (team.purseLakh < nextBid) throw new Error(`${team.name} does not have enough purse for this bid.`);

  auction.currentBidLakh = nextBid;
  auction.highestTeamCode = team.code;
  auction.bidCount += 1;
  if (state.auctionBidCounts) state.auctionBidCounts[team.code] = (state.auctionBidCounts[team.code] || 0) + 1;
  auction.nextBidLakh = computeNextBidLakh(auction, state.settings);
  auction.deadlineAt = Date.now() + state.settings.bidTimerSeconds * 1000;

  return {
    teamCode: team.code,
    playerId: auction.player.id,
    playerName: auction.player.name,
    priceLakh: nextBid,
    nextBidLakh: auction.nextBidLakh,
    bidCount: auction.bidCount,
    deadlineAt: auction.deadlineAt,
  };
}

/** Validates and updates the live bid timer duration on RoomState. */
export function applyTimerSettingsUpdate(state: RoomState, bidTimerSeconds: number): number {
  if (state.status === "complete") {
    throw new Error("Cannot edit timer after the auction has finished.");
  }
  const nextSec = Math.round(Number(bidTimerSeconds));
  if (!Number.isFinite(nextSec) || nextSec < 5 || nextSec > 60) {
    throw new Error("Bid timer must be between 5 and 60 seconds.");
  }
  const prevSec = state.settings.bidTimerSeconds;
  state.settings.bidTimerSeconds = nextSec;
  if (state.status === "active" && state.currentAuction && state.currentAuction.status === "active") {
    if (state.paused && state.pausedRemainingMs) {
      state.pausedRemainingMs = Math.min(state.pausedRemainingMs, nextSec * 1000);
    } else if (!state.paused) {
      const now = Date.now();
      if (nextSec < prevSec) {
        state.currentAuction.deadlineAt = Math.min(state.currentAuction.deadlineAt, now + nextSec * 1000);
      } else if (nextSec > prevSec) {
        state.currentAuction.deadlineAt = Math.min(
          now + nextSec * 1000,
          state.currentAuction.deadlineAt + (nextSec - prevSec) * 1000,
        );
      }
    }
  }
  return nextSec;
}

/** Validates and saves a franchise's Playing XI lineup. */
export function applyPlayingXIUpdate(state: RoomState, teamCode: string, playerIds: string[], actor: string): string {
  if (state.status === "complete") throw new Error("Completed auction is read-only.");
  const team = state.teams.find((t) => t.code === teamCode.toUpperCase());
  if (!actor || !team || team.ownerParticipantId !== actor) {
    throw new Error("Only the franchise manager can save its lineup.");
  }
  if (playerIds.length > 11 || new Set(playerIds).size !== playerIds.length) {
    throw new Error("Invalid lineup size or duplicate player.");
  }
  const selected = playerIds.map((id) => team.squad.find((p) => p.playerId === id));
  if (selected.some((p) => !p) || selected.filter((p) => p?.isOverseas).length > Math.min(4, team.maxOverseasPlayers)) {
    throw new Error("Invalid squad membership or overseas limit.");
  }
  team.playingXI = [...playerIds];
  return team.code;
}
