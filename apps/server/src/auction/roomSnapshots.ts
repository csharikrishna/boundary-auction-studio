import { isDeepStrictEqual } from "node:util";
import type { Player } from "../types.js";
import { MAX_ACTIVE_ROOMS, type PersistedRoomSnapshot } from "./engineTypes.js";
import { applySnapshotToMaps, buildExportSnapshot, type RoomMapSet } from "./roomStoreBags.js";
import { buildQueue } from "./rules.js";
import { replayTrailingAuditEvents } from "./stateProjection.js";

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
