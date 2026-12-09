import type { Player, Purchase, RoomState } from "../../types.js";
import { SYSTEM_ACTOR, type AuctionActor } from "../actor.js";
import { decideIpl } from "./ipl-adapter.js";

interface SchedulerContext {
  aiStepStartedAt: Map<string,number>;
  aiNextActionAt: Map<string,number>;
  queues: Map<string,Player[]>;
  purchases: Map<string,Purchase[]>;
  aiStrategySeeds: Map<string,number>;
  bidRealtime(roomId:string,teamCode:string,actor:AuctionActor,expected:{playerId:string;amountLakh:number}):void;
}

/** AI due times and action execution, using engine-owned maps and authoritative bids. */
export class AiScheduler {
  constructor(private readonly ctx:SchedulerContext) {}
  reschedule(state: RoomState, delayMs = 250, resetStepStart = false): void {
    if (!state.settings.aiBotsEnabled) return;
    const now = Date.now();
    if (state.status === "active" && !state.paused && state.currentAuction && state.currentAuction.status === "active") {
      if (resetStepStart) this.ctx.aiStepStartedAt.set(state.roomId, state.currentAuction.deadlineAt - state.settings.bidTimerSeconds * 1000);
      this.ctx.aiNextActionAt.set(state.roomId, Math.min(state.currentAuction.deadlineAt, now + delayMs));
    } else {
      this.ctx.aiNextActionAt.delete(state.roomId);
      if (resetStepStart) this.ctx.aiStepStartedAt.delete(state.roomId);
    }
  }

  placeBid(state: RoomState, now: number): void {
    const auction = state.currentAuction;
    if (!auction || auction.status !== "active") return;
    if (now >= auction.deadlineAt - 30) return;
    const due = this.ctx.aiNextActionAt.get(state.roomId) || 0;
    if (now < due) return;

    const decision = decideIpl(state, this.ctx.queues.get(state.roomId) || [], this.ctx.purchases.get(state.roomId) || [], this.ctx.aiStrategySeeds.get(state.roomId) ?? 0, now, {
      stepStartedAt: this.ctx.aiStepStartedAt.get(state.roomId),
    });
    if (decision.kind !== "bid") {
      this.ctx.aiNextActionAt.set(state.roomId, decision.kind === "wait" ? decision.at : auction.deadlineAt);
      return;
    }
    // The system actor still goes through the same authoritative validation.
    const team = state.teams.find(t => t.code === decision.bidder);
    if (!team?.isAiControlled || team.ownerParticipantId) return;
    try { this.ctx.bidRealtime(state.roomId, team.code, SYSTEM_ACTOR, { playerId: auction.player.id, amountLakh: decision.amount }); }
    catch { this.ctx.aiNextActionAt.set(state.roomId, Math.min(auction.deadlineAt, now + 1000)); }
  }
}
