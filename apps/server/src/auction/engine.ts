import { needsRoomTick, tickRoomState } from "./roomTicks.js";
import { EnginePublication } from "./enginePublication.js";
import { MutationSession } from "./mutationSession.js";
import { RoomMutationStore } from "./roomMutationStore.js";
import { RoomSnapshots, type RecoveryEvent } from "./roomSnapshots.js";
import { deliverWebhook } from "../infra/webhookDelivery.js";
import { SYSTEM_ACTOR, type AuctionActor } from "./actor.js";
import { EventEmitter } from "node:events";
import type {
  AuctionSnapshot,
  Player,
  PlayerPrimaryImage,
  Purchase,
  RoomPoolResponse,
  RoomSettings,
  RoomState,
} from "../types.js";
import { applyBidToState, applyPlayingXIUpdate, applyTimerSettingsUpdate } from "./auctionActions.js";
import {
  EMPTY_AI_PAUSE_MS,
  IDLE_ROOM_TTL_MS,
  MAX_ACTIVE_ROOMS,
  OPEN_ROOM_DISCONNECT_GRACE_MS,
  OPEN_ROOM_INACTIVITY_PAUSE_MS,
  type EngineAuditEvent,
  type PersistedRoomSnapshot,
  type PreparedBid,
  type PreparedGeneral,
  type PreparedTrade,
} from "./engineTypes.js";
import {
  appendUserChatMessage,
  emitLotFinalizeBroadcasts,
  executeRoomTradeCommand,
} from "./engineBroadcasts.js";
import { championshipAnnouncement } from "./resultPolicy.js";
import {
  buildInitialRoomState,
  buildInitialTeams,
  completeAuctionState,
  normalizeRoomSettings,
  openLotIntoState,
  resolveCurrentLot,
} from "./lotLifecycle.js";
import {
  deleteRoomFromMaps,
  storeNewRoomInMaps,
  type RoomMapSet,
} from "./roomStoreBags.js";
import { applyParticipantConnectionState, castVoteKick, joinRoomParticipant, revokeRoomParticipant, reconcileOpenLobby, rotateRoomParticipant } from "./participantLifecycle.js";
import {
  emitCommittedBidOutputs,
  emitCommittedGeneralOutputs,
  runPreparedBidMutation,
  runPreparedGeneralMutation,
  runPreparedTradeMutation,
} from "./stagedMutations.js";
import { computeRoomStats, type PoolQueryOptions } from "./poolQuery.js";
import { addExpansionFranchise, applyIdleSweep, queryCachedRoomPool, refreshRoomsPlayerImages, syncRoomsPlayerUpsert } from "./roomMaintenance.js";
import { AiScheduler } from "./ai/scheduler.js";
import { buildQueue } from "./rules.js";
import { computeSeatId, sanitizePublicRoomState } from "./stateProjection.js";
import {
  buyTransferListingDirect,
  cancelTransferListing,
  createTransferListing,
  proposePlayerSwap,
  respondToPlayerSwap,
  respondToTransferOffer,
  submitTransferOffer,
  updateTransferListingPrice,
} from "./transfers.js";

export {
  EMPTY_AI_PAUSE_MS,
  IDLE_ROOM_TTL_MS,
  MAX_ACTIVE_ROOMS,
  type EngineAuditEvent,
  type PersistedRoomSnapshot,
} from "./engineTypes.js";

export class AuctionEngine extends EventEmitter {
  private rooms = new Map<string, RoomState>();
  private queues = new Map<string, Player[]>();
  private purchases = new Map<string, Purchase[]>();
  private unsold = new Map<string, number[]>();
  private totalBidsByRoom = new Map<string, number>();
  private aiStrategySeeds = new Map<string, number>();
  private aiNextActionAt = new Map<string, number>();
  private aiStepStartedAt = new Map<string, number>();
  private readonly mutation = new MutationSession();
  private poolResponseCache = new Map<string, { version: number; data: RoomPoolResponse }>();
  private lastPoolDigest = new Map<string, string>();
  private lastActivityAt = new Map<string, number>();
  private lastDisconnectAt = new Map<string, number>();
  private roomCreatedAt = new Map<string, number>();
  private lastSweepAt = 0;
  private roomPasscodes = new Map<string, string>();
  private readonly snapshots = new RoomSnapshots({
    maps: () => this.roomMaps, defaultPlayers: () => this.snapshot.players,
    enrichPlayer: player => this.enrichPlayer(player),
    invalidatePoolCache: id => this.invalidatePoolCache(id), touchRoom: id => this.touchRoom(id),
  });

  private readonly aiScheduler = new AiScheduler({
    aiStepStartedAt: this.aiStepStartedAt, aiNextActionAt: this.aiNextActionAt,
    queues: this.queues, purchases: this.purchases, aiStrategySeeds: this.aiStrategySeeds,
    bidRealtime: (...args) => this.bidRealtime(...args),
  });
  private readonly publication = this.createPublication();
  private createPublication(): EnginePublication {
    return new EnginePublication({
      findRoom: id => this.rooms.get(id.toUpperCase()),
      requireRoom: id => this.requireRoom(id),
      hasRoom: id => this.rooms.has(id),
      exportRoomSnapshot: (id, opts) => this.exportRoomSnapshot(id, opts),
      getState: id => this.getState(id),
      getSeatId: raw => this.getSeatId(raw),
      buildRoomStats: state => this.buildRoomStats(state),
      advanceRevision: (state, force) => this.advanceRoomRevision(state, force),
      totalBids: id => this.totalBidsByRoom.get(id) || 0,
      touchRoom: id => this.touchRoom(id),
      emit: (event, ...args) => this.emit(event, ...args),
      deliverWebhook,
      mutation: this.mutation,
    });
  }

  private advanceRoomRevision(state: RoomState, forcePoolBump = false): void {
    this.touchRoom(state.roomId);
    state.version = (state.version || 0) + 1;
    const digest = `${this.purchases.get(state.roomId)?.length || 0}:${this.unsold.get(state.roomId)?.length || 0}:${state.currentPlayerIndex}:${state.currentAuction?.status || ""}:${state.status}`;
    if (forcePoolBump || this.lastPoolDigest.get(state.roomId) !== digest) {
      this.lastPoolDigest.set(state.roomId, digest);
      state.poolVersion = (state.poolVersion || 1) + 1;
      this.invalidatePoolCache(state.roomId);
    }
  }

  private get roomMaps(): RoomMapSet {
    return {
      rooms: this.rooms,
      queues: this.queues,
      purchases: this.purchases,
      unsold: this.unsold,
      totalBidsByRoom: this.totalBidsByRoom,
      aiStrategySeeds: this.aiStrategySeeds,
      aiNextActionAt: this.aiNextActionAt,
      aiStepStartedAt: this.aiStepStartedAt,
      lastActivityAt: this.lastActivityAt,
      lastDisconnectAt: this.lastDisconnectAt,
      roomCreatedAt: this.roomCreatedAt,
      roomPasscodes: this.roomPasscodes,
      lastPoolDigest: this.lastPoolDigest,
    };
  }

  private readonly mutationStore = new RoomMutationStore(this.roomMaps);

  constructor(
    private readonly snapshot: AuctionSnapshot,
    private readonly resolveImage?: (playerId: string, playerName?: string) => PlayerPrimaryImage | null,
    private readonly seatSalt: string = process.env.PARTICIPANT_SESSION_SECRET || process.env.IMPORT_ADMIN_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "boundary-seat-v1",
  ) {
    super();
    this.createRoom("STARTER", {
      bidTimerSeconds: 10,
      startingPurseLakh: 12000,
      bidIncrementLakh: 20,
      maxSquadSize: 25,
      maxOverseasPlayers: 8,
      auctionMode: "mega",
      bidIncrementMode: "ipl",
      autoAdvanceSeconds: 3,
      aiBotsEnabled: false,
    });
  }

  createRoom(roomId: string, settings: RoomSettings, opts?: { passcodeHash?: string }): RoomState {
    this.mutation.assertCommand(roomId, "general");
    const normalizedId = roomId.trim().toUpperCase();
    if (!/^[A-Z0-9-]{4,16}$/.test(normalizedId)) throw new Error("Room ID must be 4–16 letters, numbers or hyphens.");
    if (this.rooms.has(normalizedId)) throw new Error("That room ID is already in use.");
    // Capacity pressure must not invoke an uncoordinated sweep: the coordinator
    // owns idle eviction and checks pending durable writes before reclaiming rooms.
    if (this.rooms.size >= MAX_ACTIVE_ROOMS) {
      throw new Error("Server room capacity reached. Please try again shortly.");
    }

    const normalizedSettings = normalizeRoomSettings(normalizedId, settings);
    const queue = buildQueue(this.snapshot.players, normalizedSettings.auctionMode).map((player) => this.enrichPlayer(player));
    const teams = buildInitialTeams(normalizedSettings, settings.extraTeams);
    const state = buildInitialRoomState(normalizedId, normalizedSettings, queue, teams);
    storeNewRoomInMaps(this.roomMaps, normalizedId, state, queue, opts?.passcodeHash);
    this.publication.addEvent(normalizedId, "ROOM_CREATED", `Room ${normalizedId} is ready for franchises.`);
    const initialSnap = this.exportRoomSnapshot(normalizedId, { omitDefaultQueue: true });
    if (this.mutation.general?.roomId === normalizedId) {
      this.mutation.general.createdPersist = initialSnap;
    } else {
      this.emit("persist", normalizedId, initialSnap);
    }
    this.publication.emitAudit(normalizedId, "ROOM_CREATED", null, { isPrivate: Boolean(normalizedSettings.isPrivate), auctionMode: normalizedSettings.auctionMode }, true);
    this.touchRoom(normalizedId);
    return this.getState(normalizedId);
  }

  listRoomIds(): string[] {
    return [...this.rooms.keys()];
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  getPoolVersion(roomId: string): number { return this.requireRoom(roomId).poolVersion || 1; }

  getRoomVersion(roomId: string): number {
    return this.rooms.get(roomId.trim().toUpperCase())?.version || 0;
  }

  isPrivateRoom(roomId: string): boolean {
    return Boolean(this.rooms.get(roomId.trim().toUpperCase())?.settings.isPrivate);
  }

  getRoomPasscodeHash(roomId: string): string | undefined {
    return this.roomPasscodes.get(roomId.trim().toUpperCase());
  }

  private touchRoom(roomId: string, now = Date.now()): void {
    this.lastActivityAt.set(roomId.toUpperCase(), now);
  }

  private recordMeaningfulActivity(state: RoomState, now = Date.now()): void {
    if (!state.settings.isOpenMatchmaking) return;
    state.lastMeaningfulActivityAt = now;
    state.inactivityWarningAt = null;
    state.inactivityPauseAt =
      (state.status === "active" || state.status === "ready") && !state.paused
        ? now + OPEN_ROOM_INACTIVITY_PAUSE_MS
        : null;
  }

  disbandRoom(roomId: string, reason = "Open room disbanded."): boolean {
    this.mutation.assertCommand(roomId, "general");
    const id = roomId.trim().toUpperCase();
    const state = this.rooms.get(id);
    if (!state || id === "STARTER") return false;
    state.version = (state.version || 0) + 1;
    if (this.mutation.general?.roomId === id) {
      this.mutation.general.disbandReason = reason;
      return true;
    }
    this.emit("disbanded", id, { roomId: id, reason, at: Date.now() });
    return this.evictRoom(id);
  }

  evictRoom(roomId: string): boolean {
    this.mutation.assertIdle();
    const id = roomId.trim().toUpperCase();
    if (id === "STARTER" || !this.rooms.has(id)) return false;
    deleteRoomFromMaps(this.roomMaps, id);
    this.publication.forgetRoom(id);
    this.snapshots.forgetRoom(id);
    this.invalidatePoolCache(id);
    this.emit("evict", id);
    return true;
  }

  /**
   * Auto-pauses active AI rooms with zero connected humans and evicts rooms
   * that have had zero connected users and zero activity for 10+ minutes.
   */
  sweepIdleRooms(
    now = Date.now(),
    opts?: { idleTtlMs?: number; aiPauseMs?: number; testTtlMs?: number; canEvict?: (roomId: string) => boolean; deferAutoPause?: boolean; autoPauseIds?: string[] },
  ): string[] {
    this.mutation.assertIdle();
    return applyIdleSweep(
      this.rooms,
      this.lastActivityAt,
      this.lastDisconnectAt,
      this.roomCreatedAt,
      now,
      {
        idleTtlMs: opts?.idleTtlMs ?? IDLE_ROOM_TTL_MS,
        aiPauseMs: opts?.aiPauseMs ?? EMPTY_AI_PAUSE_MS,
        testTtlMs: opts?.testTtlMs ?? 60 * 60 * 1000,
        canEvict: opts?.canEvict,
        deferAutoPause: opts?.deferAutoPause,
        autoPauseIds: opts?.autoPauseIds,
      },
      (roomId, ts) => this.pauseIdleRoom(roomId, ts),
      (roomId) => this.evictRoom(roomId),
    );
  }

  pauseIdleRoom(roomId: string, now = Date.now()): void {
    this.mutation.assertCommand(roomId, "general");
    const id = roomId.trim().toUpperCase();
    const state = this.rooms.get(id);
    if (!state || state.status !== "active" || state.paused || !state.currentAuction) return;
    const participants = state.participants || [];
    if (participants.some((p) => p.connected)) return;
    state.paused = true;
    state.pausedReason = "disconnect";
    state.pausedRemainingMs = Math.max(2000, state.currentAuction.deadlineAt - now);
    this.publication.addEvent(id, "AUCTION_PAUSED", "Auto-paused — all managers disconnected.");
    this.publication.publishLotDelta(id);
  }

  hasParticipant(roomId: string, rawId: string): boolean {
    const state = this.rooms.get(roomId.trim().toUpperCase());
    return Boolean(rawId && state?.participants?.some(p => p.id === rawId && state.teams.some(t => t.code === p.teamCode && t.ownerParticipantId === rawId)));
  }

  /** Internal coordination only. Never expose raw credentials in a response. */
  getParticipantIdForSeat(roomId: string, seatId: string): string | undefined {
    const state = this.rooms.get(roomId.trim().toUpperCase());
    return state?.participants?.find(p => this.getSeatId(p.id) === seatId)?.id;
  }

  getConnectedParticipantIds(roomId: string): string[] {
    const state = this.rooms.get(roomId.trim().toUpperCase());
    return !state || state.status === "complete" ? [] : (state.participants ?? []).filter((p) => p.connected).map((p) => p.id);
  }

  hasRoom(roomId: string): boolean {
    return this.rooms.has(roomId.trim().toUpperCase());
  }

  exportRoomSnapshot(roomId: string, opts?: { omitDefaultQueue?: boolean }): PersistedRoomSnapshot | null {
    return this.snapshots.export(roomId, opts);
  }

  prepareRecoverySnapshot(snapshot: PersistedRoomSnapshot, events: RecoveryEvent[], cold: boolean, now = Date.now()): PersistedRoomSnapshot {
    this.mutation.assertIdle();
    return this.snapshots.prepareRecovery(snapshot, events, cold, now);
  }

  hydrateRoomSnapshot(snapshotData: PersistedRoomSnapshot): void {
    this.mutation.assertIdle();
    this.snapshots.hydrate(snapshotData);
  }

  /**
   * Execute a synchronous trading command against isolated room/ledger copies.
   * Never expose uncommitted ownership or financial state to readers or listeners.
   */
  prepareTradeMutation<T>(roomId: string, fn: () => T): PreparedTrade<T> {
    const id = roomId.toUpperCase(), original = this.requireRoom(id);
    this.mutation.assertIdle();
    return runPreparedTradeMutation(
      this.mutationStore.beginTrade(id, original),
      id,
      fn,
      (rid) => this.exportRoomSnapshot(rid, { omitDefaultQueue: true }),
      stage => this.mutation.setTrade(stage),
      (rid) => this.invalidatePoolCache(rid),
    );
  }

  commitPreparedTrade(prepared: Omit<PreparedTrade<unknown>, "snapshot" | "result"> & {snapshot: PersistedRoomSnapshot}, persistEvent = true): void {
    this.mutation.assertIdle();
    const id=prepared.snapshot.state.roomId;
    if(this.getRoomVersion(id)!==prepared.beforeVersion)throw new Error("Room changed during trade storage confirmation; recovery required.");
    this.snapshots.apply(prepared.snapshot, false);
    if (prepared.aiNextActionAt !== undefined) this.aiNextActionAt.set(id, prepared.aiNextActionAt);
    if (prepared.aiStepStartedAt !== undefined) this.aiStepStartedAt.set(id, prepared.aiStepStartedAt);
    for(const event of prepared.events)this.emit("auditEvent",event);
    this.emit("update",id,this.getState(id));
    if(persistEvent)this.emit("persist",id,this.exportRoomSnapshot(id, { omitDefaultQueue: true }));
  }

  /** Stage only the fields touched by a synchronous human bid. No listeners see a candidate. */
  prepareBidMutation<T>(roomId: string, fn: () => T): PreparedBid<T> {
    const id = roomId.toUpperCase();
    const original = this.requireRoom(id);
    this.mutation.assertIdle();
    return runPreparedBidMutation(
      this.mutationStore.beginBid(id, original),
      id,
      fn,
      (rid) => this.exportRoomSnapshot(rid, { omitDefaultQueue: true }),
      stage => this.mutation.setBid(stage),
    );
  }

  commitPreparedBid<T>(prepared: PreparedBid<T>): void {
    this.mutation.assertIdle();
    const id = prepared.snapshot.state.roomId;
    if (this.getRoomVersion(id) !== prepared.beforeVersion) throw new Error("Room changed during bid storage confirmation; resynchronization required.");
    this.mutationStore.commitBid(prepared);
    emitCommittedBidOutputs(prepared, (rid) => this.touchRoom(rid), (ev, ...args) => this.emit(ev, ...args));
  }

  /**
   * Stage a synchronous general room mutation against isolated state copies and defer
   * all external side effects (update, chat, purchase, audit, persist, webhooks) until
   * shared storage confirms the new state.
   */
  prepareGeneralMutation<T>(roomId: string, fn: () => T): PreparedGeneral<T> {
    const id = roomId.trim().toUpperCase();
    this.mutation.assertIdle();
    return runPreparedGeneralMutation(
      this.mutationStore.beginGeneral(id),
      id,
      fn,
      (rid) => this.exportRoomSnapshot(rid, { omitDefaultQueue: true }),
      stage => this.mutation.setGeneral(stage),
      (rid) => this.invalidatePoolCache(rid),
    );
  }

  commitPreparedGeneral<T>(prepared: PreparedGeneral<T>, sharedCommitted = false): void {
    this.mutation.assertIdle();
    const id = prepared.roomId;
    if (this.getRoomVersion(id) !== prepared.beforeVersion) {
      throw new Error("Room changed during storage confirmation; recovery required.");
    }
    if (prepared.disbandReason) {
      this.emit("disbanded", id, { roomId: id, reason: prepared.disbandReason, at: Date.now() });
      this.evictRoom(id);
      return;
    }
    this.mutationStore.commitGeneral(prepared);
    this.invalidatePoolCache(id);
    emitCommittedGeneralOutputs(
      prepared,
      sharedCommitted,
      (ev, ...args) => this.emit(ev, ...args),
      (rid) => this.getState(rid),
      (rid, url, event, summary, data) => this.publication.executeWebhook(rid, url, event, summary, data),
    );
  }

  /** Replaces local state only with a newer shared snapshot. */
  replaceRoomSnapshot(snapshotData: PersistedRoomSnapshot): void {
    this.mutation.assertIdle();
    this.snapshots.replace(snapshotData);
  }

  replayRecoveryEvents(roomId: string, events: RecoveryEvent[]): boolean {
    this.mutation.assertIdle();
    return this.snapshots.replay(roomId, events);
  }

  getSeatId(rawParticipantId?: string | null): string | null {
    return computeSeatId(this.seatSalt, rawParticipantId);
  }

  private assertHost(state: RoomState, participantId: AuctionActor, message = "Only the room host can perform this action."): void {
    if (participantId === SYSTEM_ACTOR) return;
    const clean = typeof participantId === "string" ? participantId.trim() : "";
    if (!state.hostParticipantId || !clean || clean !== state.hostParticipantId) {
      throw new Error(message);
    }
  }

  private sanitizePublicState(state: RoomState, viewerParticipantId?: string): RoomState {
    return sanitizePublicRoomState(
      state,
      this.buildRoomStats(state),
      (id) => this.getSeatId(id),
      viewerParticipantId,
    );
  }

  /** Narrow read for voice authorization; no squad, pool, stats or trade projection. */
  getVoiceIdentity(roomId: string, rawParticipantId: string) {
    const state = this.rooms.get(roomId.trim().toUpperCase());
    if (!state || state.status === "complete") return null;
    const participant = rawParticipantId ? state.participants?.find(p => p.id === rawParticipantId) : undefined;
    if (rawParticipantId && (!participant || !state.teams.some(t => t.code === participant.teamCode && t.ownerParticipantId === rawParticipantId))) return null;
    return { privateRoom: Boolean(state.settings.isPrivate), person: participant ? {
      seat: this.getSeatId(rawParticipantId)!, name: participant.name, team: participant.teamCode,
      host: state.hostParticipantId === rawParticipantId,
    } : { seat: "", name: "Spectator", team: "", host: false } };
  }

  getState(roomId: string, viewerParticipantId?: string): RoomState {
    const state = this.rooms.get(roomId.toUpperCase());
    if (!state) throw new Error("Room not found.");
    return this.sanitizePublicState(state, viewerParticipantId);
  }

  /** Re-syncs player primary portraits across all active rooms after admin image selection or upload. */
  refreshPlayerImage(playerId?: string): void {
    this.mutation.assertIdle();
    refreshRoomsPlayerImages(this.rooms, this.queues, this.purchases, this.resolveImage, (rid, f) => this.publication.publish(rid, f), playerId);
  }

  /** Pushes newly created or edited canonical players across active auction rooms immediately. */
  syncUpsertedPlayer(player: Player, isNew = false): void {
    this.mutation.assertIdle();
    syncRoomsPlayerUpsert(this.rooms, this.queues, this.purchases, id => this.snapshots.markCustomQueue(id), player, isNew, this.resolveImage, (rid, f) => this.publication.publish(rid, f));
  }

  addExpansionTeam(
    roomId: string,
    payload: { code: string; name: string; color?: string; participantId: AuctionActor },
  ): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    this.assertHost(state, payload.participantId);
    const team = addExpansionFranchise(state, payload);
    this.publication.addEvent(id, "TEAM_ADDED", `Expansion franchise ${team.name} (${team.code}) joined the auction pool.`, {
      teamCode: team.code,
    });
    this.publication.publish(id);
    this.publication.emitAudit(id, "TEAM_ADDED", typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { code: team.code, name: team.name }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  joinRoom(
    roomId: string,
    payload: { participantId: string; managerName: string; teamCode: string; connected?: boolean },
  ): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    const participantId = payload.participantId.trim();
    const { targetTeamCode, targetTeamName, calibratedPurseNote } = joinRoomParticipant(state, payload);
    reconcileOpenLobby(state);
    this.publication.addEvent(id, "TEAM_SELECTED", `${payload.managerName.trim().replace(/\s+/g, " ")} selected ${targetTeamName} (${targetTeamCode}).${calibratedPurseNote}`, {
      teamCode: targetTeamCode,
    });
    this.aiScheduler.reschedule(state, 250, false);
    this.publication.publish(id);
    this.publication.emitAudit(id, "PARTICIPANT_JOINED", this.getSeatId(participantId), { managerName: payload.managerName.trim().replace(/\s+/g, " "), teamCode: targetTeamCode }, true);
    return this.getState(id, participantId);
  }

  /** Rotates a participant's credential in-place while preserving seat, host, franchise, and trade locks. */
  rotateParticipantCredential(roomId: string, oldParticipantId: string, newParticipantId: string) {
    const state = this.requireRoom(roomId, "general");
    const oldPid = oldParticipantId.trim(), newPid = newParticipantId.trim();
    const { teamCode, isHost } = rotateRoomParticipant(state, oldPid, newPid, (raw) => this.getSeatId(raw));
    this.publication.publish(state.roomId);
    this.publication.emitAudit(state.roomId, "CREDENTIAL_ROTATED", this.getSeatId(newPid), { teamCode, isHost }, true);
    return { revokedRawParticipantId: oldPid, revokedSeatId: this.getSeatId(oldPid) || "", state: this.getState(state.roomId, newPid) };
  }

  /** Revokes a participant's session (either self sign-out or host kick) and transfers host if needed. */
  revokeParticipant(
    roomId: string,
    opts: { targetSeatId?: string; actorParticipantId: AuctionActor; selfSignOut?: boolean; onlyAway?: boolean },
  ): { revokedRawParticipantId: string; revokedSeatId: string; state: RoomState } {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    if (!opts.selfSignOut) {
      this.assertHost(state, opts.actorParticipantId, "Only the room host can revoke participant sessions.");
    }
    const { revokedRawParticipantId, revokedSeatId, systemMessages } = revokeRoomParticipant(
      state,
      opts,
      (raw) => this.getSeatId(raw),
    );
    for (const message of systemMessages) this.publication.addSystemChat(id, message);
    reconcileOpenLobby(state);
    this.aiScheduler.reschedule(state, 250, false);
    this.publication.publish(id);
    const actorSeat = typeof opts.actorParticipantId === "string" ? this.getSeatId(opts.actorParticipantId) : "system";
    this.publication.emitAudit(id, "PARTICIPANT_REVOKED", actorSeat, { revokedSeatId, selfSignOut: Boolean(opts.selfSignOut), onlyAway: Boolean(opts.onlyAway) }, true);
    return {
      revokedRawParticipantId,
      revokedSeatId,
      state: this.getState(id, opts.selfSignOut ? undefined : (typeof opts.actorParticipantId === "string" ? opts.actorParticipantId : undefined)),
    };
  }

  /** Casts or retracts a majority vote-kick against another manager in the room. */
  voteKickParticipant(
    roomId: string,
    opts: { targetSeatId: string; actorParticipantId: string },
  ): {
    kicked: boolean;
    voteCount: number;
    requiredVotes: number;
    targetName: string;
    revokedRawParticipantId?: string;
    revokedSeatId?: string;
    state: RoomState;
  } {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    const result = castVoteKick(state, opts, (raw) => this.getSeatId(raw));
    for (const msg of result.systemMessages) this.publication.addSystemChat(id, msg);
    reconcileOpenLobby(state);
    this.aiScheduler.reschedule(state, 250, false);
    this.publication.publish(id);
    this.publication.emitAudit(
      id,
      result.kicked ? "PARTICIPANT_REVOKED" : "VOTE_KICK_CAST",
      this.getSeatId(opts.actorParticipantId),
      { targetSeatId: opts.targetSeatId, voteCount: result.voteCount, requiredVotes: result.requiredVotes, kicked: result.kicked },
      result.kicked,
    );
    return {
      kicked: result.kicked,
      voteCount: result.voteCount,
      requiredVotes: result.requiredVotes,
      targetName: result.targetName,
      revokedRawParticipantId: result.revokedRawParticipantId,
      revokedSeatId: result.revokedSeatId,
      state: this.getState(id, opts.actorParticipantId),
    };
  }

  setParticipantConnection(roomId: string, participantId: string, connected: boolean): void {
    this.mutation.assertCommand(roomId, "general");
    const state = this.rooms.get(roomId.toUpperCase());
    if (!state) return;
    const outcome = applyParticipantConnectionState(state, participantId, connected);
    if (!outcome.changed) return;
    if (connected) {
      this.lastDisconnectAt.delete(state.roomId);
      state.allDisconnectedAt = null;
      state.disbandAt = null;
      if (!state.settings.isOpenMatchmaking) this.touchRoom(state.roomId);
    } else if (outcome.allDisconnected) {
      const now = Date.now();
      this.lastDisconnectAt.set(state.roomId, now);
      state.allDisconnectedAt = now;
      if (state.settings.isOpenMatchmaking && state.status !== "complete") {
        state.disbandAt = now + OPEN_ROOM_DISCONNECT_GRACE_MS;
      }
    }
    reconcileOpenLobby(state);
    if (outcome.autoHostMessage) {
      this.publication.addSystemChat(state.roomId, outcome.autoHostMessage);
      this.publication.publish(state.roomId);
    } else this.publication.publishPresenceDelta(state.roomId);
  }

  postChat(roomId: string, participantId: string, message: string): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    const publicMsg = appendUserChatMessage(state, participantId, message, (raw) => this.getSeatId(raw));
    this.publication.publish(id, false, true);
    Object.assign(publicMsg, { roomId: id, roomVersion: state.version, roomPoolVersion: state.poolVersion });
    if (this.mutation.general?.roomId === id) {
      this.mutation.general.chats.push({ roomId: id, msg: publicMsg });
    } else {
      this.emit("chat", id, publicMsg);
    }
    const storedChat = state.chat?.find(msg => msg.id === publicMsg.id);
    if (storedChat) Object.assign(storedChat, publicMsg);
    this.publication.emitAudit(id, "CHAT_SENT", this.getSeatId(participantId), { msg: publicMsg }, false);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  start(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    this.assertHost(state, participantId);
    if (state.status !== "waiting") throw new Error("This auction has already started.");
    state.status = "active";
    state.paused = false;
    state.pausedRemainingMs = null;
    state.pausedReason = null;
    state.waitingExpiresAt = null;
    state.autoStartAt = null;
    state.currentPlayerIndex = 0;
    this.openCurrentPlayer(state);
    this.recordMeaningfulActivity(state);
    this.publication.addEvent(id, "AUCTION_STARTED", "Auction has started!");
    this.publication.publish(id);
    this.publication.emitAudit(id, "AUCTION_STARTED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", { queueLength: state.queueLength }, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  pause(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    this.assertHost(state, participantId);
    if ((state.status !== "active" && state.status !== "ready") || state.paused) {
      throw new Error("Only an active or ready unpaused auction can be paused.");
    }
    state.paused = true;
    state.pausedReason = "host";
    state.pausedRemainingMs = state.status === "ready" ? (state.readyAdvanceAt == null ? null : Math.max(0, state.readyAdvanceAt - Date.now())) : Math.max(1000, state.currentAuction!.deadlineAt - Date.now());
    state.inactivityWarningAt = null;
    state.inactivityPauseAt = null;
    this.aiNextActionAt.delete(id);
    this.publication.addEvent(id, "AUCTION_PAUSED", "Host paused the auction timer.");
    this.publication.publishLotDelta(id);
    this.publication.emitAudit(id, "AUCTION_PAUSED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", {}, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  resume(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    this.assertHost(state, participantId);
    if ((state.status !== "active" && state.status !== "ready") || !state.paused) {
      throw new Error("Auction is not paused.");
    }
    state.paused = false;
    state.pausedReason = null;
    if (state.status === "active" && state.currentAuction) {
      state.currentAuction.deadlineAt = Date.now() + (state.pausedRemainingMs || state.settings.bidTimerSeconds * 1000);
    }
    if (state.status === "ready" && state.pausedRemainingMs != null) state.readyAdvanceAt = Date.now() + state.pausedRemainingMs;
    state.pausedRemainingMs = null;
    this.aiScheduler.reschedule(state, 350, true);
    this.recordMeaningfulActivity(state);
    this.publication.addEvent(id, "AUCTION_RESUMED", "Host resumed the auction.");
    this.publication.publishLotDelta(id);
    this.publication.emitAudit(id, "AUCTION_RESUMED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", {}, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  /** Lets the room creator / host update live bid timer duration anytime before completion. */
  updateSettings(
    roomId: string,
    payload: { bidTimerSeconds: number; participantId: AuctionActor },
  ): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    if (state.status === "complete") {
      throw new Error("Cannot edit timer after the auction has finished.");
    }
    this.assertHost(state, payload.participantId, "Only the room owner can edit the live bid timer.");
    const nextSec = applyTimerSettingsUpdate(state, payload.bidTimerSeconds);
    this.aiScheduler.reschedule(state, 250, state.status === "active" && !state.paused);
    this.recordMeaningfulActivity(state);
    this.publication.addEvent(id, "SETTINGS_UPDATED", `⏱️ Host updated bid timer to ${nextSec}s.`);
    this.publication.publishLotDelta(id, { bidTimerSeconds: nextSec });
    this.publication.emitAudit(id, "SETTINGS_UPDATED", typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { bidTimerSeconds: nextSec }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  setPlayingXI(roomId: string, teamCode: string, playerIds: string[], actor: string): RoomState {
    const state = this.requireRoom(roomId, "general");
    const resolvedTeamCode = applyPlayingXIUpdate(state, teamCode, playerIds, actor);
    this.publication.publish(state.roomId);
    this.publication.emitAudit(state.roomId, "LINEUP_SAVED", this.getSeatId(actor), { teamCode: resolvedTeamCode, playerIds }, true);
    return this.getState(state.roomId, actor);
  }

  endAuction(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    this.assertHost(state, participantId);
    if (state.status === "complete") return this.getState(id, typeof participantId === "string" ? participantId : undefined);
    if (state.status === "active" && state.currentAuction?.status === "active") {
      this.finalizeCurrent(id, false);
    }
    const leaderboard = completeAuctionState(state);
    this.publication.addEvent(id, "AUCTION_COMPLETED", championshipAnnouncement(state.result));
    this.publication.publish(id);
    this.publication.emitAudit(id, "AUCTION_COMPLETED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", { soldCount: this.purchases.get(id)?.length || 0 }, true);
    this.publication.dispatchWebhook(state, "AUCTION_COMPLETED", {
      roomId: id, result: state.result,
      leaderboard: leaderboard.slice(0, 3).map((e) => ({ rank: e.rank, teamCode: e.teamCode, ownerName: e.ownerName, totalScore: e.totalScore })),
    });
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  skip(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    this.assertHost(state, participantId);
    if (state.paused) throw new Error("The auction is paused.");
    if (state.status === "ready") return this.next(id, participantId);
    if (state.status !== "active" || !state.currentAuction || state.currentAuction.status !== "active") {
      throw new Error("No active player to skip.");
    }
    if (state.currentAuction.bidCount > 0) {
      throw new Error("Cannot skip a player that already has active bids.");
    }
    this.finalizeCurrent(id, false);
    return this.next(id, participantId);
  }

  bid(roomId: string, teamCode: string, participantId: AuctionActor, expected?: { playerId: string; amountLakh: number }): RoomState {
    this.bidRealtime(roomId, teamCode, participantId, expected);
    return this.getState(roomId, typeof participantId === "string" ? participantId : undefined);
  }

  bidRealtime(roomId: string, teamCode: string, participantId: AuctionActor, expected?: { playerId: string; amountLakh: number }): void {
    const state = this.requireRoom(roomId, "bid");
    const id = state.roomId;
    const bidInfo = applyBidToState(state, teamCode, participantId, expected, () => {
      if (!this.mutation.bid) this.finalizeCurrent(id);
    });
    const isHuman = participantId !== SYSTEM_ACTOR;
    this.totalBidsByRoom.set(id, (this.totalBidsByRoom.get(id) || 0) + 1);
    if (isHuman) this.recordMeaningfulActivity(state);
    if (state.settings.aiBotsEnabled) {
      const step = bidInfo.deadlineAt - state.settings.bidTimerSeconds * 1000;
      this.aiStepStartedAt.set(id, step);
      this.aiNextActionAt.set(id, step + 250);
    }
    this.publication.addEvent(id, "BID_PLACED", `${bidInfo.teamCode} bid ₹${(bidInfo.priceLakh / 100).toFixed(2)} Cr for ${bidInfo.playerName}.`, {
      teamCode: bidInfo.teamCode,
      playerName: bidInfo.playerName,
      priceLakh: bidInfo.priceLakh,
    });
    this.publication.publishBidDelta(id, isHuman);
    this.publication.emitAudit(
      id,
      "BID_PLACED",
      typeof participantId === "string" ? this.getSeatId(participantId) : "system",
      {
        teamCode: bidInfo.teamCode,
        playerId: bidInfo.playerId,
        playerName: bidInfo.playerName,
        currentBidLakh: bidInfo.priceLakh,
        nextBidLakh: bidInfo.nextBidLakh,
        bidCount: bidInfo.bidCount,
        deadlineAt: bidInfo.deadlineAt,
        topEvent: state.events[0],
        auctionBidCounts: state.auctionBidCounts ? { ...state.auctionBidCounts } : null,
        lastMeaningfulActivityAt: state.lastMeaningfulActivityAt ?? null,
        inactivityWarningAt: state.inactivityWarningAt ?? null,
        inactivityPauseAt: state.inactivityPauseAt ?? null,
      },
      false,
    );
  }

  next(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId, "general");
    const id = state.roomId;
    this.assertHost(state, participantId);
    if (state.paused) throw new Error("The auction is paused.");
    if (state.status !== "ready") throw new Error("The current player has not been finalized yet.");
    const nextIndex = state.currentPlayerIndex + 1;
    const queue = this.queues.get(id);
    if (!queue) throw new Error("Room auction queue is unavailable.");
    if (nextIndex >= queue.length) {
      return this.endAuction(id, participantId);
    }
    state.status = "active";
    state.readyAdvanceAt = null;
    state.currentPlayerIndex = nextIndex;
    this.openCurrentPlayer(state);
    if (participantId !== SYSTEM_ACTOR) {
      this.recordMeaningfulActivity(state);
    } else if (state.settings.isOpenMatchmaking && !state.paused && state.lastMeaningfulActivityAt) {
      state.inactivityPauseAt = state.lastMeaningfulActivityAt + OPEN_ROOM_INACTIVITY_PAUSE_MS;
    }
    this.publication.addEvent(id, "PLAYER_ANNOUNCED", `${state.currentAuction!.player.name} is up for auction.`);
    this.publication.publishLotDelta(id, { includeUpcoming: true });
    this.publication.emitAudit(id, "PLAYER_ANNOUNCED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", { playerId: state.currentAuction!.player.id, playerName: state.currentAuction!.player.name, currentPlayerIndex: nextIndex }, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  needsTick(roomId:string,now=Date.now()):boolean {
    return needsRoomTick(this.rooms.get(roomId.toUpperCase()),this.aiNextActionAt,now);
  }
  private readonly tickActions: Parameters<typeof tickRoomState>[2] = {
    disbandRoom: (id, reason) => this.disbandRoom(id, reason), start: (id, actor) => this.start(id, actor),
    addEvent: (...args) => this.publication.addEvent(...args), publishLotDelta: id => this.publication.publishLotDelta(id),
    emitAudit: (...args) => this.publication.emitAudit(...args),
    finalizeCurrent: id => this.finalizeCurrent(id), maybePlaceAiBid: (state, at) => this.aiScheduler.placeBid(state, at),
    next: (id, actor) => this.next(id, actor),
  };

  tickRoom(roomId: string, now = Date.now()): void {
    this.mutation.assertCommand(roomId, "general");
    tickRoomState(this.rooms.get(roomId.toUpperCase()), now, this.tickActions);
  }

  tick(): void {
    this.mutation.assertIdle();
    const now = Date.now();
    for (const roomId of this.rooms.keys()) {
      this.tickRoom(roomId, now);
    }
    if (now - this.lastSweepAt >= 5000) {
      this.lastSweepAt = now;
      this.sweepIdleRooms(now);
    }
  }

  private runTradeAction(
    roomId: string,
    participantId: AuctionActor | undefined,
    exec: (state: RoomState, purchases: Purchase[]) => { noop?: boolean; type: string; message: string; teamCode?: string | null; playerName?: string; priceLakh?: number },
    includePrice = true,
  ): RoomState {
    const state = this.requireRoom(roomId, "trade");
    const id = state.roomId;
    executeRoomTradeCommand(
      state,
      this.purchases.get(id) || [],
      typeof participantId === "string" ? (this.getSeatId(participantId) || "system") : "system",
      exec,
      includePrice,
      {
        addEvent: (type, message, extra) => this.publication.addEvent(id, type, message, extra),
        publish: (forcePoolBump) => {
          this.aiScheduler.reschedule(state, 250, false);
          this.publication.publish(id, forcePoolBump);
        },
        emitAudit: (eventType, actorSeat, payload) => this.publication.emitAudit(id, eventType, actorSeat, payload, true),
      },
    );
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  /** Lists a signed squad player on the room's open market at the owner's favorable asking price. */
  listPlayerForTrade(roomId: string, payload: Parameters<typeof createTransferListing>[1]): RoomState {
    return this.runTradeAction(roomId, payload.participantId, (state) => createTransferListing(state, payload, this.resolveImage));
  }

  /** Lets the selling franchise edit asking price, negotiation toggle, or note live. */
  updateTradeListingPrice(roomId: string, payload: Parameters<typeof updateTransferListingPrice>[1]): RoomState {
    return this.runTradeAction(roomId, payload.participantId, (state) => updateTransferListingPrice(state, payload));
  }

  cancelTradeListing(roomId: string, payload: Parameters<typeof cancelTransferListing>[1]): RoomState {
    return this.runTradeAction(roomId, payload.participantId, (state) => cancelTransferListing(state, payload), false);
  }

  buyTradeListingDirect(roomId: string, payload: Parameters<typeof buyTransferListingDirect>[2]): RoomState {
    return this.runTradeAction(roomId, payload.participantId, (state, purchases) => buyTransferListingDirect(state, purchases, payload));
  }

  submitTradeOffer(roomId: string, payload: Parameters<typeof submitTransferOffer>[1]): RoomState {
    return this.runTradeAction(roomId, payload.participantId, (state) => submitTransferOffer(state, payload));
  }

  respondToTradeOffer(roomId: string, payload: Parameters<typeof respondToTransferOffer>[2]): RoomState {
    return this.runTradeAction(roomId, payload.participantId, (state, purchases) => respondToTransferOffer(state, purchases, payload));
  }

  proposeSwap(roomId: string, payload: Parameters<typeof proposePlayerSwap>[1]): RoomState {
    return this.runTradeAction(roomId, payload.participantId, (state) => proposePlayerSwap(state, payload));
  }

  respondToSwap(roomId: string, payload: Parameters<typeof respondToPlayerSwap>[2]): RoomState {
    return this.runTradeAction(roomId, payload.participantId, (state, purchases) => respondToPlayerSwap(state, purchases, payload));
  }

  isTestRoom(roomId:string):boolean{const id=roomId.trim().toUpperCase();return id==="TEST"||Boolean(this.rooms.get(id)?.settings.isTestRoom);}

  getPool(roomId: string, opts: PoolQueryOptions = {}): RoomPoolResponse {
    const state = this.requireRoom(roomId);
    return queryCachedRoomPool(state, this.queues, this.purchases, this.unsold, this.poolResponseCache, opts);
  }

  private invalidatePoolCache(roomId: string): void {
    const prefix = `${roomId.toUpperCase()}:`;
    for (const key of this.poolResponseCache.keys()) {
      if (key.startsWith(prefix)) this.poolResponseCache.delete(key);
    }
  }

  private enrichPlayer(player: Player): Player {
    if (!this.resolveImage) return player;
    const primaryImage = this.resolveImage(player.id, player.name);
    return { ...player, primaryImage: primaryImage || null };
  }

  private buildRoomStats(state: RoomState) {
    return computeRoomStats(
      state,
      this.purchases.get(state.roomId) || [],
      this.unsold.get(state.roomId) || [],
      this.totalBidsByRoom.get(state.roomId) || 0,
    );
  }

  private openCurrentPlayer(state: RoomState): void {
    const queue = this.queues.get(state.roomId);
    if (!queue) throw new Error("Room auction queue is unavailable.");
    const opened = openLotIntoState(state, queue, (p) => this.enrichPlayer(p), this.aiStrategySeeds, this.aiNextActionAt, this.aiStepStartedAt);
    if (!opened) this.endAuction(state.roomId, SYSTEM_ACTOR);
  }

  private finalizeCurrent(roomId: string, scheduleAutoAdvance = true): void {
    const state = this.requireRoom(roomId, "general");
    const outcome = resolveCurrentLot(
      state,
      this.queues.get(state.roomId) || [],
      this.purchases.get(roomId)!,
      this.unsold.get(roomId)!,
      scheduleAutoAdvance,
      this.resolveImage,
    );
    if (!outcome) return;
    emitLotFinalizeBroadcasts(roomId, state, outcome, {
      emitPurchase: (purchase) => {
        if (this.mutation.general?.roomId === roomId) this.mutation.general.purchases.push({ roomId, purchase });
        else this.emit("purchase", roomId, purchase);
      },
      addEvent: (type, message, extra) => this.publication.addEvent(roomId, type, message, extra),
      dispatchWebhook: (event, data) => this.publication.dispatchWebhook(state, event, data),
      publishLotDelta: (soldPurchase) => this.publication.publishLotDelta(roomId, { soldPurchase }),
      emitAudit: (eventType, payload) => this.publication.emitAudit(roomId, eventType, "system", payload, true),
    });
  }

  private requireRoom(roomId: string, command?: "bid" | "trade" | "general"): RoomState {
    if (command) this.mutation.assertCommand(roomId, command);
    const state = this.rooms.get(roomId.toUpperCase());
    if (!state) throw new Error("Room not found.");
    return state;
  }
}
