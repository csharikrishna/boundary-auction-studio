import type { CurrentAuction, Player, RoomPoolItem, RoomSettings } from "../types.js";

export const DEFAULT_TEAMS: Array<{ code: string; name: string; color: string }> = [
  { code: "MI", name: "Mumbai Indians", color: "#2563eb" },
  { code: "CSK", name: "Chennai Super Kings", color: "#eab308" },
  { code: "RCB", name: "Royal Challengers Bengaluru", color: "#dc2626" },
  { code: "KKR", name: "Kolkata Knight Riders", color: "#7c3aed" },
  { code: "DC", name: "Delhi Capitals", color: "#0284c7" },
  { code: "PBKS", name: "Punjab Kings", color: "#e11d48" },
  { code: "RR", name: "Rajasthan Royals", color: "#db2777" },
  { code: "SRH", name: "Sunrisers Hyderabad", color: "#ea580c" },
  { code: "GT", name: "Gujarat Titans", color: "#0d9488" },
  { code: "LSG", name: "Lucknow Super Giants", color: "#0891b2" },
];

export const EXPANSION_COLORS = ["#10b981", "#8b5cf6", "#f59e0b", "#ec4899", "#06b6d4"];
export const MAX_TEAMS_PER_ROOM = 15;

export function isSafeWebhookUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "127.0.0.1" ||
      host === "::" ||
      host === "::1" ||
      host.startsWith("fe80:") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("::ffff:") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      host.endsWith(".localhost") ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Only explicitly supported webhook providers may receive server-side requests. */
export function isAllowedWebhookDestination(raw?: string): boolean {
  if (!isSafeWebhookUrl(raw)) return false;
  const u = new URL(raw!);
  if (u.port || u.hash || u.search) return false;
  return (u.hostname === "discord.com" && /^\/api\/webhooks\/[^/]+\/[^/]+$/.test(u.pathname)) ||
    (u.hostname === "hooks.slack.com" && /^\/services\/[^/]+\/[^/]+\/[^/]+$/.test(u.pathname));
}

export function computeNextBidLakh(auction: CurrentAuction, settings: RoomSettings): number {
  if (!auction.highestTeamCode) return auction.player.basePrice;
  const current = auction.currentBidLakh;
  if (settings.bidIncrementMode === "ipl") {
    if (current < 100) return current + 5;
    if (current < 200) return current + 10;
    if (current < 500) return current + 20;
    return current + 25;
  }
  return current + settings.bidIncrementLakh;
}

export function buildQueue(players: Player[], mode: RoomSettings["auctionMode"]): Player[] {
  const sorted = [...players].sort((a, b) => a.auctionIndex - b.auctionIndex);
  if (mode === "quick") return sorted.slice(0, 75);
  if (mode === "mini") return sorted.slice(0, 160);
  return sorted;
}

export const POOL_CATEGORIES=["batsman","bowler","all-rounder","wicket-keeper","spin","pace"] as const;
export function poolCategoryMask(item:Pick<RoomPoolItem,"role"|"specialization"|"bowlingCategory">):number{
  const role=item.role.toLowerCase();
  const spec=`${item.specialization||""} ${item.bowlingCategory||""}`.toLowerCase();
  return Number(role.includes("bat"))|Number(role.includes("bowl"))<<1|Number(role.includes("all"))<<2|Number(role.includes("wicket")||role.includes("keeper"))<<3|Number(spec.includes("spin")||spec.includes("orthodox"))<<4|Number(spec.includes("fast")||spec.includes("seam")||spec.includes("swing")||spec.includes("pace"))<<5;
}
export function matchesPoolCategory(item: RoomPoolItem, category: string): boolean {
  const index=POOL_CATEGORIES.indexOf(category as typeof POOL_CATEGORIES[number]);
  return index<0||Boolean(poolCategoryMask(item)&(1<<index));
}
