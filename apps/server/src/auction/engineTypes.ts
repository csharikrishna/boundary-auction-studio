import type {
  BidTickDelta,
  ChatMessage,
  LotStateDelta,
  Player,
  PresenceDelta,
  Purchase,
  RoomState,
} from "../types.js";

export const IDLE_ROOM_TTL_MS = 10 * 60 * 1000;
export const EMPTY_AI_PAUSE_MS = 30 * 1000;
export const MAX_ACTIVE_ROOMS = 250;

// Open matchmaking room lifecycle constants (only applied when settings.isOpenMatchmaking === true)
export const OPEN_ROOM_WAIT_DISBAND_MS = 120 * 1000;
export const OPEN_ROOM_AUTO_START_MS = 15 * 1000;
export const OPEN_ROOM_INACTIVITY_WARN_MS = 120 * 1000;
export const OPEN_ROOM_INACTIVITY_PAUSE_MS = 180 * 1000;
export const OPEN_ROOM_DISCONNECT_GRACE_MS = 120 * 1000;
export const OPEN_ROOM_TOMBSTONE_TTL_SECONDS = 24 * 3600;

export interface PersistedRoomSnapshot {
  state: RoomState;
  purchases: Purchase[];
  unsoldIndices: number[];
  totalBids: number;
  queue?: Player[];
  /** Explicit non-default queue; retained by compact recovery. */
  customQueue?: true;
  /** Fingerprint of ordered auction-relevant catalogue fields. */
  queueFingerprint?: string;
  aiStrategySeed?: number;
  aiPolicyVersion?: number;
  /** Deprecated snapshot field; never interpreted as player ability. */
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

export interface PreparedBid<T> {
  result: T;
  beforeVersion: number;
  snapshot: PersistedRoomSnapshot;
  state: RoomState;
  delta: BidTickDelta;
  events: EngineAuditEvent[];
  aiNextActionAt: number | undefined;
  aiStepStartedAt?: number;
  isSystemActor?: boolean;
}

export interface PreparedTrade<T> {
  result: T;
  snapshot: PersistedRoomSnapshot | null;
  events: EngineAuditEvent[];
  beforeVersion: number;
  aiNextActionAt?: number;
  aiStepStartedAt?: number;
}

export interface PreparedGeneral<T> {
  roomId: string;
  result: T;
  beforeVersion: number;
  snapshot: PersistedRoomSnapshot | null;
  stagedState?: RoomState;
  stagedPurchases?: Purchase[];
  stagedUnsold?: number[];
  stagedTotalBids?: number;
  stagedQueue?: Player[];
  stagedAiStrategySeed?: number;
  stagedAiNextActionAt?: number;
  stagedAiStepStartedAt?: number;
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
  disbandReason?: string;
}

export interface StagedGeneralBuffer {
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
  disbandReason?: string;
}
