import { deliverWebhook } from "../infra/webhookDelivery.js";
import { SYSTEM_ACTOR, type AuctionActor } from "./actor.js";
import { EventEmitter } from "node:events";
import type {
  AuctionEvent,
  AuctionSnapshot,
  BidTickDelta,
  LotStateDelta,
  Player,
  PlayerPrimaryImage,
  PresenceDelta,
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
  OPEN_ROOM_AUTO_START_MS,
  OPEN_ROOM_DISCONNECT_GRACE_MS,
  OPEN_ROOM_INACTIVITY_PAUSE_MS,
  OPEN_ROOM_INACTIVITY_WARN_MS,
  OPEN_ROOM_WAIT_DISBAND_MS,
  type EngineAuditEvent,
  type PersistedRoomSnapshot,
  type PreparedBid,
  type PreparedGeneral,
  type StagedGeneralBuffer,
} from "./engineTypes.js";
import {
  appendRoomEvent,
  appendSystemChatRecord,
  appendUserChatMessage,
  buildAuditEventRecord,
  buildBidTickDelta,
  buildLotStateDelta,
  buildPresenceDelta,
  emitLotFinalizeBroadcasts,
  executeRoomTradeCommand,
  formatWebhookSummary,
} from "./engineBroadcasts.js";
import {
  buildInitialRoomState,
  buildInitialTeams,
  completeAuctionState,
  normalizeRoomSettings,
  openLotIntoState,
  resolveCurrentLot,
} from "./lotLifecycle.js";
import {
  applyPreparedRoomMaps,
  applySnapshotToMaps,
  buildExportSnapshot,
  deleteRoomFromMaps,
  storeNewRoomInMaps,
  type RoomMapSet,
} from "./roomStoreBags.js";
import { applyParticipantConnectionState, castVoteKick, joinRoomParticipant, revokeRoomParticipant } from "./participantLifecycle.js";
import {
  applyCommittedBid,
  emitCommittedGeneralOutputs,
  runPreparedBidMutation,
  runPreparedGeneralMutation,
  runPreparedTradeMutation,
} from "./stagedMutations.js";
import { computeRoomStats, type PoolQueryOptions } from "./poolQuery.js";
import { addExpansionFranchise, applyIdleSweep, queryCachedRoomPool, refreshRoomsPlayerImages, syncRoomsPlayerUpsert } from "./roomMaintenance.js";
import { decideIpl } from "./ai/ipl-adapter.js";
import { buildQueue, isAllowedWebhookDestination } from "./rules.js";
import { computeSeatId, replayTrailingAuditEvents, sanitizePublicRoomState } from "./stateProjection.js";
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
  private pendingPublishRooms = new Set<string>();
  private stagedTrade:{roomId:string;events:EngineAuditEvent[]}|null=null;
  private stagedBid: { roomId: string; events: EngineAuditEvent[]; delta?: BidTickDelta } | null = null;
  private stagedGeneral: StagedGeneralBuffer | null = null;
  private poolResponseCache = new Map<string, { version: number; data: RoomPoolResponse }>();
  private lastPoolDigest = new Map<string, string>();
  private lastActivityAt = new Map<string, number>();
  private lastDisconnectAt = new Map<string, number>();
  private roomCreatedAt = new Map<string, number>();
  private lastSweepAt = 0;
  private webhookInFlight = 0;
  private roomPasscodes = new Map<string, string>();
  private customQueueRooms = new Set<string>();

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
    this.addEvent(normalizedId, "ROOM_CREATED", `Room ${normalizedId} is ready for franchises.`);
    const initialSnap = this.exportRoomSnapshot(normalizedId, { omitDefaultQueue: true });
    if (this.stagedGeneral?.roomId === normalizedId) {
      this.stagedGeneral.createdPersist = initialSnap;
    } else {
      this.emit("persist", normalizedId, initialSnap);
    }
    this.emitAudit(normalizedId, "ROOM_CREATED", null, { isPrivate: Boolean(normalizedSettings.isPrivate), auctionMode: normalizedSettings.auctionMode }, true);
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
    const id = roomId.trim().toUpperCase();
    const state = this.rooms.get(id);
    if (!state || id === "STARTER") return false;
    state.version = (state.version || 0) + 1;
    if (this.stagedGeneral?.roomId === id) {
      this.stagedGeneral.disbandReason = reason;
      return true;
    }
    this.emit("disbanded", id, { roomId: id, reason, at: Date.now() });
    return this.evictRoom(id);
  }

  evictRoom(roomId: string): boolean {
    const id = roomId.trim().toUpperCase();
    if (id === "STARTER" || !this.rooms.has(id)) return false;
    deleteRoomFromMaps(this.roomMaps, id);
    this.pendingPublishRooms.delete(id);
    this.customQueueRooms.delete(id);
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
    const id = roomId.trim().toUpperCase();
    const state = this.rooms.get(id);
    if (!state || state.status !== "active" || state.paused || !state.currentAuction) return;
    const participants = state.participants || [];
    if (participants.some((p) => p.connected)) return;
    state.paused = true;
    state.pausedReason = "disconnect";
    state.pausedRemainingMs = Math.max(2000, state.currentAuction.deadlineAt - now);
    this.addEvent(id, "AUCTION_PAUSED", "Auto-paused — all managers disconnected.");
    this.publishLotDelta(id);
  }

  hasRoom(roomId: string): boolean {
    return this.rooms.has(roomId.trim().toUpperCase());
  }

  exportRoomSnapshot(roomId: string, opts?: { omitDefaultQueue?: boolean }): PersistedRoomSnapshot | null {
    return buildExportSnapshot(this.roomMaps, roomId.trim().toUpperCase(), this.customQueueRooms, opts);
  }

  hydrateRoomSnapshot(snapshotData: PersistedRoomSnapshot): void {
    const state = snapshotData?.state;
    if (!state?.roomId) return;
    const id = state.roomId.toUpperCase();
    if (this.rooms.has(id)) return;
    if (this.rooms.size >= MAX_ACTIVE_ROOMS) throw new Error("Server room capacity reached.");
    this.applySnapshotInternal(snapshotData, true);
  }

  /**
   * Execute a synchronous trading command against isolated room/ledger copies.
   * Never expose uncommitted ownership or financial state to readers or listeners.
   */
  prepareTradeMutation<T>(roomId:string,fn:()=>T):{result:T;snapshot:PersistedRoomSnapshot|null;events:EngineAuditEvent[];beforeVersion:number}{
    const id = roomId.toUpperCase(), original = this.requireRoom(id);
    if (this.stagedTrade) throw new Error("Nested trade mutation is not supported.");
    return runPreparedTradeMutation(
      this.roomMaps,
      id,
      original,
      fn,
      (rid) => this.exportRoomSnapshot(rid, { omitDefaultQueue: true }),
      (stage) => { this.stagedTrade = stage; },
      (rid) => this.invalidatePoolCache(rid),
    );
  }

  commitPreparedTrade(prepared:{snapshot:PersistedRoomSnapshot;events:EngineAuditEvent[];beforeVersion:number},persistEvent=true):void{
    const id=prepared.snapshot.state.roomId;
    if(this.getRoomVersion(id)!==prepared.beforeVersion)throw new Error("Room changed during trade storage confirmation; recovery required.");
    this.applySnapshotInternal(prepared.snapshot,false);
    for(const event of prepared.events)this.emit("auditEvent",event);
    this.emit("update",id,this.getState(id));
    if(persistEvent)this.emit("persist",id,this.exportRoomSnapshot(id, { omitDefaultQueue: true }));
  }

  /** Stage only the fields touched by a synchronous human bid. No listeners see a candidate. */
  prepareBidMutation<T>(roomId: string, fn: () => T): PreparedBid<T> {
    const id = roomId.toUpperCase();
    const original = this.requireRoom(id);
    if (this.stagedBid || this.stagedTrade) throw new Error("Nested auction mutation is not supported.");
    return runPreparedBidMutation(
      this.roomMaps,
      id,
      original,
      fn,
      (rid) => this.exportRoomSnapshot(rid, { omitDefaultQueue: true }),
      (stage) => { this.stagedBid = stage; },
    );
  }

  commitPreparedBid<T>(prepared: PreparedBid<T>): void {
    const id = prepared.snapshot.state.roomId;
    if (this.getRoomVersion(id) !== prepared.beforeVersion) throw new Error("Room changed during bid storage confirmation; resynchronization required.");
    applyCommittedBid(this.roomMaps, prepared, (rid) => this.touchRoom(rid), (ev, ...args) => this.emit(ev, ...args));
  }

  /**
   * Stage a synchronous general room mutation against isolated state copies and defer
   * all external side effects (update, chat, purchase, audit, persist, webhooks) until
   * shared storage confirms the new state.
   */
  prepareGeneralMutation<T>(roomId: string, fn: () => T): PreparedGeneral<T> {
    const id = roomId.trim().toUpperCase();
    if (this.stagedBid || this.stagedTrade || this.stagedGeneral) {
      throw new Error("Nested auction mutation is not supported.");
    }
    return runPreparedGeneralMutation(
      this.roomMaps,
      id,
      fn,
      (rid) => this.exportRoomSnapshot(rid, { omitDefaultQueue: true }),
      (stage) => { this.stagedGeneral = stage; },
      (rid) => this.invalidatePoolCache(rid),
    );
  }

  commitPreparedGeneral<T>(prepared: PreparedGeneral<T>, sharedCommitted = false): void {
    const id = prepared.roomId;
    if (this.getRoomVersion(id) !== prepared.beforeVersion) {
      throw new Error("Room changed during storage confirmation; recovery required.");
    }
    if (prepared.disbandReason) {
      this.emit("disbanded", id, { roomId: id, reason: prepared.disbandReason, at: Date.now() });
      this.evictRoom(id);
      return;
    }
    applyPreparedRoomMaps(this.roomMaps, id, prepared);
    this.invalidatePoolCache(id);
    emitCommittedGeneralOutputs(
      prepared,
      sharedCommitted,
      (ev, ...args) => this.emit(ev, ...args),
      (rid) => this.getState(rid),
      (rid, url, event, summary, data) => this.executeWebhook(rid, url, event, summary, data),
    );
  }

  /** Replaces local room state if a shared coordinator observes a newer snapshot version from another node. */
  replaceRoomSnapshot(snapshotData: PersistedRoomSnapshot): void {
    const state = snapshotData?.state;
    if (!state?.roomId) return;
    const id = state.roomId.toUpperCase();
    const existing = this.rooms.get(id);
    if (existing && (existing.version ?? 0) >= (state.version ?? 0)) return;
    if (!existing && this.rooms.size >= MAX_ACTIVE_ROOMS) throw new Error("Server room capacity reached.");
    this.applySnapshotInternal(snapshotData, false);
  }

  private applySnapshotInternal(snapshotData: PersistedRoomSnapshot, isColdRestore: boolean): void {
    const id = applySnapshotToMaps(
      this.roomMaps,
      snapshotData,
      isColdRestore,
      this.snapshot.players,
      (player) => this.enrichPlayer(player),
    );
    this.invalidatePoolCache(id);
    this.touchRoom(id);
  }

  /** Replays trailing append-only audit events whose version is newer than the loaded room snapshot. */
  replayRecoveryEvents(
    roomId: string,
    events: Array<{ version: number; event_type: string; payload_json: Record<string, unknown>; snapshot_json?: PersistedRoomSnapshot | null }>,
  ): boolean {
    const id = roomId.trim().toUpperCase();
    const state = this.rooms.get(id);
    if (!state || !events.length) return false;
    const recovered = replayTrailingAuditEvents({
      roomId: id,
      initialVersion: state.version || 0,
      events,
      getState: () => this.rooms.get(state.roomId)!,
      applySnapshot: (snap) => this.applySnapshotInternal(snap, true),
      incrementTotalBids: () => {
        this.totalBidsByRoom.set(state.roomId, (this.totalBidsByRoom.get(state.roomId) || 0) + 1);
      },
    });
    if (recovered) this.invalidatePoolCache(state.roomId);
    return recovered;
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
    refreshRoomsPlayerImages(this.rooms, this.queues, this.purchases, this.resolveImage, (rid, f) => this.publish(rid, f), playerId);
  }

  /** Pushes newly created or edited canonical players across active auction rooms immediately. */
  syncUpsertedPlayer(player: Player, isNew = false): void {
    syncRoomsPlayerUpsert(this.rooms, this.queues, this.purchases, this.customQueueRooms, player, isNew, this.resolveImage, (rid, f) => this.publish(rid, f));
  }

  addExpansionTeam(
    roomId: string,
    payload: { code: string; name: string; color?: string; participantId: AuctionActor },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    this.assertHost(state, payload.participantId);
    const team = addExpansionFranchise(state, payload);
    this.addEvent(id, "TEAM_ADDED", `Expansion franchise ${team.name} (${team.code}) joined the auction pool.`, {
      teamCode: team.code,
    });
    this.publish(id);
    this.emitAudit(id, "TEAM_ADDED", typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { code: team.code, name: team.name }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  joinRoom(
    roomId: string,
    payload: { participantId: string; managerName: string; teamCode: string; connected?: boolean },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const participantId = payload.participantId.trim();
    const { targetTeamCode, targetTeamName, calibratedPurseNote } = joinRoomParticipant(state, payload);
    if (state.settings.isOpenMatchmaking) {
      const now = Date.now();
      state.allDisconnectedAt = null;
      state.disbandAt = null;
      if (state.status === "waiting") {
        const humanCount = state.participants?.length || 0;
        if (humanCount >= 2) {
          state.waitingExpiresAt = null;
          state.autoStartAt = state.autoStartAt
            ? Math.max(state.autoStartAt, now + 5000)
            : now + OPEN_ROOM_AUTO_START_MS;
        } else {
          state.autoStartAt = null;
          state.waitingExpiresAt = state.waitingExpiresAt ?? now + OPEN_ROOM_WAIT_DISBAND_MS;
        }
      }
    }
    this.addEvent(id, "TEAM_SELECTED", `${payload.managerName.trim().replace(/\s+/g, " ")} selected ${targetTeamName} (${targetTeamCode}).${calibratedPurseNote}`, {
      teamCode: targetTeamCode,
    });
    this.rescheduleAi(state, 250, false);
    this.publish(id);
    this.emitAudit(id, "PARTICIPANT_JOINED", this.getSeatId(participantId), { managerName: payload.managerName.trim().replace(/\s+/g, " "), teamCode: targetTeamCode }, true);
    return this.getState(id, participantId);
  }

  /** Revokes a participant's session (either self sign-out or host kick) and transfers host if needed. */
  revokeParticipant(
    roomId: string,
    opts: { targetSeatId?: string; actorParticipantId: AuctionActor; selfSignOut?: boolean },
  ): { revokedRawParticipantId: string; revokedSeatId: string; state: RoomState } {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    if (!opts.selfSignOut) {
      this.assertHost(state, opts.actorParticipantId, "Only the room host can revoke participant sessions.");
    }
    const { revokedRawParticipantId, revokedSeatId, systemMessages } = revokeRoomParticipant(
      state,
      opts,
      (raw) => this.getSeatId(raw),
    );
    for (const message of systemMessages) this.addSystemChat(id, message);
    if (state.settings.isOpenMatchmaking && state.status === "waiting" && (state.participants?.length || 0) < 2) {
      state.autoStartAt = null;
      state.waitingExpiresAt = state.waitingExpiresAt ?? Date.now() + OPEN_ROOM_WAIT_DISBAND_MS;
    }
    this.rescheduleAi(state, 250, false);
    this.publish(id);
    const actorSeat = typeof opts.actorParticipantId === "string" ? this.getSeatId(opts.actorParticipantId) : "system";
    this.emitAudit(id, "PARTICIPANT_REVOKED", actorSeat, { revokedSeatId, selfSignOut: Boolean(opts.selfSignOut) }, true);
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
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const result = castVoteKick(state, opts, (raw) => this.getSeatId(raw));
    for (const msg of result.systemMessages) this.addSystemChat(id, msg);
    if (state.settings.isOpenMatchmaking && state.status === "waiting" && (state.participants?.length || 0) < 2) {
      state.autoStartAt = null;
      state.waitingExpiresAt = state.waitingExpiresAt ?? Date.now() + OPEN_ROOM_WAIT_DISBAND_MS;
    }
    this.rescheduleAi(state, 250, false);
    this.publish(id);
    this.emitAudit(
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
    if (outcome.autoHostMessage) this.addSystemChat(state.roomId, outcome.autoHostMessage);
    this.publishPresenceDelta(state.roomId);
  }

  postChat(roomId: string, participantId: string, message: string): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const publicMsg = appendUserChatMessage(state, participantId, message, (raw) => this.getSeatId(raw));
    if (this.stagedGeneral?.roomId === id) {
      this.stagedGeneral.chats.push({ roomId: id, msg: publicMsg });
    } else {
      this.emit("chat", id, publicMsg);
    }
    this.publish(id, false, true);
    this.emitAudit(id, "CHAT_SENT", this.getSeatId(participantId), { msg: publicMsg }, false);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  start(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId);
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
    this.addEvent(id, "AUCTION_STARTED", "Auction has started!");
    this.publish(id);
    this.emitAudit(id, "AUCTION_STARTED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", { queueLength: state.queueLength }, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  pause(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    this.assertHost(state, participantId);
    if (state.status !== "active" || !state.currentAuction || state.paused) {
      throw new Error("Only an active unpaused auction can be paused.");
    }
    state.paused = true;
    state.pausedReason = "host";
    state.pausedRemainingMs = Math.max(1000, state.currentAuction.deadlineAt - Date.now());
    state.inactivityWarningAt = null;
    state.inactivityPauseAt = null;
    this.aiNextActionAt.delete(id);
    this.addEvent(id, "AUCTION_PAUSED", "Host paused the auction timer.");
    this.publishLotDelta(id);
    this.emitAudit(id, "AUCTION_PAUSED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", {}, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  resume(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId);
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
    state.pausedRemainingMs = null;
    this.rescheduleAi(state, 350, true);
    this.recordMeaningfulActivity(state);
    this.addEvent(id, "AUCTION_RESUMED", "Host resumed the auction.");
    this.publishLotDelta(id);
    this.emitAudit(id, "AUCTION_RESUMED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", {}, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  /** Lets the room creator / host update live bid timer duration anytime before completion. */
  updateSettings(
    roomId: string,
    payload: { bidTimerSeconds: number; participantId: AuctionActor },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    if (state.status === "complete") {
      throw new Error("Cannot edit timer after the auction has finished.");
    }
    this.assertHost(state, payload.participantId, "Only the room owner can edit the live bid timer.");
    const nextSec = applyTimerSettingsUpdate(state, payload.bidTimerSeconds);
    this.rescheduleAi(state, 250, state.status === "active" && !state.paused);
    this.recordMeaningfulActivity(state);
    this.addEvent(id, "SETTINGS_UPDATED", `⏱️ Host updated bid timer to ${nextSec}s.`);
    this.publishLotDelta(id, { bidTimerSeconds: nextSec });
    this.emitAudit(id, "SETTINGS_UPDATED", typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { bidTimerSeconds: nextSec }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  setPlayingXI(roomId: string, teamCode: string, playerIds: string[], actor: string): RoomState {
    const state = this.requireRoom(roomId);
    const resolvedTeamCode = applyPlayingXIUpdate(state, teamCode, playerIds, actor);
    this.publish(state.roomId);
    this.emitAudit(state.roomId, "LINEUP_SAVED", this.getSeatId(actor), { teamCode: resolvedTeamCode, playerIds }, true);
    return this.getState(state.roomId, actor);
  }

  endAuction(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    this.assertHost(state, participantId);
    if (state.status === "complete") return this.getState(id, typeof participantId === "string" ? participantId : undefined);
    if (state.status === "active" && state.currentAuction?.status === "active") {
      this.finalizeCurrent(id, false);
    }
    const leaderboard = completeAuctionState(state);
    this.addEvent(id, "AUCTION_COMPLETED", "Auction ended! Final franchise rankings are ready.");
    this.publish(id);
    this.emitAudit(id, "AUCTION_COMPLETED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", { soldCount: this.purchases.get(id)?.length || 0 }, true);
    this.dispatchWebhook(state, "AUCTION_COMPLETED", {
      roomId: id,
      leaderboard: leaderboard.slice(0, 3).map((e) => ({ rank: e.rank, teamCode: e.teamCode, ownerName: e.ownerName, totalScore: e.totalScore })),
    });
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  skip(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    this.assertHost(state, participantId);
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
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const bidInfo = applyBidToState(state, teamCode, participantId, expected, () => {
      if (!this.stagedBid) this.finalizeCurrent(id);
    });
    const isHuman = participantId !== SYSTEM_ACTOR;
    this.totalBidsByRoom.set(id, (this.totalBidsByRoom.get(id) || 0) + 1);
    if (isHuman) this.recordMeaningfulActivity(state);
    if (state.settings.aiBotsEnabled) {
      const now = Date.now();
      this.aiStepStartedAt.set(id, now);
      this.aiNextActionAt.set(id, now + 250);
    }
    this.addEvent(id, "BID_PLACED", `${bidInfo.teamCode} bid ₹${(bidInfo.priceLakh / 100).toFixed(2)} Cr for ${bidInfo.playerName}.`, {
      teamCode: bidInfo.teamCode,
      playerName: bidInfo.playerName,
      priceLakh: bidInfo.priceLakh,
    });
    this.publishBidDelta(id, isHuman);
    this.emitAudit(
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
      },
      false,
    );
  }

  next(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    this.assertHost(state, participantId);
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
    this.addEvent(id, "PLAYER_ANNOUNCED", `${state.currentAuction!.player.name} is up for auction.`);
    this.publishLotDelta(id, { includeUpcoming: true });
    this.emitAudit(id, "PLAYER_ANNOUNCED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", { playerId: state.currentAuction!.player.id, playerName: state.currentAuction!.player.name, currentPlayerIndex: nextIndex }, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  needsTick(roomId:string,now=Date.now()):boolean {
    const s=this.rooms.get(roomId.toUpperCase());
    if(!s) return false;
    if((s.status==="active"&&!s.paused&&s.currentAuction&&(now>=s.currentAuction.deadlineAt||(s.settings.aiBotsEnabled&&now>=(this.aiNextActionAt.get(s.roomId)??0))))||(s.status==="ready"&&s.readyAdvanceAt&&now>=s.readyAdvanceAt)) return true;
    if(s.settings.isOpenMatchmaking && s.status!=="complete"){
      if(s.disbandAt!=null && now>=s.disbandAt) return true;
      if(s.status==="waiting"){
        if((s.participants?.length||0)>=2 && s.autoStartAt!=null && now>=s.autoStartAt) return true;
        if((s.participants?.length||0)<2 && s.waitingExpiresAt!=null && now>=s.waitingExpiresAt) return true;
      }
      if((s.status==="active"||s.status==="ready") && !s.paused && s.lastMeaningfulActivityAt!=null){
        const elapsed=now-s.lastMeaningfulActivityAt;
        if(elapsed>=OPEN_ROOM_INACTIVITY_PAUSE_MS) return true;
        if(s.inactivityWarningAt==null && elapsed>=OPEN_ROOM_INACTIVITY_WARN_MS) return true;
      }
    }
    return false;
  }
  tickRoom(roomId: string, now = Date.now()): void {
    const state = this.rooms.get(roomId.toUpperCase());
    if (!state) return;
    if (state.settings.isOpenMatchmaking && state.status !== "complete") {
      if (state.disbandAt != null && now >= state.disbandAt) {
        const anyConnected = (state.participants || []).some((p) => p.connected);
        if (!anyConnected) {
          this.disbandRoom(state.roomId, "All managers disconnected after grace period.");
          return;
        }
        state.disbandAt = null;
        state.allDisconnectedAt = null;
      }
      if (state.status === "waiting") {
        const humanCount = state.participants?.length || 0;
        if (humanCount >= 2 && state.autoStartAt != null && now >= state.autoStartAt) {
          this.start(state.roomId, SYSTEM_ACTOR);
          return;
        }
        if (humanCount < 2 && state.waitingExpiresAt != null && now >= state.waitingExpiresAt) {
          this.disbandRoom(state.roomId, "Not enough human managers joined within 120 seconds.");
          return;
        }
      }
      if ((state.status === "active" || state.status === "ready") && !state.paused && state.lastMeaningfulActivityAt != null) {
        const elapsed = now - state.lastMeaningfulActivityAt;
        if (elapsed >= OPEN_ROOM_INACTIVITY_PAUSE_MS) {
          state.paused = true;
          state.pausedReason = "inactivity";
          state.pausedRemainingMs = state.currentAuction ? Math.max(2000, state.currentAuction.deadlineAt - now) : null;
          state.inactivityPauseAt = null;
          this.addEvent(state.roomId, "AUCTION_PAUSED", "Auction paused after 3 minutes of inactivity.");
          this.publishLotDelta(state.roomId);
          this.emitAudit(state.roomId, "AUCTION_PAUSED", "system", { reason: "inactivity" }, true);
          return;
        }
        if (state.inactivityWarningAt == null && elapsed >= OPEN_ROOM_INACTIVITY_WARN_MS) {
          state.inactivityWarningAt = now;
          state.inactivityPauseAt = state.lastMeaningfulActivityAt + OPEN_ROOM_INACTIVITY_PAUSE_MS;
          this.addEvent(
            state.roomId,
            "INACTIVITY_WARNING",
            "Room inactive for 2 minutes. Auction will pause in 1 minute unless a bid or host action occurs.",
          );
          this.publishLotDelta(state.roomId);
        }
      }
    }
    if (state.status === "active" && !state.paused && state.currentAuction) {
      if (now >= state.currentAuction.deadlineAt) {
        this.finalizeCurrent(state.roomId);
        return;
      }
      if (state.settings.aiBotsEnabled) {
        this.maybePlaceAiBid(state, now);
      }
    } else if (state.status === "ready" && state.readyAdvanceAt && now >= state.readyAdvanceAt) {
      try { this.next(state.roomId, SYSTEM_ACTOR); }
      catch { /* Ignore if already transitioned */ }
    }
  }

  tick(): void {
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
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    executeRoomTradeCommand(
      state,
      this.purchases.get(id) || [],
      typeof participantId === "string" ? (this.getSeatId(participantId) || "system") : "system",
      exec,
      includePrice,
      {
        addEvent: (type, message, extra) => this.addEvent(id, type, message, extra),
        publish: (forcePoolBump) => {
          this.rescheduleAi(state, 250, false);
          this.publish(id, forcePoolBump);
        },
        emitAudit: (eventType, actorSeat, payload) => this.emitAudit(id, eventType, actorSeat, payload, true),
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

  isTestRoom(roomId:string):boolean{return roomId==="TEST"||Boolean(this.rooms.get(roomId.toUpperCase())?.settings.isTestRoom);}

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

  private rescheduleAi(state: RoomState, delayMs = 250, resetStepStart = false): void {
    if (!state.settings.aiBotsEnabled) return;
    const now = Date.now();
    if (state.status === "active" && !state.paused && state.currentAuction && state.currentAuction.status === "active") {
      if (resetStepStart) this.aiStepStartedAt.set(state.roomId, now);
      this.aiNextActionAt.set(state.roomId, Math.min(state.currentAuction.deadlineAt, now + delayMs));
    } else {
      this.aiNextActionAt.delete(state.roomId);
      if (resetStepStart) this.aiStepStartedAt.delete(state.roomId);
    }
  }

  private maybePlaceAiBid(state: RoomState, now: number): void {
    const auction = state.currentAuction;
    if (!auction || auction.status !== "active") return;
    if (now >= auction.deadlineAt - 30) return;
    const due = this.aiNextActionAt.get(state.roomId) || 0;
    if (now < due) return;

    const decision = decideIpl(state, this.queues.get(state.roomId) || [], this.purchases.get(state.roomId) || [], this.aiStrategySeeds.get(state.roomId) ?? 0, now, {
      stepStartedAt: this.aiStepStartedAt.get(state.roomId),
    });
    if (decision.kind !== "bid") {
      this.aiNextActionAt.set(state.roomId, decision.kind === "wait" ? decision.at : auction.deadlineAt);
      return;
    }
    // The system actor still goes through the same authoritative validation.
    const team = state.teams.find(t => t.code === decision.bidder);
    if (!team?.isAiControlled || team.ownerParticipantId) return;
    try { this.bidRealtime(state.roomId, team.code, SYSTEM_ACTOR, { playerId: auction.player.id, amountLakh: decision.amount }); }
    catch { this.aiNextActionAt.set(state.roomId, Math.min(auction.deadlineAt, now + 1000)); }
  }

  private finalizeCurrent(roomId: string, scheduleAutoAdvance = true): void {
    const state = this.requireRoom(roomId);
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
        if (this.stagedGeneral?.roomId === roomId) this.stagedGeneral.purchases.push({ roomId, purchase });
        else this.emit("purchase", roomId, purchase);
      },
      addEvent: (type, message, extra) => this.addEvent(roomId, type, message, extra),
      dispatchWebhook: (event, data) => this.dispatchWebhook(state, event, data),
      publishLotDelta: (soldPurchase) => this.publishLotDelta(roomId, { soldPurchase }),
      emitAudit: (eventType, payload) => this.emitAudit(roomId, eventType, "system", payload, true),
    });
  }

  private emitAudit(
    roomId: string,
    eventType: string,
    actorSeat: string | null,
    payload: Record<string, unknown>,
    includeSnapshot: boolean,
  ): void {
    const state = this.rooms.get(roomId.toUpperCase());
    if (!state) return;
    const event = buildAuditEventRecord(
      state.roomId,
      state.version || 1,
      eventType,
      actorSeat,
      payload,
      includeSnapshot,
      () => this.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }),
    );
    if (this.stagedTrade?.roomId === state.roomId) this.stagedTrade.events.push(event);
    else if (this.stagedBid?.roomId === state.roomId) this.stagedBid.events.push(event);
    else if (this.stagedGeneral?.roomId === state.roomId) this.stagedGeneral.events.push(event);
    else this.emit("auditEvent", event);
  }

  private addEvent(
    roomId: string,
    type: string,
    message: string,
    extra: Partial<Pick<AuctionEvent, "teamCode" | "playerName" | "priceLakh">> = {},
  ): void {
    appendRoomEvent(this.requireRoom(roomId), type, message, extra);
  }

  private addSystemChat(roomId: string, message: string): void {
    const state = this.requireRoom(roomId);
    const msg = appendSystemChatRecord(state, message);
    if (this.stagedGeneral?.roomId === state.roomId) {
      this.stagedGeneral.chats.push({ roomId: state.roomId, msg });
    } else {
      this.emit("chat", state.roomId, msg);
    }
  }

  private dispatchWebhook(state: RoomState, event: string, data: Record<string, unknown>): void {
    const url = state.settings.webhookUrl;
    if (!url || !isAllowedWebhookDestination(url) || this.webhookInFlight >= 8) return;
    const summary = formatWebhookSummary(state.roomId, event, data);
    if (this.stagedGeneral?.roomId === state.roomId) {
      this.stagedGeneral.webhooks.push({ event, summary, data, url });
      return;
    }
    this.executeWebhook(state.roomId, url, event, summary, data);
  }

  private executeWebhook(roomId: string, url: string, event: string, summary: string, data: Record<string, unknown>): void {
    if (this.webhookInFlight >= 8) return;
    this.webhookInFlight += 1;
    void deliverWebhook(url, JSON.stringify({ event, content: summary, text: summary, data, at: new Date().toISOString() }))
      .catch(() => { console.warn("Webhook delivery failed for room", roomId); })
      .finally(() => { this.webhookInFlight -= 1; });
  }

  private publishBidDelta(roomId: string, recordActivity = true): void {
    const state = this.requireRoom(roomId);
    const auction = state.currentAuction;
    if (!auction) {
      this.publish(roomId);
      return;
    }
    state.version = (state.version || 0) + 1;
    const delta = buildBidTickDelta(state, auction, this.totalBidsByRoom.get(state.roomId) || 0);
    if (recordActivity) this.touchRoom(state.roomId);
    if (this.stagedBid?.roomId === state.roomId) {
      this.stagedBid.delta = delta;
      return;
    }
    if (this.stagedGeneral?.roomId === state.roomId) { this.stagedGeneral.bidDelta = delta; return; }
    this.emit("bidTick", state.roomId, delta);
    this.emit("persist", state.roomId, this.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  private bumpVersionAndPool(state: RoomState, forcePoolBump = false): void {
    this.touchRoom(state.roomId);
    state.version = (state.version || 0) + 1;
    const poolDigest = `${this.purchases.get(state.roomId)?.length || 0}:${this.unsold.get(state.roomId)?.length || 0}:${state.currentPlayerIndex}:${state.currentAuction?.status || ""}:${state.status}`;
    if (forcePoolBump || this.lastPoolDigest.get(state.roomId) !== poolDigest) {
      this.lastPoolDigest.set(state.roomId, poolDigest);
      state.poolVersion = (state.poolVersion || 1) + 1;
      this.invalidatePoolCache(state.roomId);
    }
  }

  private publishLotDelta(
    roomId: string,
    opts?: { includeUpcoming?: boolean; bidTimerSeconds?: number; soldPurchase?: LotStateDelta["soldPurchase"] },
  ): void {
    const state = this.requireRoom(roomId);
    this.bumpVersionAndPool(state, false);
    const delta = buildLotStateDelta(state, this.buildRoomStats(state), opts);
    if (this.stagedGeneral?.roomId === state.roomId) {
      this.stagedGeneral.shouldPublish = true;
      this.stagedGeneral.lotDeltas.push(delta);
      return;
    }
    this.emit("lotDelta", state.roomId, delta);
    this.emit("persist", state.roomId, this.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  private publishPresenceDelta(roomId: string): void {
    const state = this.requireRoom(roomId);
    this.bumpVersionAndPool(state, false);
    const delta = buildPresenceDelta(state, (raw) => this.getSeatId(raw));
    if (this.stagedGeneral?.roomId === state.roomId) {
      this.stagedGeneral.shouldPublish = true;
      this.stagedGeneral.presenceDeltas.push(delta);
      return;
    }
    this.emit("presence", state.roomId, delta);
    this.emit("persist", state.roomId, this.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
  }

  private publish(roomId: string, forcePoolBump = false, skipUpdateBroadcast = false): void {
    const state = this.requireRoom(roomId);
    this.bumpVersionAndPool(state, forcePoolBump);
    if(this.stagedTrade?.roomId===state.roomId)return;
    if(this.stagedGeneral?.roomId===state.roomId){
      this.stagedGeneral.shouldPublish = true;
      if (!skipUpdateBroadcast) this.stagedGeneral.broadcastUpdate = true;
      return;
    }
    if (this.pendingPublishRooms.has(state.roomId)) return;
    this.pendingPublishRooms.add(state.roomId);
    queueMicrotask(() => {
      this.pendingPublishRooms.delete(state.roomId);
      if (this.rooms.has(state.roomId)) {
        if (!skipUpdateBroadcast) this.emit("update", state.roomId, this.getState(state.roomId));
        this.emit("persist", state.roomId, this.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }));
      }
    });
  }

  private requireRoom(roomId: string): RoomState {
    const state = this.rooms.get(roomId.toUpperCase());
    if (!state) throw new Error("Room not found.");
    return state;
  }
}
