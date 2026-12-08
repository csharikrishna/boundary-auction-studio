import type { Franchise, Player, Purchase } from "./types";

export const QUICK_CHEERS: Array<{ label: string; message: string }> = [
  { label: "🔥 Steal!", message: "🔥 Steal!" },
  { label: "💰 Pricey", message: "💰 Overpaid!" },
  { label: "👏 Great!", message: "👏 Great pick!" },
  { label: "⚡ War!", message: "⚡ Bidding war!" },
];

export type QueueCategoryFilter =
  | "all"
  | "batsman"
  | "bowler"
  | "all-rounder"
  | "wicket-keeper"
  | "spin"
  | "pace";

export type RoomTab = "activity" | "pool" | "trades" | "squads" | "teams" | "analytics" | "settings" | "leaderboard";
export type DesktopSection = "live" | "pool" | "trades" | "squads" | "teams" | "analytics" | "settings" | "leaderboard";

export function parseCroreInputToLakh(raw: string): number | null {
  const clean=String(raw??"").trim();
  if(!/^\d+(?:\.\d{1,2})?$/.test(clean))return null;
  const [whole,fraction=""]=clean.split(".");
  const lakh=Number(whole)*100+Number(fraction.padEnd(2,"0"));
  if(!Number.isSafeInteger(lakh))return null;
  return lakh >= 20 && lakh <= 50000 ? lakh : null;
}

export function formatRelativeAgo(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 4) return "Just now";
  if (diffSec < 60) return `${diffSec} sec ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

export function groupSquadByRole(squad: Purchase[]) {
  const groups: Array<{ label: string; items: Purchase[] }> = [
    { label: "WICKET-KEEPERS", items: [] },
    { label: "BATSMEN", items: [] },
    { label: "ALL-ROUNDERS", items: [] },
    { label: "BOWLERS", items: [] },
  ];
  for (const player of squad) {
    const r = player.role.toLowerCase();
    if (r.includes("wicket") || r.includes("keeper")) groups[0].items.push(player);
    else if (r.includes("all")) groups[2].items.push(player);
    else if (r.includes("bowl")) groups[3].items.push(player);
    else groups[1].items.push(player);
  }
  return groups.filter((g) => g.items.length > 0);
}

export function getSquadRoleSummary(squad: Purchase[]) {
  const out = { wk: 0, bat: 0, ar: 0, bowl: 0, spin: 0, pace: 0 };
  for (const p of squad) {
    const r = p.role.toLowerCase();
    const spec = `${p.specialization || ""} ${p.bowlingCategory || ""}`.toLowerCase();
    if (r.includes("wicket") || r.includes("keeper")) out.wk += 1;
    else if (r.includes("all")) out.ar += 1;
    else if (r.includes("bowl")) out.bowl += 1;
    else out.bat += 1;
    if (spec.includes("spin") || spec.includes("orthodox")) out.spin += 1;
    else if (spec.includes("fast") || spec.includes("seam") || spec.includes("swing") || spec.includes("pace")) out.pace += 1;
  }
  return out;
}

export function getTeamNeeds(team: Franchise): string[] {
  const roles = getSquadRoleSummary(team.squad);
  const needs: string[] = [];
  if (roles.wk < 2) needs.push(`WK (${2 - roles.wk})`);
  if (roles.bat < 5) needs.push(`Bat (${5 - roles.bat})`);
  if (roles.ar < 3) needs.push(`AR (${3 - roles.ar})`);
  if (roles.pace < 3) needs.push(`Pace (${3 - roles.pace})`);
  if (roles.spin < 2) needs.push(`Spin (${2 - roles.spin})`);
  return needs;
}

export function getTeamSafeMaxLakh(team: Franchise): number {
  const reserve = Math.max(0, 15 - team.squad.length - 1) * 30;
  return Math.max(0, team.purseLakh - reserve);
}

export function getManagerInitials(name?: string | null): string {
  return (name || "BK")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

export function buildTeamLookup(teams: Franchise[] | undefined): Map<string, Franchise> {
  const m = new Map<string, Franchise>();
  for (const t of teams || []) m.set(t.code, t);
  return m;
}

export function getPlayerSubline(player: Pick<Player, "role" | "battingStyle" | "country">): string {
  return [player.role, player.battingStyle, player.country].filter(Boolean).join(" · ");
}
