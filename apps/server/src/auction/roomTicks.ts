import type { RoomState } from "../types.js";
import { SYSTEM_ACTOR, type AuctionActor } from "./actor.js";
import { OPEN_ROOM_INACTIVITY_PAUSE_MS, OPEN_ROOM_INACTIVITY_WARN_MS } from "./engineTypes.js";

interface TickActions {
  disbandRoom(id:string,reason:string):unknown;
  start(id:string,actor:AuctionActor):unknown;
  addEvent(id:string,type:string,message:string):void;
  publishLotDelta(id:string):void;
  emitAudit(id:string,eventType:string,actorSeat:string|null,payload:Record<string,unknown>,includeSnapshot:boolean):void;
  finalizeCurrent(id:string):void;
  maybePlaceAiBid(state:RoomState,now:number):void;
  next(id:string,actor:AuctionActor):unknown;
}

/** A room needs a mutation only when a lifecycle deadline or AI action is due. */
export function needsRoomTick(s:RoomState|undefined,aiNextActionAt:ReadonlyMap<string,number>,now:number):boolean {
  if(!s) return false;
  if((s.status==="active"&&!s.paused&&s.currentAuction&&(now>=s.currentAuction.deadlineAt||(s.settings.aiBotsEnabled&&now>=(aiNextActionAt.get(s.roomId)??0))))||(s.status==="ready"&&!s.paused&&s.readyAdvanceAt&&now>=s.readyAdvanceAt)) return true;
  if(s.settings.isOpenMatchmaking && s.status!=="complete"){
    if(s.disbandAt!=null && now>=s.disbandAt) return true;
    if(s.status==="waiting"){
      if((s.participants?.filter(p => p.connected).length||0)>=2 && s.autoStartAt!=null && now>=s.autoStartAt) return true;
      if((s.participants?.filter(p => p.connected).length||0)<2 && s.waitingExpiresAt!=null && now>=s.waitingExpiresAt) return true;
    }
    if((s.status==="active"||s.status==="ready") && !s.paused && s.lastMeaningfulActivityAt!=null){
      const elapsed=now-s.lastMeaningfulActivityAt;
      if(elapsed>=OPEN_ROOM_INACTIVITY_PAUSE_MS) return true;
      if(s.inactivityWarningAt==null && elapsed>=OPEN_ROOM_INACTIVITY_WARN_MS) return true;
    }
  }
  return false;
}

/** Lifecycle scheduling; authoritative state mutation and publication remain with the engine. */
export function tickRoomState(state:RoomState|undefined,now:number,actions:TickActions):void {
  if (!state) return;
  if (state.settings.isOpenMatchmaking && state.status !== "complete") {
    if (state.disbandAt != null && now >= state.disbandAt) {
      const anyConnected = (state.participants || []).some((p) => p.connected);
      if (!anyConnected) {
        actions.disbandRoom(state.roomId, "All managers disconnected after grace period.");
        return;
      }
      state.disbandAt = null;
      state.allDisconnectedAt = null;
    }
    if (state.status === "waiting") {
      const humanCount = state.participants?.filter(p => p.connected).length || 0;
      if (humanCount >= 2 && state.autoStartAt != null && now >= state.autoStartAt) {
        actions.start(state.roomId, SYSTEM_ACTOR);
        return;
      }
      if (humanCount < 2 && state.waitingExpiresAt != null && now >= state.waitingExpiresAt) {
        actions.disbandRoom(state.roomId, "Not enough human managers connected within 120 seconds.");
        return;
      }
    }
    if ((state.status === "active" || state.status === "ready") && !state.paused && state.lastMeaningfulActivityAt != null) {
      const elapsed = now - state.lastMeaningfulActivityAt;
      if (elapsed >= OPEN_ROOM_INACTIVITY_PAUSE_MS) {
        state.paused = true;
        state.pausedReason = "inactivity";
        state.pausedRemainingMs = state.status === "ready" ? (state.readyAdvanceAt == null ? null : Math.max(0, state.readyAdvanceAt - now)) : state.currentAuction ? Math.max(2000, state.currentAuction.deadlineAt - now) : null;
        state.inactivityPauseAt = null;
        actions.addEvent(state.roomId, "AUCTION_PAUSED", "Auction paused after 3 minutes of inactivity.");
        actions.publishLotDelta(state.roomId);
        actions.emitAudit(state.roomId, "AUCTION_PAUSED", "system", { reason: "inactivity" }, true);
        return;
      }
      if (state.inactivityWarningAt == null && elapsed >= OPEN_ROOM_INACTIVITY_WARN_MS) {
        state.inactivityWarningAt = now;
        state.inactivityPauseAt = state.lastMeaningfulActivityAt + OPEN_ROOM_INACTIVITY_PAUSE_MS;
        actions.addEvent(
          state.roomId,
          "INACTIVITY_WARNING",
          "Room inactive for 2 minutes. Auction will pause in 1 minute unless a bid or host action occurs.",
        );
        actions.publishLotDelta(state.roomId);
      }
    }
  }
  if (state.status === "active" && !state.paused && state.currentAuction) {
    if (now >= state.currentAuction.deadlineAt) {
      actions.finalizeCurrent(state.roomId);
      return;
    }
    if (state.settings.aiBotsEnabled) {
      actions.maybePlaceAiBid(state, now);
    }
  } else if (state.status === "ready" && !state.paused && state.readyAdvanceAt && now >= state.readyAdvanceAt) {
    try { actions.next(state.roomId, SYSTEM_ACTOR); }
    catch { /* Ignore if already transitioned */ }
  }
}
