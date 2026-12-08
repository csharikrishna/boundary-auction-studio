import { deliverWebhook } from "../infra/webhookDelivery.js";
import { SYSTEM_ACTOR, type AuctionActor } from "./actor.js";
import { EventEmitter } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import type {
  AuctionEvent,
  AuctionSnapshot,
  BidTickDelta,
  ChatMessage,
  CurrentAuction,
  Franchise,
  LotStateDelta,
  Player,
  PlayerPrimaryImage,
  PresenceDelta,
  Purchase,
  RoomPoolResponse,
  RoomSettings,
  RoomState,
} from "../types.js";
import { computeRoomStats, pickEligibleAiTeam, queryRoomPool, syncRoomPlayerData, syncRoomPlayerImages, type PoolQueryOptions } from "./poolQuery.js";
import { rankFranchises } from "./ranking.js";
import {
  buildQueue,
  computeNextBidLakh,
  DEFAULT_TEAMS,
  EXPANSION_COLORS,
  isAllowedWebhookDestination,
  MAX_TEAMS_PER_ROOM,
} from "./rules.js";
import {
  buyTransferListingDirect,
  cancelTransferListing,
  createTransferListing,
  invalidateTeamTrades,
  proposePlayerSwap,
  respondToPlayerSwap,
  respondToTransferOffer,
  submitTransferOffer,
  updateTransferListingPrice,
} from "./transfers.js";

export interface PersistedRoomSnapshot {
  state: RoomState;
  purchases: Purchase[];
  unsoldIndices: number[];
  totalBids: number;
  queue?: Player[];
  aiValuation?: number;
  passcodeHash?: string;
}

export interface EngineAuditEvent {
  roomId: string;
  version: number;
  eventType: string;
  actorSeat: string | null;
  payload: Record<string, unknown>;
  snapshot?: PersistedRoomSnapshot;
}

interface PreparedBid<T> {
  result: T;
  beforeVersion: number;
  snapshot: PersistedRoomSnapshot;
  state: RoomState;
  delta: BidTickDelta;
  events: EngineAuditEvent[];
  aiNextActionAt: number | undefined;
}

interface PreparedGeneral<T> {
  roomId: string;
  result: T;
  beforeVersion: number;
  snapshot: PersistedRoomSnapshot | null;
  stagedState?: RoomState;
  stagedPurchases?: Purchase[];
  stagedUnsold?: number[];
  stagedTotalBids?: number;
  stagedQueue?: Player[];
  stagedAiValuation?: number;
  stagedAiNextActionAt?: number;
  stagedLastActivityAt?: number;
  stagedLastDisconnectAt?: number;
  stagedRoomCreatedAt?: number;
  stagedPasscodeHash?: string;
  stagedPoolDigest?: string;
  events: EngineAuditEvent[];
  chats: Array<{ roomId: string; msg: ChatMessage }>;
  purchases: Array<{ roomId: string; purchase: Purchase }>;
  webhooks: Array<{ event: string; summary: string; data: Record<string, unknown>; url: string }>;
  bidDelta?: BidTickDelta;
  lotDeltas: LotStateDelta[];
  presenceDeltas: PresenceDelta[];
  shouldPublish: boolean;
  broadcastUpdate: boolean;
  createdPersist?: PersistedRoomSnapshot | null;
}

export const IDLE_ROOM_TTL_MS = 10 * 60 * 1000;
export const EMPTY_AI_PAUSE_MS = 30 * 1000;
export const MAX_ACTIVE_ROOMS = 250;

export class AuctionEngine extends EventEmitter {
  private rooms = new Map<string, RoomState>();
  private queues = new Map<string, Player[]>();
  private purchases = new Map<string, Purchase[]>();
  private unsold = new Map<string, number[]>();
  private totalBidsByRoom = new Map<string, number>();
  private aiValuations = new Map<string, number>();
  private aiNextActionAt = new Map<string, number>();
  private pendingPublishRooms = new Set<string>();
  private stagedTrade:{roomId:string;events:EngineAuditEvent[]}|null=null;
  private stagedBid: { roomId: string; events: EngineAuditEvent[]; delta?: BidTickDelta } | null = null;
  private stagedGeneral: {
    roomId: string;
    events: EngineAuditEvent[];
    chats: Array<{ roomId: string; msg: ChatMessage }>;
    purchases: Array<{ roomId: string; purchase: Purchase }>;
    webhooks: Array<{ event: string; summary: string; data: Record<string, unknown>; url: string }>;
    bidDelta?: BidTickDelta;
    lotDeltas: LotStateDelta[];
    presenceDeltas: PresenceDelta[];
    shouldPublish: boolean;
    broadcastUpdate: boolean;
    createdPersist?: PersistedRoomSnapshot | null;
  } | null = null;
  private poolResponseCache = new Map<string, { version: number; data: RoomPoolResponse }>();
  private lastPoolDigest = new Map<string, string>();
  private lastActivityAt = new Map<string, number>();
  private lastDisconnectAt = new Map<string, number>();
  private roomCreatedAt = new Map<string, number>();
  private lastSweepAt = 0;
  private webhookInFlight = 0;
  private roomPasscodes = new Map<string, string>();
  private customQueueRooms = new Set<string>();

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

    const normalizedSettings: RoomSettings = {
      bidTimerSeconds: Math.max(5, Math.min(60, Number(settings.bidTimerSeconds) || 20)),
      startingPurseLakh: Math.max(1000, Number(settings.startingPurseLakh) || 12000),
      bidIncrementLakh: Math.max(5, Number(settings.bidIncrementLakh) || 25),
      maxSquadSize: Math.max(11, Number(settings.maxSquadSize) || 25),
      maxOverseasPlayers: Math.max(1, Number(settings.maxOverseasPlayers) || 8),
      auctionMode: settings.auctionMode || "mega",
      bidIncrementMode: settings.bidIncrementMode || "fixed",
      autoAdvanceSeconds: settings.autoAdvanceSeconds ?? 0,
      aiBotsEnabled: Boolean(settings.aiBotsEnabled),
      isPrivate: Boolean(settings.isPrivate),
      isTestRoom: Boolean(settings.isTestRoom) || normalizedId === "TEST",
      webhookUrl: isAllowedWebhookDestination(settings.webhookUrl) ? settings.webhookUrl : undefined,
    };
    if (normalizedSettings.isPrivate && opts?.passcodeHash) {
      this.roomPasscodes.set(normalizedId, opts.passcodeHash);
    }

    const queue = buildQueue(this.snapshot.players, normalizedSettings.auctionMode).map((player) => this.enrichPlayer(player));
    const teams: Franchise[] = DEFAULT_TEAMS.map(({ code, name, color }) => ({
      code,
      name,
      color,
      purseLakh: normalizedSettings.startingPurseLakh,
      spentLakh: 0,
      tradeNetLakh: 0,
      squad: [],
      maxSquadSize: normalizedSettings.maxSquadSize,
      maxOverseasPlayers: normalizedSettings.maxOverseasPlayers,
      ownerName: null,
      ownerParticipantId: null,
      isAiControlled: normalizedSettings.aiBotsEnabled,
    }));

    const seenCodes = new Set(teams.map((t) => t.code));
    for (const [idx, extra] of (settings.extraTeams || []).slice(0, MAX_TEAMS_PER_ROOM - DEFAULT_TEAMS.length).entries()) {
      const cleanCode = extra.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
      const cleanName = extra.name.trim().replace(/\s+/g, " ");
      if (cleanCode.length < 2 || cleanCode.length > 5 || cleanName.length < 2) continue;
      if (seenCodes.has(cleanCode)) continue;
      seenCodes.add(cleanCode);
      teams.push({
        code: cleanCode,
        name: cleanName,
        color: extra.color || EXPANSION_COLORS[idx % EXPANSION_COLORS.length],
        purseLakh: normalizedSettings.startingPurseLakh,
        spentLakh: 0,
        squad: [],
        maxSquadSize: normalizedSettings.maxSquadSize,
        maxOverseasPlayers: normalizedSettings.maxOverseasPlayers,
        ownerName: null,
        ownerParticipantId: null,
        isAiControlled: normalizedSettings.aiBotsEnabled,
      });
    }

    const state: RoomState = {
      roomId: normalizedId,
      status: "waiting",
      version: 1,
      poolVersion: 1,
      paused: false,
      pausedRemainingMs: null,
      readyAdvanceAt: null,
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
      auctionBidCounts:{},
      queueLength: queue.length,
    };

    this.rooms.set(normalizedId, state);
    this.queues.set(normalizedId, queue);
    this.purchases.set(normalizedId, []);
    this.unsold.set(normalizedId, []);
    this.totalBidsByRoom.set(normalizedId, 0);
    this.roomCreatedAt.set(normalizedId, Date.now());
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

  evictRoom(roomId: string): boolean {
    const id = roomId.trim().toUpperCase();
    if (id === "STARTER" || !this.rooms.has(id)) return false;
    this.rooms.delete(id);
    this.queues.delete(id);
    this.purchases.delete(id);
    this.unsold.delete(id);
    this.totalBidsByRoom.delete(id);
    this.aiValuations.delete(id);
    this.aiNextActionAt.delete(id);
    this.pendingPublishRooms.delete(id);
    this.lastActivityAt.delete(id);
    this.lastDisconnectAt.delete(id);
    this.roomCreatedAt.delete(id);
    this.roomPasscodes.delete(id);
    this.customQueueRooms.delete(id);
    this.lastPoolDigest.delete(id);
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
    const idleTtlMs = opts?.idleTtlMs ?? IDLE_ROOM_TTL_MS;
    const aiPauseMs = opts?.aiPauseMs ?? EMPTY_AI_PAUSE_MS;
    const testTtlMs = opts?.testTtlMs ?? 60 * 60 * 1000;
    const evicted: string[] = [];

    for (const [roomId, state] of [...this.rooms.entries()]) {
      if (roomId === "STARTER") continue;
      const participants = state.participants || [];
      const connectedCount = participants.filter((p) => p.connected).length;
      const createdAt = this.roomCreatedAt.get(roomId) ?? this.lastActivityAt.get(roomId) ?? now;
      const isTest = Boolean(state.settings.isTestRoom) || roomId === "TEST";
      if (isTest && connectedCount < 3 && now - createdAt >= testTtlMs) {
        if ((opts?.canEvict?.(roomId) ?? true) && this.evictRoom(roomId)) evicted.push(roomId);
        continue;
      }
      if (connectedCount > 0) {
        this.lastDisconnectAt.delete(roomId);
        continue;
      }

      const lastActive = this.lastActivityAt.get(roomId) ?? 0;
      const emptySince = this.lastDisconnectAt.get(roomId) ?? lastActive;

      if (
        state.status === "active" &&
        !state.paused &&
        state.currentAuction &&
        participants.length > 0 &&
        now - emptySince >= aiPauseMs
      ) {
        if (opts?.deferAutoPause) {
          opts.autoPauseIds?.push(roomId);
        } else {
          this.pauseIdleRoom(roomId, now);
        }
      }

      if (now - Math.max(lastActive, emptySince) >= idleTtlMs) {
        if ((opts?.canEvict?.(roomId) ?? true) && this.evictRoom(roomId)) evicted.push(roomId);
      }
    }
    return evicted;
  }

  pauseIdleRoom(roomId: string, now = Date.now()): void {
    const id = roomId.trim().toUpperCase();
    const state = this.rooms.get(id);
    if (!state || state.status !== "active" || state.paused || !state.currentAuction) return;
    const participants = state.participants || [];
    if (participants.some((p) => p.connected)) return;
    state.paused = true;
    state.pausedRemainingMs = Math.max(2000, state.currentAuction.deadlineAt - now);
    this.addEvent(id, "AUCTION_PAUSED", "Auto-paused — all managers disconnected.");
    this.publishLotDelta(id);
  }

  hasRoom(roomId: string): boolean {
    return this.rooms.has(roomId.trim().toUpperCase());
  }

  exportRoomSnapshot(roomId: string, opts?: { omitDefaultQueue?: boolean }): PersistedRoomSnapshot | null {
    const id = roomId.trim().toUpperCase();
    const state = this.rooms.get(id);
    if (!state) return null;
    const passcodeHash = this.roomPasscodes.get(id);
    const isComplete = state.status === "complete";
    const omitQueue = Boolean(opts?.omitDefaultQueue && !isComplete && !this.customQueueRooms.has(id));
    return {
      state: structuredClone(state),
      purchases: structuredClone(this.purchases.get(id) || []),
      unsoldIndices: isComplete ? [] : [...(this.unsold.get(id) || [])],
      totalBids: this.totalBidsByRoom.get(id) || 0,
      ...(omitQueue ? {} : { queue: isComplete ? [] : [...(this.queues.get(id) || [])] }),
      aiValuation: isComplete ? undefined : this.aiValuations.get(id),
      ...(passcodeHash ? { passcodeHash } : {}),
    };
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
    const id=roomId.toUpperCase(),original=this.requireRoom(id),ledger=this.purchases.get(id)||[];
    if(this.stagedTrade)throw new Error("Nested trade mutation is not supported.");
    const beforeVersion=original.version||0,digest=this.lastPoolDigest.get(id),events:EngineAuditEvent[]=[];
    this.rooms.set(id,structuredClone(original));
    this.purchases.set(id,structuredClone(ledger));
    this.stagedTrade={roomId:id,events};
    try{
      const result=fn();
      if(result&&typeof (result as {then?:unknown}).then==="function")throw new Error("Trade domain commands must be synchronous.");
      const snapshot=this.getRoomVersion(id)!==beforeVersion?this.exportRoomSnapshot(id, { omitDefaultQueue: true }):null;
      return {result,snapshot,events,beforeVersion};
    }finally{
      this.stagedTrade=null;
      this.rooms.set(id,original);
      this.purchases.set(id,ledger);
      if(digest===undefined)this.lastPoolDigest.delete(id);else this.lastPoolDigest.set(id,digest);
      this.invalidatePoolCache(id);
    }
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
    const previousTotal = this.totalBidsByRoom.get(id);
    const previousAi = this.aiNextActionAt.get(id);
    const previousActivity = this.lastActivityAt.get(id);
    const staged: RoomState = {
      ...original,
      currentAuction: original.currentAuction ? { ...original.currentAuction } : original.currentAuction,
      events: [...original.events],
      auctionBidCounts: original.auctionBidCounts ? { ...original.auctionBidCounts } : undefined,
    };
    const events: EngineAuditEvent[] = [];
    this.rooms.set(id, staged);
    const stage: NonNullable<AuctionEngine["stagedBid"]> = { roomId: id, events };
    this.stagedBid = stage;
    try {
      const result = fn();
      if (result && typeof (result as { then?: unknown }).then === "function") throw new Error("Bid commands must be synchronous.");
      const snapshot = this.exportRoomSnapshot(id, { omitDefaultQueue: true });
      if (!stage.delta || !snapshot || snapshot.state.version !== (original.version ?? 0) + 1) throw new Error("Bid did not produce a valid state transition.");
      return { result, beforeVersion: original.version ?? 0, snapshot, state: staged, delta: stage.delta, events, aiNextActionAt: this.aiNextActionAt.get(id) };
    } finally {
      this.stagedBid = null;
      this.rooms.set(id, original);
      if (previousTotal === undefined) this.totalBidsByRoom.delete(id); else this.totalBidsByRoom.set(id, previousTotal);
      if (previousAi === undefined) this.aiNextActionAt.delete(id); else this.aiNextActionAt.set(id, previousAi);
      if (previousActivity === undefined) this.lastActivityAt.delete(id); else this.lastActivityAt.set(id, previousActivity);
    }
  }

  commitPreparedBid<T>(prepared: PreparedBid<T>): void {
    const id = prepared.snapshot.state.roomId;
    if (this.getRoomVersion(id) !== prepared.beforeVersion) throw new Error("Room changed during bid storage confirmation; resynchronization required.");
    this.rooms.set(id, prepared.state);
    this.totalBidsByRoom.set(id, prepared.snapshot.totalBids);
    if (prepared.aiNextActionAt === undefined) this.aiNextActionAt.delete(id);
    else this.aiNextActionAt.set(id, prepared.aiNextActionAt);
    this.touchRoom(id);
    for (const event of prepared.events) this.emit("auditEvent", event);
    this.emit("bidTick", id, prepared.delta);
    this.emit("persist", id, prepared.snapshot, true);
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
    const existed = this.rooms.has(id);
    const original = this.rooms.get(id);
    const beforeVersion = original?.version || 0;
    const prevPurchases = this.purchases.get(id);
    const prevUnsold = this.unsold.get(id);
    const prevTotalBids = this.totalBidsByRoom.get(id);
    const prevQueue = this.queues.get(id);
    const prevAiVal = this.aiValuations.get(id);
    const prevAiNext = this.aiNextActionAt.get(id);
    const prevActivity = this.lastActivityAt.get(id);
    const prevDisconnect = this.lastDisconnectAt.get(id);
    const prevCreated = this.roomCreatedAt.get(id);
    const prevPasscode = this.roomPasscodes.get(id);
    const prevDigest = this.lastPoolDigest.get(id);

    if (existed && original) {
      this.rooms.set(id, structuredClone(original));
      this.purchases.set(id, structuredClone(prevPurchases || []));
      this.unsold.set(id, [...(prevUnsold || [])]);
    }
    const stage: NonNullable<AuctionEngine["stagedGeneral"]> = {
      roomId: id,
      events: [],
      chats: [],
      purchases: [],
      webhooks: [],
      lotDeltas: [],
      presenceDeltas: [],
      shouldPublish: false,
      broadcastUpdate: false,
    };
    this.stagedGeneral = stage;
    try {
      const result = fn();
      if (result && typeof (result as { then?: unknown }).then === "function") {
        throw new Error("Coordinated room commands must be synchronous.");
      }
      const changed = this.getRoomVersion(id) !== beforeVersion;
      const snapshot = changed ? this.exportRoomSnapshot(id, { omitDefaultQueue: true }) : null;
      return {
        roomId: id,
        result,
        beforeVersion,
        snapshot,
        stagedState: this.rooms.get(id),
        stagedPurchases: this.purchases.get(id),
        stagedUnsold: this.unsold.get(id),
        stagedTotalBids: this.totalBidsByRoom.get(id),
        stagedQueue: this.queues.get(id),
        stagedAiValuation: this.aiValuations.get(id),
        stagedAiNextActionAt: this.aiNextActionAt.get(id),
        stagedLastActivityAt: this.lastActivityAt.get(id),
        stagedLastDisconnectAt: this.lastDisconnectAt.get(id),
        stagedRoomCreatedAt: this.roomCreatedAt.get(id),
        stagedPasscodeHash: this.roomPasscodes.get(id),
        stagedPoolDigest: this.lastPoolDigest.get(id),
        events: stage.events,
        chats: stage.chats,
        purchases: stage.purchases,
        webhooks: stage.webhooks,
        bidDelta: stage.bidDelta,
        lotDeltas: stage.lotDeltas,
        presenceDeltas: stage.presenceDeltas,
        shouldPublish: stage.shouldPublish,
        broadcastUpdate: stage.broadcastUpdate,
        createdPersist: stage.createdPersist,
      };
    } finally {
      this.stagedGeneral = null;
      if (existed && original) {
        this.rooms.set(id, original);
        if (prevPurchases === undefined) this.purchases.delete(id); else this.purchases.set(id, prevPurchases);
        if (prevUnsold === undefined) this.unsold.delete(id); else this.unsold.set(id, prevUnsold);
        if (prevTotalBids === undefined) this.totalBidsByRoom.delete(id); else this.totalBidsByRoom.set(id, prevTotalBids);
        if (prevQueue === undefined) this.queues.delete(id); else this.queues.set(id, prevQueue);
        if (prevAiVal === undefined) this.aiValuations.delete(id); else this.aiValuations.set(id, prevAiVal);
        if (prevAiNext === undefined) this.aiNextActionAt.delete(id); else this.aiNextActionAt.set(id, prevAiNext);
        if (prevActivity === undefined) this.lastActivityAt.delete(id); else this.lastActivityAt.set(id, prevActivity);
        if (prevDisconnect === undefined) this.lastDisconnectAt.delete(id); else this.lastDisconnectAt.set(id, prevDisconnect);
        if (prevCreated === undefined) this.roomCreatedAt.delete(id); else this.roomCreatedAt.set(id, prevCreated);
        if (prevPasscode === undefined) this.roomPasscodes.delete(id); else this.roomPasscodes.set(id, prevPasscode);
        if (prevDigest === undefined) this.lastPoolDigest.delete(id); else this.lastPoolDigest.set(id, prevDigest);
      } else {
        this.rooms.delete(id);
        this.queues.delete(id);
        this.purchases.delete(id);
        this.unsold.delete(id);
        this.totalBidsByRoom.delete(id);
        this.aiValuations.delete(id);
        this.aiNextActionAt.delete(id);
        this.lastActivityAt.delete(id);
        this.lastDisconnectAt.delete(id);
        this.roomCreatedAt.delete(id);
        this.roomPasscodes.delete(id);
        this.lastPoolDigest.delete(id);
      }
      this.invalidatePoolCache(id);
    }
  }

  commitPreparedGeneral<T>(prepared: PreparedGeneral<T>, sharedCommitted = false): void {
    const id = prepared.roomId;
    if (this.getRoomVersion(id) !== prepared.beforeVersion) {
      throw new Error("Room changed during storage confirmation; recovery required.");
    }
    if (prepared.stagedState) this.rooms.set(id, prepared.stagedState);
    if (prepared.stagedPurchases !== undefined) this.purchases.set(id, prepared.stagedPurchases);
    if (prepared.stagedUnsold !== undefined) this.unsold.set(id, prepared.stagedUnsold);
    if (prepared.stagedTotalBids !== undefined) this.totalBidsByRoom.set(id, prepared.stagedTotalBids);
    if (prepared.stagedQueue !== undefined) this.queues.set(id, prepared.stagedQueue);
    if (prepared.stagedAiValuation !== undefined) this.aiValuations.set(id, prepared.stagedAiValuation);
    if (prepared.stagedAiNextActionAt !== undefined) this.aiNextActionAt.set(id, prepared.stagedAiNextActionAt);
    if (prepared.stagedLastActivityAt !== undefined) this.lastActivityAt.set(id, prepared.stagedLastActivityAt);
    if (prepared.stagedLastDisconnectAt !== undefined) this.lastDisconnectAt.set(id, prepared.stagedLastDisconnectAt);
    else this.lastDisconnectAt.delete(id);
    if (prepared.stagedRoomCreatedAt !== undefined) this.roomCreatedAt.set(id, prepared.stagedRoomCreatedAt);
    if (prepared.stagedPasscodeHash !== undefined) this.roomPasscodes.set(id, prepared.stagedPasscodeHash);
    if (prepared.stagedPoolDigest !== undefined) this.lastPoolDigest.set(id, prepared.stagedPoolDigest);
    this.invalidatePoolCache(id);

    for (const event of prepared.events) this.emit("auditEvent", event);
    for (const item of prepared.purchases) this.emit("purchase", item.roomId, item.purchase);
    for (const item of prepared.chats) this.emit("chat", item.roomId, item.msg);
    if (prepared.bidDelta) {
      this.emit("bidTick", id, prepared.bidDelta);
    }
    if (prepared.shouldPublish && prepared.broadcastUpdate) {
      this.emit("update", id, this.getState(id));
    } else {
      for (const delta of prepared.lotDeltas) this.emit("lotDelta", id, delta);
      for (const delta of prepared.presenceDeltas) this.emit("presence", id, delta);
    }
    const persistSnap = prepared.snapshot ?? prepared.createdPersist;
    if (persistSnap && (prepared.shouldPublish || prepared.bidDelta || prepared.createdPersist)) {
      this.emit("persist", id, persistSnap, sharedCommitted);
    }
    for (const hook of prepared.webhooks) {
      this.executeWebhook(id, hook.url, hook.event, hook.summary, hook.data);
    }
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
    const state = structuredClone(snapshotData.state);
    const id = state.roomId.toUpperCase();
    const queue = snapshotData.queue ?? buildQueue(this.snapshot.players, state.settings.auctionMode).map((player) => this.enrichPlayer(player));
    if (snapshotData.aiValuation !== undefined) this.aiValuations.set(id, snapshotData.aiValuation);
    if (snapshotData.passcodeHash) this.roomPasscodes.set(id, snapshotData.passcodeHash);
    state.queueLength = state.status === "complete" && snapshotData.queue?.length === 0 ? state.queueLength : queue.length;
    if (isColdRestore) {
      if (state.status === "active" && !state.paused && state.currentAuction) {
        state.currentAuction.deadlineAt = Math.max(Date.now() + 4000, state.currentAuction.deadlineAt || 0);
      } else if (state.status === "ready" && (state.settings.autoAdvanceSeconds || 0) > 0) {
        state.readyAdvanceAt = Date.now() + (state.settings.autoAdvanceSeconds || 3) * 1000;
      }
      if (state.participants) {
        for (const participant of state.participants) participant.connected = false;
      }
    }
    if (!state.transfers) state.transfers = [];
    if (!state.swaps) state.swaps = [];
    this.rooms.set(id, state);
    this.queues.set(id, queue);
    this.purchases.set(id, structuredClone(snapshotData.purchases || []));
    this.unsold.set(id, [...(snapshotData.unsoldIndices || [])]);
    this.totalBidsByRoom.set(id, snapshotData.totalBids || 0);
    if (!this.roomCreatedAt.has(id)) this.roomCreatedAt.set(id, Date.now());
    this.invalidatePoolCache(id);
    this.touchRoom(id);
  }

  /** Replays trailing append-only audit events whose version is newer than the loaded room snapshot. */
  replayRecoveryEvents(
    roomId: string,
    events: Array<{ version: number; event_type: string; payload_json: Record<string, unknown>; snapshot_json?: PersistedRoomSnapshot | null }>,
  ): boolean {
    const state = this.rooms.get(roomId.trim().toUpperCase());
    if (!state || !events.length) return false;
    let recovered = false;
    let curVersion = state.version || 0;

    for (const ev of events) {
      if (ev.version <= curVersion) continue;
      if (ev.snapshot_json?.state && (ev.snapshot_json.state.version ?? 0) > curVersion) {
        this.applySnapshotInternal(ev.snapshot_json, true);
        curVersion = ev.snapshot_json.state.version ?? ev.version;
        recovered = true;
        continue;
      }
      const latestState = this.rooms.get(state.roomId)!;
      if (ev.event_type === "BID_PLACED" && latestState.status === "active" && latestState.currentAuction) {
        const p = ev.payload_json;
        const playerId = String(p.playerId || "");
        const teamCode = String(p.teamCode || "");
        const amountLakh = Number(p.currentBidLakh || 0);
        if (playerId === latestState.currentAuction.player.id && amountLakh > 0 && teamCode) {
          latestState.currentAuction.currentBidLakh = amountLakh;
          latestState.currentAuction.highestTeamCode = teamCode;
          if(latestState.auctionBidCounts)latestState.auctionBidCounts[teamCode]=(latestState.auctionBidCounts[teamCode]||0)+1;
          latestState.currentAuction.bidCount = Number(p.bidCount || latestState.currentAuction.bidCount + 1);
          latestState.currentAuction.nextBidLakh = Number(p.nextBidLakh || computeNextBidLakh(latestState.currentAuction, latestState.settings));
          latestState.currentAuction.deadlineAt = Math.max(Date.now() + 4000, Number(p.deadlineAt || 0));
          this.totalBidsByRoom.set(latestState.roomId, (this.totalBidsByRoom.get(latestState.roomId) || 0) + 1);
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
        curVersion = ev.version;
        recovered = true;
      }
    }
    if (recovered) this.invalidatePoolCache(state.roomId);
    return recovered;
  }

  getSeatId(rawParticipantId?: string | null): string | null {
    const clean = rawParticipantId?.trim();
    if (!clean) return null;
    if (clean === "system" || clean.startsWith("seat_")) return clean;
    const digest = createHash("sha256").update(`${this.seatSalt}:${clean}`).digest("hex").slice(0, 16);
    return `seat_${digest}`;
  }

  private assertHost(state: RoomState, participantId: AuctionActor, message = "Only the room host can perform this action."): void {
    if (participantId === SYSTEM_ACTOR) return;
    const clean = typeof participantId === "string" ? participantId.trim() : "";
    if (!state.hostParticipantId || !clean || clean !== state.hostParticipantId) {
      throw new Error(message);
    }
  }

  private sanitizePublicState(state: RoomState, viewerParticipantId?: string): RoomState {
    const seats = new Map<string, string | null>();
    const seat = (id: string) => {
      if (!seats.has(id)) seats.set(id, this.getSeatId(id));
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
      settings,
      currentAuction: state.currentAuction ? { ...state.currentAuction } : null,
      teams,
      participants,
      chat,
      transfers,
      swaps,
      stats: this.buildRoomStats(state),
      hostParticipantId: state.hostParticipantId ? seat(state.hostParticipantId) : null,
      ...(viewerParticipantId?.trim() ? { viewerSeatId: seat(viewerParticipantId) } : {}),
    };
  }

  getState(roomId: string, viewerParticipantId?: string): RoomState {
    const state = this.rooms.get(roomId.toUpperCase());
    if (!state) throw new Error("Room not found.");
    return this.sanitizePublicState(state, viewerParticipantId);
  }

  /** Re-syncs player primary portraits across all active rooms after admin image selection or upload. */
  refreshPlayerImage(playerId?: string): void {
    if (!this.resolveImage) return;
    for (const [roomId, state] of this.rooms.entries()) {
      const changed = syncRoomPlayerImages(
        state,
        this.queues.get(roomId),
        this.purchases.get(roomId),
        this.resolveImage,
        playerId,
      );
      if (changed) {
        this.publish(roomId, true);
      }
    }
  }

  /** Pushes newly created or edited canonical players across active auction rooms immediately. */
  syncUpsertedPlayer(player: Player, isNew = false): void {
    for (const [roomId, state] of this.rooms.entries()) {
      const changed = syncRoomPlayerData(
        state,
        this.queues.get(roomId),
        this.purchases.get(roomId),
        player,
        isNew,
        this.resolveImage,
      );
      if (changed) {
        this.customQueueRooms.add(roomId);
        this.publish(roomId, true);
      }
    }
  }

  addExpansionTeam(
    roomId: string,
    payload: { code: string; name: string; color?: string; participantId: AuctionActor },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    this.assertHost(state, payload.participantId);
    if (state.status !== "waiting") throw new Error("Expansion teams can only be added before the auction starts.");
    if (state.teams.length >= MAX_TEAMS_PER_ROOM) {
      throw new Error(`Maximum of ${MAX_TEAMS_PER_ROOM} teams per room reached.`);
    }
    const cleanCode = payload.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    const cleanName = payload.name.trim().replace(/\s+/g, " ");
    if (cleanCode.length < 2 || cleanCode.length > 5) throw new Error("Team code must be 2–5 letters or numbers.");
    if (cleanName.length < 2 || cleanName.length > 32) throw new Error("Team name must be 2–32 characters.");
    if (state.teams.some((t) => t.code === cleanCode)) throw new Error(`Team code ${cleanCode} already exists in this room.`);
    if (state.teams.some((t) => t.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`Team name "${cleanName}" already exists in this room.`);
    }

    const extraIndex = Math.max(0, state.teams.length - DEFAULT_TEAMS.length);
    state.teams.push({
      code: cleanCode,
      name: cleanName,
      color: payload.color || EXPANSION_COLORS[extraIndex % EXPANSION_COLORS.length],
      purseLakh: state.settings.startingPurseLakh,
      spentLakh: 0,
      tradeNetLakh: 0,
      squad: [],
      maxSquadSize: state.settings.maxSquadSize,
      maxOverseasPlayers: state.settings.maxOverseasPlayers,
      ownerName: null,
      ownerParticipantId: null,
      isAiControlled: Boolean(state.settings.aiBotsEnabled),
    });
    this.addEvent(id, "TEAM_ADDED", `Expansion franchise ${cleanName} (${cleanCode}) joined the auction pool.`, {
      teamCode: cleanCode,
    });
    this.publish(id);
    this.emitAudit(id, "TEAM_ADDED", typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { code: cleanCode, name: cleanName }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  joinRoom(
    roomId: string,
    payload: { participantId: string; managerName: string; teamCode: string; connected?: boolean },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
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

    // Release any previous team held by this participant
    for (const team of state.teams) {
      if (team.ownerParticipantId === participantId && team.code !== teamCode) {
        invalidateTeamTrades(state,team.code);
        team.ownerName = null;
        team.ownerParticipantId = null;
        team.isAiControlled = Boolean(state.settings.aiBotsEnabled);
      }
    }

    targetTeam.ownerName = managerName;
    targetTeam.ownerParticipantId = participantId;
    targetTeam.isAiControlled = false;

    const existing = participants.find((item) => item.id === participantId);
    // Mid-game joiner fairness: when a new manager claims an untouched team after the auction
    // has already progressed, calibrate their purse to the average remaining purse of active teams.
    let calibratedPurseNote = "";
    if (!existing && state.status !== "waiting" && targetTeam.spentLakh === 0 && targetTeam.squad.length === 0) {
      const activePeers = state.teams.filter(
        (t) => t.code !== targetTeam.code && (t.ownerParticipantId || t.spentLakh > 0 || t.squad.length > 0),
      );
      if (activePeers.some((t) => t.spentLakh > 0 || t.squad.length > 0)) {
        const avgRemaining = activePeers.reduce((sum, t) => sum + t.purseLakh, 0) / activePeers.length;
        const fairPurse = Math.min(targetTeam.purseLakh, Math.max(200, Math.round(avgRemaining / 5) * 5));
        if (fairPurse < targetTeam.purseLakh) {
          targetTeam.purseLakh = fairPurse;
          calibratedPurseNote = ` Starting purse calibrated to ₹${(fairPurse / 100).toFixed(2)} Cr (room average).`;
        }
      }
    }
    if (existing) {
      existing.name = managerName;
      existing.teamCode = teamCode;
      existing.connected = existing.connected || payload.connected !== false;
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
      });
    }

    this.addEvent(id, "TEAM_SELECTED", `${managerName} selected ${targetTeam.name} (${targetTeam.code}).${calibratedPurseNote}`, {
      teamCode: targetTeam.code,
    });
    this.publish(id);
    this.emitAudit(id, "PARTICIPANT_JOINED", this.getSeatId(participantId), { managerName, teamCode: targetTeam.code }, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  /** Revokes a participant's session (either self sign-out or host kick) and transfers host if needed. */
  revokeParticipant(
    roomId: string,
    opts: { targetSeatId?: string; actorParticipantId: AuctionActor; selfSignOut?: boolean },
  ): { revokedRawParticipantId: string; revokedSeatId: string; state: RoomState } {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const participants = state.participants || (state.participants = []);
    let targetIndex = -1;

    if (opts.selfSignOut) {
      const actor = typeof opts.actorParticipantId === "string" ? opts.actorParticipantId.trim() : "";
      if (!actor) throw new Error("Join the room before signing out.");
      targetIndex = participants.findIndex((p) => p.id === actor);
      if (targetIndex < 0) throw new Error("Active room session not found.");
    } else {
      this.assertHost(state, opts.actorParticipantId, "Only the room host can revoke participant sessions.");
      const targetSeat = (opts.targetSeatId || "").trim();
      if (!targetSeat) throw new Error("Specify a participant seat to revoke.");
      targetIndex = participants.findIndex((p) => this.getSeatId(p.id) === targetSeat);
      if (targetIndex < 0) throw new Error("Participant seat not found.");
      if (typeof opts.actorParticipantId === "string" && participants[targetIndex].id === opts.actorParticipantId.trim()) {
        throw new Error("Use Sign Out to revoke your own session.");
      }
    }

    const target = participants[targetIndex];
    const revokedRawParticipantId = target.id;
    const revokedSeatId = this.getSeatId(target.id) || target.id;
    const wasHost = state.hostParticipantId === target.id || target.isHost;

    for (const team of state.teams) {
      if (team.ownerParticipantId === target.id) {
        invalidateTeamTrades(state,team.code);
        team.ownerParticipantId = null;
        if (state.status === "waiting") {
          team.ownerName = null;
          team.isAiControlled = Boolean(state.settings.aiBotsEnabled);
        }
      }
    }

    if (state.status === "waiting") {
      participants.splice(targetIndex, 1);
    } else {
      target.connected = false;
      target.isHost = false;
    }

    if (wasHost) {
      const remainingHost = participants.find((p) => p.id !== revokedRawParticipantId && p.connected) || participants.find((p) => p.id !== revokedRawParticipantId) || null;
      state.hostParticipantId = remainingHost ? remainingHost.id : null;
      for (const p of participants) p.isHost = Boolean(remainingHost && p.id === remainingHost.id);
      if (remainingHost) {
        this.addSystemChat(id, `${target.name} session ended. Host transferred to ${remainingHost.name}.`);
      }
    }

    this.addSystemChat(id, opts.selfSignOut ? `${target.name} signed out of ${target.teamCode}.` : `Host revoked ${target.name}'s session.`);
    this.publish(id);
    const actorSeat = typeof opts.actorParticipantId === "string" ? this.getSeatId(opts.actorParticipantId) : "system";
    this.emitAudit(id, "PARTICIPANT_REVOKED", actorSeat, { revokedSeatId, selfSignOut: Boolean(opts.selfSignOut) }, true);
    return {
      revokedRawParticipantId,
      revokedSeatId,
      state: this.getState(id, opts.selfSignOut ? undefined : (typeof opts.actorParticipantId === "string" ? opts.actorParticipantId : undefined)),
    };
  }

  setParticipantConnection(roomId: string, participantId: string, connected: boolean): void {
    const state = this.rooms.get(roomId.toUpperCase());
    if (state?.status==="complete") return;
    if (!state || !state.participants) return;
    const participant = state.participants.find((item) => item.id === participantId);
    if (!participant || participant.connected === connected) return;

    participant.connected = connected;
    if (connected) {
      this.lastDisconnectAt.delete(state.roomId);
      this.touchRoom(state.roomId);
    } else if (state.participants.every((item) => !item.connected)) {
      this.lastDisconnectAt.set(state.roomId, Date.now());
    }
    if (!connected && state.hostParticipantId === participantId) {
      const nextHost = state.participants.find((item) => item.id !== participantId && item.connected);
      if (nextHost) {
        participant.isHost = false;
        nextHost.isHost = true;
        state.hostParticipantId = nextHost.id;
        this.addSystemChat(state.roomId, `Auto (host away) changed host to ${nextHost.name}`);
      }
    } else if (connected && !state.hostParticipantId) {
      for (const p of state.participants) p.isHost = false;
      participant.isHost = true;
      state.hostParticipantId = participant.id;
    }
    this.publishPresenceDelta(state.roomId);
  }

  postChat(roomId: string, participantId: string, message: string): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    if(state.status==="complete")throw new Error("Completed auction is read-only.");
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
    const publicMsg: ChatMessage = {
      ...msg,
      senderId: this.getSeatId(msg.senderId) || msg.senderId,
    };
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
    state.currentPlayerIndex = 0;
    this.openCurrentPlayer(state);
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
    state.pausedRemainingMs = Math.max(1000, state.currentAuction.deadlineAt - Date.now());
    this.addEvent(id, "AUCTION_PAUSED", "Host paused the auction timer.");
    this.publishLotDelta(id);
    this.emitAudit(id, "AUCTION_PAUSED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", {}, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  resume(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    this.assertHost(state, participantId);
    if (state.status !== "active" || !state.currentAuction || !state.paused) {
      throw new Error("Auction is not paused.");
    }
    state.paused = false;
    state.currentAuction.deadlineAt = Date.now() + (state.pausedRemainingMs || state.settings.bidTimerSeconds * 1000);
    state.pausedRemainingMs = null;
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
    const nextSec = Math.round(Number(payload.bidTimerSeconds));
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
    this.addEvent(id, "SETTINGS_UPDATED", `⏱️ Host updated bid timer to ${nextSec}s.`);
    this.publishLotDelta(id, { bidTimerSeconds: nextSec });
    this.emitAudit(id, "SETTINGS_UPDATED", typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { bidTimerSeconds: nextSec }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  setPlayingXI(roomId: string, teamCode: string, playerIds: string[], actor: string): RoomState {
    const state=this.requireRoom(roomId);
    if (state.status==="complete") throw new Error("Completed auction is read-only.");
    const team=state.teams.find(t=>t.code===teamCode.toUpperCase());
    if (!actor || !team || team.ownerParticipantId!==actor) throw new Error("Only the franchise manager can save its lineup.");
    if (playerIds.length>11 || new Set(playerIds).size!==playerIds.length) throw new Error("Invalid lineup size or duplicate player.");
    const selected=playerIds.map(id=>team.squad.find(p=>p.playerId===id));
    if (selected.some(p=>!p) || selected.filter(p=>p?.isOverseas).length>Math.min(4,team.maxOverseasPlayers)) throw new Error("Invalid squad membership or overseas limit.");
    team.playingXI=[...playerIds];
    this.publish(state.roomId);
    this.emitAudit(state.roomId,"LINEUP_SAVED",this.getSeatId(actor),{teamCode:team.code,playerIds},true);
    return this.getState(state.roomId,actor);
  }

  endAuction(roomId: string, participantId: AuctionActor): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    this.assertHost(state, participantId);
    if (state.status === "complete") return this.getState(id, typeof participantId === "string" ? participantId : undefined);
    if (state.status === "active" && state.currentAuction?.status === "active") {
      this.finalizeCurrent(id, false);
    }
    state.status = "complete";
    state.paused = false;
    state.pausedRemainingMs = null;
    state.readyAdvanceAt = null;
    state.currentAuction = null;
    for (const listing of state.transfers || []) {
      if (listing.status === "open") {
        listing.status = "cancelled";
        delete listing.agreement;
        listing.updatedAt = new Date().toISOString();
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
        swap.resolutionReason="Auction completed.";
        swap.revision=randomUUID();
        swap.updatedAt = new Date().toISOString();
      }
    }
    state.leaderboard = rankFranchises(state.teams, state.settings.startingPurseLakh);
    this.addEvent(id, "AUCTION_COMPLETED", "Auction ended! Final franchise rankings are ready.");
    this.publish(id);
    this.emitAudit(id, "AUCTION_COMPLETED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", { soldCount: this.purchases.get(id)?.length || 0 }, true);
    this.dispatchWebhook(state, "AUCTION_COMPLETED", {
      roomId: id,
      leaderboard: state.leaderboard.slice(0, 3).map((e) => ({ rank: e.rank, teamCode: e.teamCode, ownerName: e.ownerName, totalScore: e.totalScore })),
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
    const auction = state.currentAuction;
    if (state.status !== "active" || !auction || auction.status !== "active") {
      throw new Error("There is no active player to bid on.");
    }
    if (state.paused) throw new Error("The auction is currently paused by the host.");
    if (Date.now() >= auction.deadlineAt) {
      if (!this.stagedBid) this.finalizeCurrent(id);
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
    if(state.auctionBidCounts)state.auctionBidCounts[team.code]=(state.auctionBidCounts[team.code]||0)+1;
    this.totalBidsByRoom.set(id, (this.totalBidsByRoom.get(id) || 0) + 1);
    auction.nextBidLakh = computeNextBidLakh(auction, state.settings);
    auction.deadlineAt = Date.now() + state.settings.bidTimerSeconds * 1000;

    if (state.settings.aiBotsEnabled) {
      this.aiNextActionAt.set(id, Date.now() + 1100 + Math.floor(Math.random() * 1400));
    }

    this.addEvent(
      id,
      "BID_PLACED",
      `${team.code} bid ₹${(nextBid / 100).toFixed(2)} Cr for ${auction.player.name}.`,
      { teamCode: team.code, playerName: auction.player.name, priceLakh: nextBid },
    );
    this.publishBidDelta(id);
    this.emitAudit(
      id,
      "BID_PLACED",
      typeof participantId === "string" ? this.getSeatId(participantId) : "system",
      {
        teamCode: team.code,
        playerId: auction.player.id,
        playerName: auction.player.name,
        currentBidLakh: nextBid,
        nextBidLakh: auction.nextBidLakh,
        bidCount: auction.bidCount,
        deadlineAt: auction.deadlineAt,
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
    this.addEvent(id, "PLAYER_ANNOUNCED", `${state.currentAuction!.player.name} is up for auction.`);
    this.publishLotDelta(id, { includeUpcoming: true });
    this.emitAudit(id, "PLAYER_ANNOUNCED", typeof participantId === "string" ? this.getSeatId(participantId) : "system", { playerId: state.currentAuction!.player.id, playerName: state.currentAuction!.player.name, currentPlayerIndex: nextIndex }, true);
    return this.getState(id, typeof participantId === "string" ? participantId : undefined);
  }

  needsTick(roomId:string,now=Date.now()):boolean {
    const s=this.rooms.get(roomId.toUpperCase());
    return Boolean(s&&((s.status==="active"&&!s.paused&&s.currentAuction&&(now>=s.currentAuction.deadlineAt||s.settings.aiBotsEnabled))||(s.status==="ready"&&s.readyAdvanceAt&&now>=s.readyAdvanceAt)));
  }
  tickRoom(roomId: string, now = Date.now()): void {
    const state = this.rooms.get(roomId.toUpperCase());
    if (!state) return;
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

  /** Lists a signed squad player on the room's open market at the owner's favorable asking price. */
  listPlayerForTrade(
    roomId: string,
    payload: {
      sellerTeamCode: string;
      playerId: string;
      askingPriceLakh: number;
      allowNegotiation?: boolean;
      note?: string;
      participantId: AuctionActor;
    },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const ev = createTransferListing(state, payload, this.resolveImage);
    this.addEvent(id, ev.type, ev.message, { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh });
    this.publish(id);
    this.emitAudit(id, ev.type, typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  /** Lets the selling franchise edit asking price, negotiation toggle, or note live. */
  updateTradeListingPrice(
    roomId: string,
    payload: {
      listingId: string;
      sellerTeamCode: string;
      expectedRevision?:string;
      askingPriceLakh: number;
      allowNegotiation?: boolean;
      note?: string;
      participantId: AuctionActor;
    },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const ev = updateTransferListingPrice(state, payload);
    this.addEvent(id, ev.type, ev.message, { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh });
    this.publish(id);
    this.emitAudit(id, ev.type, typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  cancelTradeListing(
    roomId: string,
    payload: { listingId: string; sellerTeamCode: string; participantId: AuctionActor; expectedRevision?:string },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const ev = cancelTransferListing(state, payload);
    this.addEvent(id, ev.type, ev.message, { teamCode: ev.teamCode, playerName: ev.playerName });
    this.publish(id);
    this.emitAudit(id, ev.type, typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { teamCode: ev.teamCode, playerName: ev.playerName }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  buyTradeListingDirect(
    roomId: string,
    payload: { listingId: string; buyerTeamCode: string; participantId: AuctionActor; expectedPriceLakh?:number; expectedRevision?:string },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const ev = buyTransferListingDirect(state, this.purchases.get(id) || [], payload);
    this.addEvent(id, ev.type, ev.message, { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh });
    this.publish(id);
    this.emitAudit(id, ev.type, typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  submitTradeOffer(
    roomId: string,
    payload: {
      listingId: string;
      buyerTeamCode: string;
      expectedRevision?:string;
      expectedOfferRevision?:string;
      offerPriceLakh: number;
      note?: string;
      participantId: AuctionActor;
    },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const ev = submitTransferOffer(state, payload);
    this.addEvent(id, ev.type, ev.message, { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh });
    this.publish(id);
    this.emitAudit(id, ev.type, typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  respondToTradeOffer(
    roomId: string,
    payload: {
      listingId: string;
      offerId: string;
      actorTeamCode: string;
      action: "accept" | "counter" | "reject" | "withdraw" | "accept_counter" | "confirm" | "cancel_agreement";
      expectedPriceLakh?:number;
      expectedRevision?:string;
      counterPriceLakh?: number;
      participantId: AuctionActor;
    },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const ev = respondToTransferOffer(state, this.purchases.get(id) || [], payload);
    if(ev.noop)return this.getState(id,typeof payload.participantId==="string"?payload.participantId:undefined);
    this.addEvent(id, ev.type, ev.message, { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh });
    this.publish(id,ev.type==="TRADE_COMPLETED"||ev.type==="SWAP_ACCEPTED");
    this.emitAudit(id, ev.type, typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  proposeSwap(
    roomId: string,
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
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const ev = proposePlayerSwap(state, payload);
    this.addEvent(id, ev.type, ev.message, { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh });
    this.publish(id);
    this.emitAudit(id, ev.type, typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  respondToSwap(
    roomId: string,
    payload: {
      swapId: string;
      actorTeamCode: string;
      action: "accept" | "reject" | "cancel";
      expectedRevision?: string;
      participantId?: AuctionActor;
    },
  ): RoomState {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const ev = respondToPlayerSwap(state, this.purchases.get(id) || [], payload);
    if(ev.noop)return this.getState(id,typeof payload.participantId==="string"?payload.participantId:undefined);
    this.addEvent(id, ev.type, ev.message, { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh });
    this.publish(id,ev.type==="TRADE_COMPLETED"||ev.type==="SWAP_ACCEPTED");
    this.emitAudit(id, ev.type, typeof payload.participantId === "string" ? this.getSeatId(payload.participantId) : "system", { teamCode: ev.teamCode, playerName: ev.playerName, priceLakh: ev.priceLakh }, true);
    return this.getState(id, typeof payload.participantId === "string" ? payload.participantId : undefined);
  }

  isTestRoom(roomId:string):boolean{return roomId==="TEST"||Boolean(this.rooms.get(roomId.toUpperCase())?.settings.isTestRoom);}

  getPool(
    roomId: string,
    opts: PoolQueryOptions = {},
  ): RoomPoolResponse {
    const state = this.requireRoom(roomId);
    const id = state.roomId;
    const status = String(opts.status || "pending").toLowerCase();
    const category = String(opts.category || "all").toLowerCase();
    const query = String(opts.q || "").trim().toLowerCase().slice(0, 100);
    const sortBy = String(opts.sortBy || "order").toLowerCase();
    const offset = Math.max(0, Math.min(10000, Math.trunc(Number(opts.offset) || 0)));
    const limit = Math.min(24, Math.max(1, Math.trunc(Number(opts.limit) || 24)));
    const version = state.poolVersion || 1;
    const ids=opts.ids===undefined?undefined:[...new Set(opts.ids.slice(0,100))].sort();
    const set=String(opts.set??"").slice(0,120),origin=String(opts.origin??"all"),capped=String(opts.capped??"all").toLowerCase();
    const cacheKey = `${id}:${JSON.stringify([status,category,query,sortBy,offset,limit,set,origin,capped,ids])}`;
    const cached = this.poolResponseCache.get(cacheKey);
    if (cached && cached.version === version) {this.poolResponseCache.delete(cacheKey);this.poolResponseCache.set(cacheKey,cached);return cached.data;}

    const response = queryRoomPool(
      state,
      this.queues.get(id) || [],
      this.purchases.get(id) || [],
      this.unsold.get(id) || [],
      { ...opts, q: query, sortBy, offset, limit,set,origin,capped,ids },
    );
    if (this.poolResponseCache.size >= 120) {
      const first = this.poolResponseCache.keys().next().value;
      if (first !== undefined) this.poolResponseCache.delete(first);
    }
    this.poolResponseCache.set(cacheKey, { version, data: response });
    return response;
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
    const rawPlayer = queue[state.currentPlayerIndex];
    if (!rawPlayer) {
      this.endAuction(state.roomId, SYSTEM_ACTOR);
      return;
    }
    const player = this.enrichPlayer(rawPlayer);
    state.upcomingPlayers = queue.slice(state.currentPlayerIndex + 1, state.currentPlayerIndex + 9).map((p) => this.enrichPlayer(p));
    const auction: CurrentAuction = {
      player,
      status: "active",
      currentBidLakh: player.basePrice,
      highestTeamCode: null,
      bidCount: 0,
      deadlineAt: Date.now() + state.settings.bidTimerSeconds * 1000,
    };
    auction.nextBidLakh = computeNextBidLakh(auction, state.settings);
    state.currentAuction = auction;

    if (state.settings.aiBotsEnabled) {
      const capMultiplier = player.isCapped ? 3.8 : 2.1;
      const marqueeBoost = player.set.toLowerCase().includes("marquee") ? 2.0 : 1.0;
      const randomFactor = 0.75 + Math.random() * 1.1;
      this.aiValuations.set(state.roomId, Math.round(player.basePrice * capMultiplier * marqueeBoost * randomFactor));
      this.aiNextActionAt.set(state.roomId, Date.now() + 1400 + Math.floor(Math.random() * 1800));
    }
  }

  private maybePlaceAiBid(state: RoomState, now: number): void {
    const auction = state.currentAuction;
    if (!auction || auction.status !== "active") return;
    const due = this.aiNextActionAt.get(state.roomId) || 0;
    if (now < due) return;

    const maxValuation = this.aiValuations.get(state.roomId) || auction.player.basePrice;
    const chosen = pickEligibleAiTeam(state, auction, maxValuation, state.settings);
    if (!chosen) {
      this.aiNextActionAt.set(state.roomId, now + 60000);
      return;
    }

    try { this.bidRealtime(state.roomId, chosen.code, SYSTEM_ACTOR); }
    catch { this.aiNextActionAt.set(state.roomId, now + 2000); }
  }

  private finalizeCurrent(roomId: string, scheduleAutoAdvance = true): void {
    const state = this.requireRoom(roomId);
    const auction = state.currentAuction;
    if (!auction || auction.status !== "active") return;
    const queue = this.queues.get(state.roomId) || [];
    const nextUp = queue[state.currentPlayerIndex + 1];
    const nextNote = nextUp
      ? ` Next up: ${nextUp.name} (${nextUp.specialization || nextUp.role} · Base ₹${(nextUp.basePrice / 100).toFixed(2)} Cr).`
      : " Final lot complete.";

    let soldPurchase: LotStateDelta["soldPurchase"];
    if (auction.highestTeamCode) {
      const team = state.teams.find((item) => item.code === auction.highestTeamCode)!;
      const p = auction.player;
      const priceLakh = auction.currentBidLakh;
      const purchase: Purchase = {
        playerIndex: p.auctionIndex,
        playerId: p.id,
        playerName: p.name,
        teamName: team.name,
        teamCode: team.code,
        managerLabel: team.ownerName || undefined,
        role: p.role,
        priceLakh,
        auctionPriceLakh:priceLakh,
        auctionTeamCode:team.code,
        priceCrore: priceLakh / 100,
        basePriceLakh: p.basePrice,
        basePriceCrore: p.basePrice / 100,
        bidCount: auction.bidCount,
        country: p.country,
        isOverseas: p.isOverseas,
        isCapped: p.isCapped,
        auctionSet: p.set,
        previousTeam: p.previousTeam,
        specialization: p.specialization,
        bowlingCategory: p.bowlingCategory,
        battingStyle: p.battingStyle,
        bowlingStyle: p.bowlingStyle,
        primaryImage: this.resolveImage?.(p.id, p.name) ?? p.primaryImage ?? null,
      };
      team.purseLakh -= priceLakh;
      team.spentLakh += priceLakh;
      team.squad.push(purchase);
      soldPurchase = {
        teamCode: team.code,
        purseLakh: team.purseLakh,
        spentLakh: team.spentLakh,
        purchase: { ...purchase },
      };
      this.purchases.get(roomId)!.push(purchase);
      if (this.stagedGeneral?.roomId === roomId) {
        this.stagedGeneral.purchases.push({ roomId, purchase });
      } else {
        this.emit("purchase", roomId, purchase);
      }
      auction.status = "sold";
      state.lastLot = {
        playerName: p.name,
        teamCode: team.code,
        priceLakh,
        status: "sold",
        loScore: p.lastLoScore,
      };
      this.addEvent(
        roomId,
        "PLAYER_SOLD",
        `${p.name} sold to ${team.code} for ₹${(priceLakh / 100).toFixed(2)} Cr.${nextNote}`,
        { teamCode: team.code, playerName: p.name, priceLakh },
      );
      this.dispatchWebhook(state, "PLAYER_SOLD", {
        roomId,
        playerName: p.name,
        teamCode: team.code,
        ownerName: team.ownerName || null,
        priceCrore: priceLakh / 100,
      });
    } else {
      auction.status = "unsold";
      state.lastLot = {
        playerName: auction.player.name,
        teamCode: null,
        priceLakh: 0,
        status: "unsold",
        loScore: auction.player.lastLoScore,
      };
      this.unsold.get(roomId)!.push(auction.player.auctionIndex);
      this.addEvent(roomId, "PLAYER_UNSOLD", `${auction.player.name} went unsold.${nextNote}`, {
        playerName: auction.player.name,
      });
    }
    state.status = "ready";
    const autoSec = state.settings.autoAdvanceSeconds || 0;
    state.readyAdvanceAt = scheduleAutoAdvance && autoSec > 0 ? Date.now() + autoSec * 1000 : null;
    this.publishLotDelta(roomId, { soldPurchase });
    this.emitAudit(
      roomId,
      auction.highestTeamCode ? "PLAYER_SOLD" : "PLAYER_UNSOLD",
      "system",
      {
        playerId: auction.player.id,
        playerName: auction.player.name,
        teamCode: auction.highestTeamCode,
        priceLakh: auction.highestTeamCode ? auction.currentBidLakh : 0,
      },
      true,
    );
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
    // Attach full checkpoint snapshots only on lifecycle boundaries or every 25th version
    // to prevent redundant 150 KB+ catalog copies from bloating audit logs.
    const isMilestoneSnapshot =
      eventType === "ROOM_CREATED" ||
      eventType === "AUCTION_STARTED" ||
      eventType === "AUCTION_COMPLETED" ||
      eventType === "PARTICIPANT_JOINED" ||
      eventType === "PARTICIPANT_REVOKED" ||
      eventType.startsWith("TRADE_") || eventType.startsWith("SWAP_") ||
      (state.version || 0) % 100 === 0;
    const attachSnapshot = includeSnapshot && isMilestoneSnapshot;
    const event: EngineAuditEvent = {
      roomId: state.roomId,
      version: state.version || 1,
      eventType,
      actorSeat,
      payload,
      ...(attachSnapshot ? { snapshot: this.exportRoomSnapshot(state.roomId, { omitDefaultQueue: true }) ?? undefined } : {}),
    };
    if(this.stagedTrade?.roomId===state.roomId)this.stagedTrade.events.push(event);
    else if(this.stagedBid?.roomId===state.roomId)this.stagedBid.events.push(event);
    else if(this.stagedGeneral?.roomId===state.roomId)this.stagedGeneral.events.push(event);
    else this.emit("auditEvent", event);
  }

  private addEvent(
    roomId: string,
    type: string,
    message: string,
    extra: Partial<Pick<AuctionEvent, "teamCode" | "playerName" | "priceLakh">> = {},
  ): void {
    const state = this.requireRoom(roomId);
    state.events.unshift({ id: randomUUID(), type, message, ...extra, managerName:extra.teamCode?state.teams.find(t=>t.code===extra.teamCode)?.ownerName??undefined:undefined, at: new Date().toISOString() });
    state.events = state.events.slice(0, 40);
  }

  private addSystemChat(roomId: string, message: string): void {
    const state = this.requireRoom(roomId);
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
    if (this.stagedGeneral?.roomId === state.roomId) {
      this.stagedGeneral.chats.push({ roomId: state.roomId, msg });
    } else {
      this.emit("chat", state.roomId, msg);
    }
  }

  private dispatchWebhook(state: RoomState, event: string, data: Record<string, unknown>): void {
    const url = state.settings.webhookUrl;
    if (!url || !isAllowedWebhookDestination(url) || this.webhookInFlight >= 8) return;
    const summary = event === "PLAYER_SOLD"
      ? `🔨 SOLD: ${data.playerName} → ${data.teamCode} for ₹${Number(data.priceCrore || 0).toFixed(2)} Cr`
      : `🏆 Auction Completed in Room ${state.roomId}`;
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

  private publishBidDelta(roomId: string): void {
    const state = this.requireRoom(roomId);
    const auction = state.currentAuction;
    if (!auction) {
      this.publish(roomId);
      return;
    }
    state.version = (state.version || 0) + 1;
    const delta: BidTickDelta = {
      roomId: state.roomId,
      version: state.version,
      serverNow: Date.now(),
      currentBidLakh: auction.currentBidLakh,
      nextBidLakh: auction.nextBidLakh ?? computeNextBidLakh(auction, state.settings),
      highestTeamCode: auction.highestTeamCode,
      bidCount: auction.bidCount,
      deadlineAt: auction.deadlineAt,
      totalBids: this.totalBidsByRoom.get(state.roomId) || 0,
      topEvent: state.events[0],
      auctionBidCounts:state.auctionBidCounts?{...state.auctionBidCounts}:undefined,
    };
    this.touchRoom(state.roomId);
    if (this.stagedBid?.roomId === state.roomId) { this.stagedBid.delta = delta; return; }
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
    const delta: LotStateDelta = {
      roomId: state.roomId,
      version: state.version!,
      poolVersion: state.poolVersion || 1,
      serverNow: Date.now(),
      status: state.status,
      paused: Boolean(state.paused),
      pausedRemainingMs: state.pausedRemainingMs ?? null,
      readyAdvanceAt: state.readyAdvanceAt ?? null,
      currentPlayerIndex: state.currentPlayerIndex,
      currentAuction: state.currentAuction ? { ...state.currentAuction } : null,
      lastLot: state.lastLot ?? null,
      ...(opts?.includeUpcoming && state.upcomingPlayers ? { upcomingPlayers: [...state.upcomingPlayers] } : {}),
      ...(opts?.bidTimerSeconds !== undefined ? { bidTimerSeconds: opts.bidTimerSeconds } : {}),
      ...(opts?.soldPurchase ? { soldPurchase: opts.soldPurchase } : {}),
      topEvent: state.events[0],
      stats: this.buildRoomStats(state),
    };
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
    const delta: PresenceDelta = {
      roomId: state.roomId,
      version: state.version!,
      serverNow: Date.now(),
      participants: (state.participants || []).map((p) => ({ ...p, id: this.getSeatId(p.id) || p.id })),
      hostParticipantId: state.hostParticipantId ? this.getSeatId(state.hostParticipantId) : null,
    };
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
