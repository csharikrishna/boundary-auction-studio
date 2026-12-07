import type { Purchase } from "../types.js";

export interface SupabaseStore {
  enabled: boolean;
  saveRoomSnapshot(roomId: string, snapshot: unknown, status: string): Promise<void>;
  loadRoomSnapshot<T>(roomId: string): Promise<T | null>;
  recordPurchase(roomId: string, purchase: Purchase): Promise<void>;
  saveImageOverride(playerId: string, playerName: string, manifestRecord: unknown): Promise<void>;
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

  const headers = (prefer?: string): Record<string, string> => ({
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
    ...(prefer ? { Prefer: prefer } : {}),
  });

  let lastSuccessAt: string | null = null;
  let lastErrorAt: string | null = null;
  const health = () => ({ lastSuccessAt, lastErrorAt });
  async function checkedFetch(url: string, init: RequestInit): Promise<Response> {
    let error: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        const response = await fetch(url, { ...init, signal: AbortSignal.timeout(3500) });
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
  if (!enabled) {
    return {
      enabled: false,
      health,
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
    health,
    async saveRoomSnapshot(roomId, snapshot, status) {
      const response = await checkedFetch(restRoot + "/rpc/save_auction_snapshot", {
        method: "POST", headers: headers(), body: JSON.stringify({ p_room_id: roomId, p_status: status, p_snapshot: snapshot })
      });
      await response.body?.cancel();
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
      } catch (error) {
        throw error;
      }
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

    async saveImageOverride(playerId, playerName, manifestRecord) {
      try {
        await checkedFetch(`${restRoot}/player_image_overrides?on_conflict=player_id`, {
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
      } catch (error) { throw error; }
    },

    async ping() {
      try {
        const res = await checkedFetch(`${restRoot}/auction_rooms?select=room_id&limit=1`, {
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
