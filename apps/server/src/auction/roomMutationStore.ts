import type { RoomState } from "../types.js";
import type { PreparedBid, PreparedGeneral } from "./engineTypes.js";
import { applyPreparedRoomMaps, captureAndCloneRoomMaps, restoreCapturedRoomMaps, type RoomMapSet } from "./roomStoreBags.js";

type Timing = { aiNextActionAt: number | undefined; aiStepStartedAt: number | undefined };
type Candidate = { beforeVersion: number; version(): number; rollback(): void };
export type TradeCandidate = Candidate & { timing(): Timing };
export type BidCandidate = TradeCandidate & { state: RoomState };
export type GeneralFields = Pick<PreparedGeneral<unknown>,
  "stagedState" | "stagedPurchases" | "stagedUnsold" | "stagedTotalBids" | "stagedQueue" |
  "stagedAiStrategySeed" | "stagedAiNextActionAt" | "stagedAiStepStartedAt" |
  "stagedLastActivityAt" | "stagedLastDisconnectAt" | "stagedRoomCreatedAt" |
  "stagedPasscodeHash" | "stagedPoolDigest">;
export type GeneralCandidate = Candidate & { fields(): GeneralFields };

function restore<T>(map: Map<string, T>, id: string, value: T | undefined): void {
  if (value === undefined) map.delete(id);
  else map.set(id, value);
}

/** Map ownership stays with the engine/storage boundary. Candidates are bound
 * to one room and expose only the operations their transaction requires.
 * The optimized bid copy remains shallow for the existing bid write set. */
export class RoomMutationStore {
  constructor(private readonly maps: RoomMapSet) {}

  private timing(id: string): Timing {
    return { aiNextActionAt: this.maps.aiNextActionAt.get(id), aiStepStartedAt: this.maps.aiStepStartedAt.get(id) };
  }

  private restoreTiming(id: string, timing: Timing, activity: number | undefined): void {
    restore(this.maps.aiNextActionAt, id, timing.aiNextActionAt);
    restore(this.maps.aiStepStartedAt, id, timing.aiStepStartedAt);
    restore(this.maps.lastActivityAt, id, activity);
  }

  beginTrade(id: string, original: RoomState): TradeCandidate {
    const m = this.maps;
    const ledger = m.purchases.get(id), digest = m.lastPoolDigest.get(id);
    const timing = this.timing(id), activity = m.lastActivityAt.get(id);
    // Clone before installing either candidate entry.
    const candidate = structuredClone(original), purchases = structuredClone(ledger || []);
    m.rooms.set(id, candidate);
    m.purchases.set(id, purchases);
    return {
      beforeVersion: original.version || 0,
      version: () => m.rooms.get(id)?.version || 0,
      timing: () => this.timing(id),
      rollback: () => {
        m.rooms.set(id, original);
        restore(m.purchases, id, ledger);
        restore(m.lastPoolDigest, id, digest);
        this.restoreTiming(id, timing, activity);
      },
    };
  }

  beginBid(id: string, original: RoomState): BidCandidate {
    const m = this.maps;
    const total = m.totalBidsByRoom.get(id);
    const timing = this.timing(id), activity = m.lastActivityAt.get(id);
    const state: RoomState = {
      ...original,
      currentAuction: original.currentAuction ? { ...original.currentAuction } : original.currentAuction,
      events: [...original.events],
      auctionBidCounts: original.auctionBidCounts ? { ...original.auctionBidCounts } : undefined,
    };
    m.rooms.set(id, state);
    return {
      state, beforeVersion: original.version ?? 0,
      version: () => m.rooms.get(id)?.version || 0,
      timing: () => this.timing(id),
      rollback: () => {
        m.rooms.set(id, original);
        restore(m.totalBidsByRoom, id, total);
        this.restoreTiming(id, timing, activity);
      },
    };
  }

  beginGeneral(id: string): GeneralCandidate {
    const m = this.maps;
    const capture = captureAndCloneRoomMaps(m, id);
    return {
      beforeVersion: capture.original?.version || 0,
      version: () => m.rooms.get(id)?.version || 0,
      fields: () => ({
        stagedState: m.rooms.get(id), stagedPurchases: m.purchases.get(id),
        stagedUnsold: m.unsold.get(id), stagedTotalBids: m.totalBidsByRoom.get(id),
        stagedQueue: m.queues.get(id), stagedAiStrategySeed: m.aiStrategySeeds.get(id),
        stagedAiNextActionAt: m.aiNextActionAt.get(id), stagedAiStepStartedAt: m.aiStepStartedAt.get(id),
        stagedLastActivityAt: m.lastActivityAt.get(id), stagedLastDisconnectAt: m.lastDisconnectAt.get(id),
        stagedRoomCreatedAt: m.roomCreatedAt.get(id), stagedPasscodeHash: m.roomPasscodes.get(id),
        stagedPoolDigest: m.lastPoolDigest.get(id),
      }),
      rollback: () => restoreCapturedRoomMaps(m, id, capture),
    };
  }

  commitBid<T>(prepared: PreparedBid<T>): void {
    const id = prepared.snapshot.state.roomId, m = this.maps;
    m.rooms.set(id, prepared.state);
    m.totalBidsByRoom.set(id, prepared.snapshot.totalBids);
    restore(m.aiNextActionAt, id, prepared.aiNextActionAt);
    restore(m.aiStepStartedAt, id, prepared.aiStepStartedAt);
  }

  commitGeneral<T>(prepared: PreparedGeneral<T>): void {
    applyPreparedRoomMaps(this.maps, prepared.roomId, prepared);
  }
}
