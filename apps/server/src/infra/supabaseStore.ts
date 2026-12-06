import type { Purchase } from "../types.js";

export interface SupabaseStore {
  enabled: boolean;
  saveRoomSnapshot(roomId: string, snapshot: unknown, status: string): Promise<void>;
  loadRoomSnapshot<T>(roomId: string): Promise<T | null>;
  recordPurchase(roomId: string, purchase: Purchase): Promise<void>;
  saveImageOverride(playerId: string, playerName: string, manifestRecord: unknown): Promise<void>;
  ping(): Promise<boolean>;
}

/**
 * Lightweight HTTPS PostgREST client for Supabase persistent storage.
 * Activates automatically when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set.
 */
export function createSupabaseStore(supabaseUrl: string, serviceKey: string): SupabaseStore {
  const enabled = Boolean(supabaseUrl && serviceKey);
  const restRoot = `${supabaseUrl}/rest/v1`;

  const headers = (prefer?: string): Record<string, string> => ({
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
    ...(prefer ? { Prefer: prefer } : {}),
  });

  if (!enabled) {
    return {
      enabled: false,
      async saveRoomSnapshot() {},
      async loadRoomSnapshot() {
        return null;
      },
      async recordPurchase() {},
      async saveImageOverride() {},
      async ping() {
        return false;
      },
    };
  }

  return {
    enabled: true,
    async saveRoomSnapshot(roomId, snapshot, status) {
      try {
        await fetch(`${restRoot}/auction_rooms?on_conflict=room_id`, {
          method: "POST",
          headers: headers("resolution=merge-duplicates,return=minimal"),
          body: JSON.stringify({
            room_id: roomId,
            status,
            snapshot_json: snapshot,
            updated_at: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(3500),
        });
      } catch { /* non-blocking persistence write */ }
    },

    async loadRoomSnapshot<T>(roomId: string): Promise<T | null> {
      try {
        const res = await fetch(
          `${restRoot}/auction_rooms?room_id=eq.${encodeURIComponent(roomId)}&select=snapshot_json&limit=1`,
          {
            method: "GET",
            headers: headers(),
            signal: AbortSignal.timeout(3500),
          },
        );
        if (!res.ok) return null;
        const rows = (await res.json()) as Array<{ snapshot_json?: T }>;
        return rows?.[0]?.snapshot_json || null;
      } catch {
        return null;
      }
    },

    async recordPurchase(roomId, purchase) {
      try {
        await fetch(`${restRoot}/auction_purchases?on_conflict=room_id,player_id`, {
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
      } catch { /* non-blocking persistence write */ }
    },

    async saveImageOverride(playerId, playerName, manifestRecord) {
      try {
        await fetch(`${restRoot}/player_image_overrides?on_conflict=player_id`, {
          method: "POST",
          headers: headers("resolution=merge-duplicates,return=minimal"),
          body: JSON.stringify({
            player_id: playerId,
            player_name: playerName,
            record_json: manifestRecord,
            updated_at: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(3500),
        });
      } catch { /* non-blocking persistence write */ }
    },

    async ping() {
      try {
        const res = await fetch(`${restRoot}/auction_rooms?select=room_id&limit=1`, {
          method: "GET",
          headers: headers(),
          signal: AbortSignal.timeout(2500),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
  };
}
