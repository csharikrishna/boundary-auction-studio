import { createHash } from "node:crypto";
import { canCompactBidCheckpoint, describeBidCheckpoint, type BidCheckpointBaseline } from "./bidCheckpoint.js";
import type { ManifestPlayerRecord } from "../media/imageManifest.js";
import type { Player, Purchase } from "../types.js";

export interface RoomAuditEventRow<T = unknown> {
  id: number;
  version: number;
  event_type: string;
  actor_seat: string | null;
  payload_json: Record<string, unknown>;
  snapshot_json: T | null;
  created_at: string;
}

export interface AuditEventWrite {
  roomId: string;
  version: number;
  eventType: string;
  actorSeat?: string | null;
  payload: Record<string, unknown>;
  snapshot?: unknown;
}
function eventRow(entry: AuditEventWrite) {
  return {
    event_key: createHash("sha256").update(JSON.stringify([entry.roomId,entry.version,entry.eventType,entry.actorSeat,entry.payload])).digest("hex"),
    room_id: entry.roomId, version: entry.version, event_type: entry.eventType,
    actor_seat: entry.actorSeat ?? null, payload_json: entry.payload, snapshot_json: entry.snapshot ?? null,
  };
}

export type RevocationRecord = { tokenId: string; roomId: string; seatId?: string | null; reason: string; expiresAt: string };

export interface SupabaseStore {
  enabled: boolean;
  outboundBodyBytes?(): number;
  reserveRoomCode?(id: string): Promise<boolean>;
  loadArchive?<T>(id: string): Promise<{snapshot_json:T;completed_at:string;expires_at:string}|null>;
  cleanupArchives?(): Promise<string[]>;
  isRoomExpired?(id:string):Promise<boolean>;
  disbandRoom?(roomId: string): Promise<void>;
  listOpenRooms?(): Promise<Array<{ room_id: string; status: string; snapshot_json: unknown }>>;
  loadLatestCheckpoint?<T>(id:string):Promise<T|null>;
  saveRoomSnapshot(roomId: string, snapshot: unknown, status: string): Promise<void>;
  commitTradeSnapshot?(roomId:string,expectedVersion:number,snapshot:unknown):Promise<boolean>;
  commitRevocationSnapshot?(roomId:string,expectedVersion:number,snapshot:unknown,record:RevocationRecord):Promise<boolean>;
  loadRoomSnapshot<T>(roomId: string): Promise<T | null>;
  appendRoomEvent(entry: AuditEventWrite): Promise<void>;
  appendRoomEvents?(entries: AuditEventWrite[]): Promise<void>;
  loadRoomEvents<T = unknown>(roomId: string, afterVersion?: number, limit?: number): Promise<RoomAuditEventRow<T>[]>;
  revokeSession(record: {
    tokenId: string;
    roomId: string;
    seatId?: string | null;
    reason: string;
    expiresAt: string;
  }): Promise<void>;
  loadActiveRevokedSessions(): Promise<Array<{ token_id: string; expires_at: string }>>;
  isSessionRevoked(tokenId: string): Promise<boolean>;
  recordPurchase(roomId: string, purchase: Purchase): Promise<void>;
  saveImageOverride(playerId: string, playerName: string, manifestRecord: unknown, assets?: Record<string, string>): Promise<void>;
  loadImageOverrides(): Promise<Array<{record_json: ManifestPlayerRecord; assets_json: Record<string, string>}>>;
  savePlayer(player: Player): Promise<void>;
  loadPlayers(): Promise<Player[]>;
  health(): { lastSuccessAt: string | null; lastErrorAt: string | null };
  ping(): Promise<boolean>;
}

/**
 * Lightweight HTTPS PostgREST client for Supabase persistent storage.
 * Activates automatically when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set.
 */
export function createSupabaseStore(supabaseUrl: string, serviceKey: string): SupabaseStore {
  const enabled = Boolean(supabaseUrl && serviceKey);
  const restRoot = `${supabaseUrl}/rest/v1`;
  const compactEnabled = process.env.ENABLE_COMPACT_BID_CHECKPOINTS === "true";
  const bidBaselines = new Map<string, BidCheckpointBaseline>();
  const rememberBaseline = (id: string, baseline?: BidCheckpointBaseline) => {
    bidBaselines.delete(id);
    if (!baseline) return;
    if (bidBaselines.size >= 250) { const first = bidBaselines.keys().next().value; if (first !== undefined) bidBaselines.delete(first); }
    bidBaselines.set(id, baseline);
  };

  const headers = (prefer?: string): Record<string, string> => ({
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
    ...(prefer ? { Prefer: prefer } : {}),
  });

  let outboundBodyBytes = 0;
  let lastSuccessAt: string | null = null;
  let lastErrorAt: string | null = null;
  const health = () => ({ lastSuccessAt, lastErrorAt });
  async function checkedFetch(url: string, init: RequestInit): Promise<Response> {
    let error: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        // Logical outgoing request body bytes, including retries (not exact wire billing).
        if (typeof init.body === "string") outboundBodyBytes += Buffer.byteLength(init.body);
        const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(3500) });
        if (response.ok) { lastSuccessAt = new Date().toISOString(); return response; }
        await response.body?.cancel();
        error = new Error("Supabase HTTP " + response.status);
        if (response.status < 500 && response.status !== 429) break;
      } catch (e) { error = e; }
      if (i < 2) await new Promise(resolve => setTimeout(resolve, 200 * 2 ** i));
    }
    lastErrorAt = new Date().toISOString();
    throw error instanceof Error ? error : new Error("Supabase request failed");
  }
  async function readAll<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    for (let offset = 0; ; offset += 100) {
      const response = await checkedFetch(restRoot + path + "&limit=100&offset=" + offset, { headers: headers() });
      const rows = await response.json() as T[];
      out.push(...rows);
      if (rows.length < 100) return out;
    }
  }
  if (!enabled) {
    return {
      enabled: false,
      health,
      async saveRoomSnapshot() {},
      async loadRoomSnapshot() {
        return null;
      },
      async appendRoomEvent() {},
      async loadRoomEvents() { return []; },
      async revokeSession() {},
      async loadActiveRevokedSessions() { return []; },
      async isSessionRevoked() { return false; },
      async recordPurchase() {},
      async saveImageOverride() {},
      async loadImageOverrides() { return []; },
      async savePlayer() {},
      async loadPlayers() { return []; },
      async ping() {
        return false;
      },
    };
  }

  return {
    enabled: true,
    outboundBodyBytes: () => outboundBodyBytes,
    health,
    async reserveRoomCode(id) {
      const res=await checkedFetch(restRoot+'/rpc/reserve_auction_room_code',{method:'POST',headers:headers(),body:JSON.stringify({p_room_id:id})});
      return (await res.json()) === true;
    },
    async loadArchive<T>(id: string) {
      const res=await checkedFetch(restRoot+`/auction_rooms?room_id=eq.${encodeURIComponent(id)}&status=eq.complete&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=snapshot_json,completed_at,expires_at&limit=1`,{headers:headers()});
      return ((await res.json()) as Array<{snapshot_json:T;completed_at:string;expires_at:string}>)[0] || null;
    },
    async isRoomExpired(id) {
      const res=await checkedFetch(restRoot+'/rpc/is_auction_room_expired',{method:'POST',headers:headers(),body:JSON.stringify({p_room_id:id})});
      return (await res.json())===true;
    },
    async disbandRoom(roomId) {
      const normalized = roomId.trim().toUpperCase();
      rememberBaseline(roomId);
      if (normalized !== roomId) rememberBaseline(normalized);
      const res = await checkedFetch(restRoot + "/rpc/disband_auction_room", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ p_room_id: normalized }),
      });
      await res.body?.cancel();
    },
    async listOpenRooms() {
      const res = await checkedFetch(
        `${restRoot}/auction_rooms?status=in.(waiting,active,ready)&select=room_id,status,snapshot_json&order=updated_at.desc&limit=50`,
        { method: "GET", headers: headers() },
      );
      return (await res.json()) as Array<{ room_id: string; status: string; snapshot_json: unknown }>;
    },
    async loadLatestCheckpoint<T>(id:string) {
      const res=await checkedFetch(restRoot+`/auction_room_events?room_id=eq.${encodeURIComponent(id)}&snapshot_json=not.is.null&select=snapshot_json&order=version.desc,id.desc&limit=1`,{headers:headers()});
      return ((await res.json()) as Array<{snapshot_json:T}>)[0]?.snapshot_json||null;
    },
    async cleanupArchives() {
      const res=await checkedFetch(restRoot+'/rpc/cleanup_auction_archives',{method:'POST',headers:headers(),body:'{}'});
      return (await res.json()) as string[];
    },
    async commitTradeSnapshot(roomId,expectedVersion,snapshot){
      const response=await checkedFetch(restRoot+'/rpc/commit_trade_snapshot',{method:'POST',headers:headers(),body:JSON.stringify({p_room_id:roomId,p_expected_version:expectedVersion,p_snapshot:snapshot})});
      const outcome = await response.json();
      if (typeof outcome !== "boolean") throw new Error("Unrecognized trade storage outcome.");
      return outcome;
    },
    async commitRevocationSnapshot(roomId,expectedVersion,snapshot,record) {
      const response=await checkedFetch(restRoot+'/rpc/commit_room_revocation',{method:'POST',headers:headers(),body:JSON.stringify({p_room_id:roomId,p_expected_version:expectedVersion,p_snapshot:snapshot,p_token_id:record.tokenId,p_seat_id:record.seatId??null,p_reason:record.reason,p_expires_at:record.expiresAt})});
      const outcome = await response.json();
      if (typeof outcome !== "boolean") throw new Error("Unrecognized revocation storage outcome.");
      return outcome;
    },
    async saveRoomSnapshot(roomId, snapshot, status) {
      const retentionDays = Math.max(7,Math.min(30,Number(process.env.AUCTION_ARCHIVE_RETENTION_DAYS)||14));
      // Checked full writes are mandatory; only compact checkpoints are optional.
      const next = compactEnabled && status === "active" ? describeBidCheckpoint(snapshot) : null;
      const base = bidBaselines.get(roomId);
      if (base && canCompactBidCheckpoint(base, next)) {
        try {
          const response = await checkedFetch(restRoot + "/rpc/save_auction_bid_checkpoint", {
            method: "POST", headers: headers(), body: JSON.stringify({
              p_room_id: roomId, p_base_version: base.version, p_version: next.version,
              p_bid_state: next.bidState, p_total_bids: next.totalBids,
            })
          });
          if (await response.json() === true) {
            rememberBaseline(roomId, { version: next.version, invariantHash: next.invariantHash });
            return;
          }
        } catch { /* Ambiguous or rejected compact writes must be verified by the full RPC. */ }
      }
      rememberBaseline(roomId);
      const response = await checkedFetch(restRoot + "/rpc/save_auction_snapshot_checked", {
        method: "POST", headers: headers(), body: JSON.stringify({ p_room_id: roomId, p_status: status, p_snapshot: snapshot, p_retention_days: retentionDays })
      });
      const outcome = await response.json();
      if (outcome === "stored") {
        if (next) rememberBaseline(roomId, { version: next.version, invariantHash: next.invariantHash });
      } else if (outcome !== "superseded") {
        throw new Error("Durable snapshot confirmation conflict.");
      }
    },

    async loadRoomSnapshot<T>(roomId: string): Promise<T | null> {
      try {
        const res = await checkedFetch(
          `${restRoot}/auction_rooms?room_id=eq.${encodeURIComponent(roomId)}&or=(expires_at.is.null,expires_at.gt.${encodeURIComponent(new Date().toISOString())})&select=snapshot_json&limit=1`,
          {
            method: "GET",
            headers: headers(),
            signal: AbortSignal.timeout(3500),
          },
        );
        const rows = (await res.json()) as Array<{ snapshot_json?: T }>;
        return rows?.[0]?.snapshot_json || null;
      } catch (error) {
        throw error;
      }
    },

    async appendRoomEvent(entry) {
      const res = await checkedFetch(`${restRoot}/auction_room_events?on_conflict=event_key`, {
        method: "POST", headers: headers("resolution=ignore-duplicates,return=minimal"),
        body: JSON.stringify(eventRow(entry)),
      });
      await res.body?.cancel();
    },
    async appendRoomEvents(entries) {
      if (!entries.length) return;
      if (entries.length > 64) throw new Error("Audit batch exceeds limit.");
      const res = await checkedFetch(`${restRoot}/auction_room_events?on_conflict=event_key`, {
        method: "POST", headers: headers("resolution=ignore-duplicates,return=minimal"),
        body: JSON.stringify(entries.map(eventRow)),
      });
      await res.body?.cancel();
    },

    async loadRoomEvents<T = unknown>(roomId: string, afterVersion = 0, limit = 200): Promise<RoomAuditEventRow<T>[]> {
      const safeAfter = Number.isFinite(afterVersion) ? Math.max(0, Math.trunc(afterVersion)) : 0;
      const cap = Number.isFinite(limit) ? Math.min(500, Math.max(1, Math.trunc(limit))) : 200;
      const res = await checkedFetch(
        `${restRoot}/auction_room_events?room_id=eq.${encodeURIComponent(roomId)}&version=gt.${safeAfter}&select=id,version,event_type,actor_seat,payload_json,snapshot_json,created_at&order=version.asc,id.asc&limit=${cap}`,
        { method: "GET", headers: headers() },
      );
      return (await res.json()) as RoomAuditEventRow<T>[];
    },

    async revokeSession(record) {
      const res = await checkedFetch(`${restRoot}/revoked_participant_sessions?on_conflict=token_id`, {
        method: "POST",
        headers: headers("resolution=merge-duplicates,return=minimal"),
        body: JSON.stringify({
          token_id: record.tokenId,
          room_id: record.roomId,
          seat_id: record.seatId ?? null,
          reason: record.reason,
          expires_at: record.expiresAt,
        }),
      });
      await res.body?.cancel();
    },

    async loadActiveRevokedSessions() {
      const nowIso = new Date().toISOString();
      return readAll<{ token_id: string; expires_at: string }>(
        `/revoked_participant_sessions?expires_at=gt.${encodeURIComponent(nowIso)}&select=token_id,expires_at&order=revoked_at.desc`,
      );
    },

    async isSessionRevoked(tokenId) {
      if (!tokenId) return false;
      const nowIso = new Date().toISOString();
      const res = await checkedFetch(
        `${restRoot}/revoked_participant_sessions?token_id=eq.${encodeURIComponent(tokenId)}&expires_at=gt.${encodeURIComponent(nowIso)}&select=token_id&limit=1`,
        { method: "GET", headers: headers() },
      );
      const rows = (await res.json()) as Array<{ token_id: string }>;
      return rows.length > 0;
    },

    async recordPurchase(roomId, purchase) {
      try {
        await checkedFetch(`${restRoot}/auction_purchases?on_conflict=room_id,player_id`, {
          method: "POST",
          headers: headers("resolution=merge-duplicates,return=minimal"),
          body: JSON.stringify({
            room_id: roomId,
            player_id: purchase.playerId,
            player_name: purchase.playerName,
            team_code: purchase.teamCode,
            price_lakh: purchase.priceLakh,
            bid_count: purchase.bidCount,
            payload_json: purchase,
            sold_at: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(3500),
        });
      } catch (error) { throw error; }
    },

    async saveImageOverride(playerId, playerName, manifestRecord, assets = {}) {
      try {
        await checkedFetch(`${restRoot}/player_image_overrides?on_conflict=player_id`, {
          method: "POST",
          headers: headers("resolution=merge-duplicates,return=minimal"),
          body: JSON.stringify({
            player_id: playerId,
            player_name: playerName,
            record_json: manifestRecord,
            assets_json: assets,
            updated_at: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(3500),
        });
      } catch (error) { throw error; }
    },

    async loadImageOverrides() {
      return readAll("/player_image_overrides?select=record_json,assets_json&order=player_id");
    },
    async savePlayer(player) {
      const response = await checkedFetch(restRoot + "/auction_player_overrides?on_conflict=player_id", {
        method: "POST", headers: headers("resolution=merge-duplicates,return=minimal"),
        body: JSON.stringify({ player_id: player.id, player_json: player })
      });
      await response.body?.cancel();
    },
    async loadPlayers() {
      const rows = await readAll<{player_json: Player}>("/auction_player_overrides?select=player_json&order=player_id");
      return rows.map(row => row.player_json);
    },
    async ping() {
      try {
        const res = await checkedFetch(`${restRoot}/auction_rooms?select=room_id&limit=1`, {
          method: "GET",
          headers: headers(),
          signal: AbortSignal.timeout(2500),
        });
        await res.body?.cancel();
        return res.ok;
      } catch {
        return false;
      }
    },
  };
}
