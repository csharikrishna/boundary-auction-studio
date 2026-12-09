import { type AuctionActor } from "../actor.js";
import { randomUUID } from "node:crypto";
import type { Purchase, RoomState, SwapProposal } from "../../types.js";
import {MIN_TRADE_LAKH,MAX_TRADE_LAKH,formatCrore,assertTradeWindowOpen,assertTeamActor,seatFingerprint,assertLedger,wasTraded,invalidateConflicts,assertSwapFeasible,type TradeEventSpec} from "./policy.js";
import {planCashMovement,applyCashMovement} from "./money.js";
export function proposePlayerSwap(
  state: RoomState,
  payload: {
    fromTeamCode: string;
    fromPlayerId: string;
    toTeamCode: string;
    toPlayerId: string;
    cashDeltaLakh?: number;
      reviewedTerms?:boolean;
    note?: string;
    participantId?: AuctionActor;
  },
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const fromTeam = assertTeamActor(state, payload.fromTeamCode, payload.participantId ?? "");
  const toCode = payload.toTeamCode.trim().toUpperCase();
  if (toCode === fromTeam.code) throw new Error("Cannot swap with your own franchise.");
  const toTeam = state.teams.find((t) => t.code === toCode);
  if (!toTeam || !toTeam.ownerParticipantId) {
    throw new Error("Target franchise must have an active human manager to propose a swap.");
  }

  const fromPlayer = fromTeam.squad.find((p) => p.playerId === payload.fromPlayerId);
  if (!fromPlayer) throw new Error("You can only offer a player currently in your squad.");
  const toPlayer = toTeam.squad.find((p) => p.playerId === payload.toPlayerId);
  if (!toPlayer) throw new Error(`${toTeam.code} does not own the requested player.`);
  if (fromPlayer.playerId === toPlayer.playerId) throw new Error("Select two distinct players.");

  const locked = (state.transfers || []).some(
    (l) => l.status === "open" && l.agreement && (l.playerId === fromPlayer.playerId || l.playerId === toPlayer.playerId),
  );
  if (locked) throw new Error("One of these players already has a locked cash trade agreement.");

  const cashDeltaLakh = payload.cashDeltaLakh ?? 0;
  if (!Number.isSafeInteger(cashDeltaLakh) || Math.abs(cashDeltaLakh) > MAX_TRADE_LAKH || (cashDeltaLakh!==0&&Math.abs(cashDeltaLakh)<MIN_TRADE_LAKH)) {
    throw new Error("Cash add-on is out of bounds.");
  }

  const swaps = state.swaps || (state.swaps = []);
  if(swaps.length>=2000)throw new Error("Room swap history capacity reached.");
  const dup = swaps.some(
    (s) =>
      s.status === "pending" &&
      ((s.fromPlayerId === fromPlayer.playerId && s.toPlayerId === toPlayer.playerId) ||
        (s.fromPlayerId === toPlayer.playerId && s.toPlayerId === fromPlayer.playerId)),
  );
  if (dup) throw new Error("A pending swap proposal already exists for these two players.");

  assertSwapFeasible(state, fromTeam, toTeam, fromPlayer, toPlayer, cashDeltaLakh);

  const nowIso = new Date().toISOString();
  const swap: SwapProposal = {
    proposerConfirmed:payload.reviewedTerms===true,
    proposerConfirmedAt:payload.reviewedTerms===true?nowIso:undefined,
    id: randomUUID(),
    revision: randomUUID(),
    fromTeamCode: fromTeam.code,
    fromTeamName: fromTeam.name,
    fromManagerName: fromTeam.ownerName || fromTeam.code,
    fromSeat: seatFingerprint(fromTeam),
    fromPlayerId: fromPlayer.playerId,
    fromPlayerName: fromPlayer.playerName,
    fromPlayerRole: fromPlayer.role,
    fromPlayerNationality: fromPlayer.country,
    fromPlayerIsOverseas: fromPlayer.isOverseas,
    fromPlayerImage: fromPlayer.primaryImage ?? undefined,
    fromPlayerPriceLakh: fromPlayer.priceLakh,
    toTeamCode: toTeam.code,
    toTeamName: toTeam.name,
    toManagerName: toTeam.ownerName || toTeam.code,
    toSeat: seatFingerprint(toTeam),
    toPlayerId: toPlayer.playerId,
    toPlayerName: toPlayer.playerName,
    toPlayerRole: toPlayer.role,
    toPlayerNationality: toPlayer.country,
    toPlayerIsOverseas: toPlayer.isOverseas,
    toPlayerImage: toPlayer.primaryImage ?? undefined,
    toPlayerPriceLakh: toPlayer.priceLakh,
    cashDeltaLakh,
    note: payload.note?.trim().slice(0, 100) || undefined,
    status: "pending",
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  swaps.unshift(swap);
  // Preserve all pending and completed transactions; room retention owns their lifetime.

  const cashText =
    cashDeltaLakh > 0
      ? ` + ${formatCrore(cashDeltaLakh)} cash`
      : cashDeltaLakh < 0
        ? ` (requesting +${formatCrore(Math.abs(cashDeltaLakh))} cash)`
        : "";
  return {
    type: "SWAP_PROPOSED",
    message: `🔄 ${fromTeam.code} proposed a swap with ${toTeam.code}: ${fromPlayer.playerName} ↔ ${toPlayer.playerName}${cashText}.`,
    teamCode: fromTeam.code,
    playerName: `${fromPlayer.playerName} ↔ ${toPlayer.playerName}`,
    priceLakh: Math.abs(cashDeltaLakh) || undefined,
  };
}

export function respondToPlayerSwap(
  state: RoomState,
  purchases: Purchase[],
  payload: {
    swapId: string;
    actorTeamCode: string;
    action: "accept" | "reject" | "cancel";
    expectedRevision?: string;
    participantId?: AuctionActor;
  },
): TradeEventSpec {
  assertTradeWindowOpen(state);
  const swap = (state.swaps || []).find((s) => s.id === payload.swapId);
  if(swap?.status==="accepted"&&payload.action==="accept"&&swap.acceptedRevision===payload.expectedRevision){
    const actor=assertTeamActor(state,payload.actorTeamCode,payload.participantId??"");
    if(actor.code===swap.toTeamCode&&seatFingerprint(actor)===swap.toSeat)return {type:"SWAP_ACCEPTED",message:"Swap already completed.",noop:true};
  }
  if (!swap) {
    throw new Error("Swap proposal not found.");
  }
  if (swap.status === "accepted") {
    throw new Error("This swap proposal has already been settled.");
  }
  if (swap.status !== "pending") {
    throw new Error("This swap proposal is no longer pending.");
  }
  if (!["accept","reject","cancel"].includes(payload.action))throw new Error("Invalid swap action.");
  if (payload.expectedRevision !== swap.revision) {
    throw new Error("Swap proposal changed; refresh and retry.");
  }
  const actor = assertTeamActor(state, payload.actorTeamCode, payload.participantId ?? "");
  const nowIso = new Date().toISOString();

  if (payload.action === "cancel") {
    if (actor.code !== swap.fromTeamCode) throw new Error("Only the proposing franchise can cancel this swap.");
    swap.status = "cancelled";
    swap.revision = randomUUID();
    swap.updatedAt = nowIso;
    return {
      type: "SWAP_CANCELLED",
      message: `${actor.code} cancelled their swap proposal (${swap.fromPlayerName} ↔ ${swap.toPlayerName}).`,
      teamCode: actor.code,
      playerName: `${swap.fromPlayerName} ↔ ${swap.toPlayerName}`,
    };
  }

  if (actor.code !== swap.toTeamCode) {
    throw new Error("Only the receiving franchise can accept or decline this swap.");
  }

  if (payload.action === "reject") {
    swap.status = "rejected";
    swap.revision = randomUUID();
    swap.updatedAt = nowIso;
    return {
      type: "SWAP_REJECTED",
      message: `${actor.code} declined ${swap.fromTeamCode}'s swap (${swap.fromPlayerName} ↔ ${swap.toPlayerName}).`,
      teamCode: actor.code,
      playerName: `${swap.fromPlayerName} ↔ ${swap.toPlayerName}`,
    };
  }

  if(payload.action!=="accept")throw new Error("Invalid swap action.");
  if(!swap.proposerConfirmed)throw new Error("Legacy proposal has no verified proposer consent. Cancel and submit reviewed terms again.");
  if(!Number.isSafeInteger(swap.cashDeltaLakh)||Math.abs(swap.cashDeltaLakh)>MAX_TRADE_LAKH||(swap.cashDeltaLakh!==0&&Math.abs(swap.cashDeltaLakh)<MIN_TRADE_LAKH))throw new Error("Invalid legacy cash compensation; cancel and propose again.");
  // Accept & settle swap atomically
  const fromTeam = state.teams.find((t) => t.code === swap.fromTeamCode);
  const toTeam = state.teams.find((t) => t.code === swap.toTeamCode);
  if (!fromTeam || !toTeam) throw new Error("Franchise not found.");
  if (!fromTeam.ownerParticipantId || seatFingerprint(fromTeam) !== swap.fromSeat) {
    throw new Error("Proposing franchise seat changed; swap cancelled.");
  }
  if (!toTeam.ownerParticipantId || seatFingerprint(toTeam) !== swap.toSeat) {
    throw new Error("Receiving franchise seat changed; swap cancelled.");
  }

  const fromIdx = fromTeam.squad.findIndex((p) => p.playerId === swap.fromPlayerId);
  const toIdx = toTeam.squad.findIndex((p) => p.playerId === swap.toPlayerId);
  if (fromIdx === -1 || toIdx === -1) {
    throw new Error("One of the players is no longer in the expected squad.");
  }

  const locked = (state.transfers || []).some(
    (l) => l.status === "open" && l.agreement && (l.playerId === swap.fromPlayerId || l.playerId === swap.toPlayerId),
  );
  if (locked) throw new Error("One of these players has an active locked cash trade agreement.");

  const fromPlayer = fromTeam.squad[fromIdx];
  const toPlayer = toTeam.squad[toIdx];
  assertSwapFeasible(state, fromTeam, toTeam, fromPlayer, toPlayer, swap.cashDeltaLakh);

  const fromLedger=assertLedger(purchases,fromPlayer,fromTeam),toLedger=assertLedger(purchases,toPlayer,toTeam);
  const payer=swap.cashDeltaLakh>=0?fromTeam:toTeam,recipient=swap.cashDeltaLakh>=0?toTeam:fromTeam;
  const cashPlan=planCashMovement(payer,recipient,Math.abs(swap.cashDeltaLakh));
  fromTeam.squad.splice(fromIdx, 1);
  toTeam.squad.splice(toIdx, 1);
  if (fromTeam.playingXI) fromTeam.playingXI = fromTeam.playingXI.filter((id) => id !== fromPlayer.playerId);
  if (toTeam.playingXI) toTeam.playingXI = toTeam.playingXI.filter((id) => id !== toPlayer.playerId);

  const settledFromPlayer: Purchase = {
    ...fromPlayer,
    teamCode: toTeam.code,
    teamName: toTeam.name,
    managerLabel: toTeam.ownerName || toTeam.code,
    auctionPriceLakh: fromPlayer.auctionPriceLakh ?? (wasTraded(state,fromPlayer.playerId)?undefined:fromPlayer.priceLakh),
    auctionTeamCode: fromPlayer.auctionTeamCode ?? (wasTraded(state,fromPlayer.playerId)?undefined:fromTeam.code),
  };
  const settledToPlayer: Purchase = {
    ...toPlayer,
    teamCode: fromTeam.code,
    teamName: fromTeam.name,
    managerLabel: fromTeam.ownerName || fromTeam.code,
    auctionPriceLakh: toPlayer.auctionPriceLakh ?? (wasTraded(state,toPlayer.playerId)?undefined:toPlayer.priceLakh),
    auctionTeamCode: toPlayer.auctionTeamCode ?? (wasTraded(state,toPlayer.playerId)?undefined:toTeam.code),
  };

  fromTeam.squad.push(settledToPlayer);
  toTeam.squad.push(settledFromPlayer);

  if(swap.cashDeltaLakh!==0)applyCashMovement(payer,recipient,cashPlan);
  purchases[fromLedger]=settledFromPlayer;
  purchases[toLedger]=settledToPlayer;
  invalidateConflicts(state,new Set([fromPlayer.playerId,toPlayer.playerId]),nowIso,swap.id);

  swap.status = "accepted";
  swap.acceptedRevision=swap.revision;
  swap.recipientConfirmedAt=nowIso;
  swap.revision = randomUUID();
  swap.updatedAt = nowIso;

  const cashText =
    swap.cashDeltaLakh > 0
      ? ` + ${formatCrore(swap.cashDeltaLakh)} (${fromTeam.code} → ${toTeam.code})`
      : swap.cashDeltaLakh < 0
        ? ` + ${formatCrore(Math.abs(swap.cashDeltaLakh))} (${toTeam.code} → ${fromTeam.code})`
        : "";
  return {
    type: "SWAP_ACCEPTED",
    message: `🤝 SWAP DONE! ${fromTeam.code} (${fromPlayer.playerName}) ↔ ${toTeam.code} (${toPlayer.playerName})${cashText}.`,
    teamCode: toTeam.code,
    playerName: `${fromPlayer.playerName} ↔ ${toPlayer.playerName}`,
    priceLakh: Math.abs(swap.cashDeltaLakh) || undefined,
  };
}
