import { isDeepStrictEqual } from "node:util";
import type { Player } from "../types.js";
import { MAX_ACTIVE_ROOMS, type PersistedRoomSnapshot } from "./engineTypes.js";
import { applySnapshotToMaps, buildExportSnapshot, type RoomMapSet } from "./roomStoreBags.js";
import { buildQueue } from "./rules.js";
import { replayTrailingAuditEvents } from "./stateProjection.js";
import { reconcileOpenLobby } from "./participantLifecycle.js";

export type RecoveryEvent = {
  version: number;
  event_type: string;
  payload_json: Record<string, unknown>;
  snapshot_json?: PersistedRoomSnapshot | null;
};

interface SnapshotPorts {
  maps(): RoomMapSet;
  defaultPlayers(): Player[];
  enrichPlayer(player: Player): Player;
  invalidatePoolCache(roomId: string): void;
  touchRoom(roomId: string): void;
}

/**
 * Owns snapshot lifecycle and the compact-queue eligibility decision.
 * The engine retains authoritative room/ledger maps; recovery never creates
 * a second store. Public projections do not contain private snapshot metadata.
 */
export class RoomSnapshots {
  private readonly customQueueRooms = new Set<string>();

  constructor(private readonly ports: SnapshotPorts) {}

  markCustomQueue(id: string): void { this.customQueueRooms.add(id); }
  forgetRoom(id: string): void { this.customQueueRooms.delete(id); }

  export(roomId: string, opts?: { omitDefaultQueue?: boolean }): PersistedRoomSnapshot | null {
    return buildExportSnapshot(this.ports.maps(), roomId.trim().toUpperCase(), this.customQueueRooms, opts);
  }

  hydrate(snapshot: PersistedRoomSnapshot): void {
    if (!snapshot?.state?.roomId) return;
    const id = snapshot.state.roomId.toUpperCase();
    const { rooms } = this.ports.maps();
    if (rooms.has(id)) return;
    if (rooms.size >= MAX_ACTIVE_ROOMS) throw new Error("Server room capacity reached.");
    this.apply(snapshot, true);
  }

  replace(snapshot: PersistedRoomSnapshot): void {
    if (!snapshot?.state?.roomId) return;
    const id = snapshot.state.roomId.toUpperCase();
    const { rooms } = this.ports.maps();
    const existing = rooms.get(id);
    if (existing && (existing.version ?? 0) >= (snapshot.state.version ?? 0)) return;
    if (!existing && rooms.size >= MAX_ACTIVE_ROOMS) throw new Error("Server room capacity reached.");
    this.apply(snapshot, false);
  }

  apply(snapshot: PersistedRoomSnapshot, isColdRestore: boolean): void {
    const maps = this.ports.maps();
    const id = applySnapshotToMaps(maps, snapshot, isColdRestore, this.ports.defaultPlayers(), p => this.ports.enrichPlayer(p));
    // Compact snapshots omit a reconstructible default queue. Older full
    // snapshots have no marker; preserve any non-default queue conservatively.
    if (snapshot.state.status === "complete" || snapshot.queue === undefined) {
      this.customQueueRooms.delete(id);
    } else if (snapshot.customQueue === true || this.customQueueRooms.has(id)) {
      this.customQueueRooms.add(id);
    } else {
      const expected = buildQueue(this.ports.defaultPlayers(), snapshot.state.settings.auctionMode).map(p => this.ports.enrichPlayer(p));
      if (!isDeepStrictEqual(snapshot.queue, expected)) this.customQueueRooms.add(id);
    }
    this.ports.invalidatePoolCache(id);
    this.ports.touchRoom(id);
  }

  /** Prepare recovery on isolated maps; callers publish only after fenced storage. */
  prepareRecovery(snapshot: PersistedRoomSnapshot, events: RecoveryEvent[], cold: boolean, now = Date.now()): PersistedRoomSnapshot {
    const maps: RoomMapSet = {
      rooms: new Map(), queues: new Map(), purchases: new Map(), unsold: new Map(),
      totalBidsByRoom: new Map(), aiStrategySeeds: new Map(), aiNextActionAt: new Map(),
      aiStepStartedAt: new Map(), lastActivityAt: new Map(), lastDisconnectAt: new Map(),
      roomCreatedAt: new Map(), roomPasscodes: new Map(), lastPoolDigest: new Map(),
    };
    const staged = new RoomSnapshots({ ...this.ports, maps: () => maps, invalidatePoolCache: () => {}, touchRoom: () => {} });
    staged.hydrate(snapshot);
    staged.replay(snapshot.state.roomId, events);
    const candidate = staged.export(snapshot.state.roomId, { omitDefaultQueue: true })!;
    if (cold && candidate.state.status !== "complete") {
      const state = candidate.state;
      const before = structuredClone(state);
      if (state.status === "active" && !state.paused && state.currentAuction) {
        state.currentAuction.deadlineAt = Math.max(now + 4000, state.currentAuction.deadlineAt);
      } else if (state.status === "ready" && !state.paused && state.readyAdvanceAt != null) {
        state.readyAdvanceAt = Math.max(now + 1000, state.readyAdvanceAt);
      }
      for (const participant of state.participants ?? []) {
        if (participant.connected || participant.awaySince == null) participant.awaySince = now;
        participant.connected = false;
      }
      reconcileOpenLobby(state, now);
      if (!isDeepStrictEqual(before, state)) state.version = (state.version ?? 0) + 1;
    }
    return candidate;
  }

  replay(roomId: string, events: RecoveryEvent[]): boolean {
    const id = roomId.trim().toUpperCase();
    const maps = this.ports.maps();
    const state = maps.rooms.get(id);
    if (!state || !events.length) return false;
    const recovered = replayTrailingAuditEvents({
      roomId: id,
      initialVersion: state.version || 0,
      events,
      getState: () => maps.rooms.get(state.roomId)!,
      applySnapshot: snap => this.apply(snap, false),
      incrementTotalBids: () => {
        maps.totalBidsByRoom.set(state.roomId, (maps.totalBidsByRoom.get(state.roomId) || 0) + 1);
      },
    });
    if (recovered) this.ports.invalidatePoolCache(state.roomId);
    return recovered;
  }
}
