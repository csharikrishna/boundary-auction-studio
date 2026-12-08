import { createHash } from "node:crypto";

export interface BidCheckpoint {
  version: number;
  invariantHash: string;
  bidState: Record<string, unknown>;
  totalBids: number;
}
export interface BidCheckpointBaseline { version: number; invariantHash: string }

/**
 * Compute a conservative fingerprint of all fields not handled by the typed
 * bid checkpoint RPC. Any change outside its explicit contract forces a full
 * checkpoint. JSON normalization matches the actual transport (undefined is omitted).
 */
export function describeBidCheckpoint(snapshot: unknown): BidCheckpoint | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const { state, totalBids, ...rest } = snapshot as Record<string, unknown>;
  if (!state || typeof state !== "object" || Array.isArray(state)) return null;
  const { version, currentAuction, events, auctionBidCounts, ...invariantState } = state as Record<string, unknown>;
  if (invariantState.status !== "active" || invariantState.paused || !Number.isSafeInteger(version) || Number(version) < 1
      || !Number.isSafeInteger(totalBids) || Number(totalBids) < 0 || !Array.isArray(events)
      || !currentAuction || typeof currentAuction !== "object" || Array.isArray(currentAuction)
      || (auctionBidCounts !== undefined && (!auctionBidCounts || typeof auctionBidCounts !== "object" || Array.isArray(auctionBidCounts)))) return null;
  // Include unchanged lot metadata in the fingerprint to require a full write
  // on a lot transition, even when the remaining state happens to be identical.
  const auction = currentAuction as Record<string, unknown>;
  const invariantHash = createHash("sha256").update(JSON.stringify({
    ...rest, state: invariantState, lot: auction.player, lotStatus: auction.status,
  })).digest("hex");
  const bidState: Record<string, unknown> = { version, currentAuction, events };
  if (auctionBidCounts !== undefined) bidState.auctionBidCounts = auctionBidCounts;
  return { version: Number(version), invariantHash, bidState, totalBids: Number(totalBids) };
}

export function canCompactBidCheckpoint(base: BidCheckpointBaseline | undefined, next: BidCheckpoint | null): next is BidCheckpoint {
  return Boolean(base && next && next.version > base.version && base.invariantHash === next.invariantHash);
}
