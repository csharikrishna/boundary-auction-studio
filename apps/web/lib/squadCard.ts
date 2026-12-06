import type { Franchise, Purchase } from "./types";
import { formatMoney, getTeamMeta } from "./teams";

function groupByRole(squad: Purchase[]) {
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

/** Generates and downloads a clean PNG squad summary card for sharing. */
export function downloadSquadCardPng(team: Franchise, roomId: string) {
  const meta = getTeamMeta(team.code, team);
  const groups = groupByRole(team.squad);
  const rows = Math.max(4, team.squad.length + groups.length * 1.4);
  const width = 920;
  const height = Math.max(520, Math.round(240 + rows * 30));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.fillStyle = "#0e1210";
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = meta.color;
  ctx.fillRect(0, 0, width, 10);

  ctx.fillStyle = "#f2f5f3";
  ctx.font = "800 32px sans-serif";
  ctx.fillText(`${team.name}`, 44, 68);

  ctx.fillStyle = "#9ca8a1";
  ctx.font = "500 18px sans-serif";
  const owner = team.ownerName ? `Manager: ${team.ownerName}` : "IPL Auction Squad";
  ctx.fillText(`${owner}  ·  Room ${roomId}`, 44, 98);

  ctx.fillStyle = "#84cc16";
  ctx.font = "700 20px monospace";
  const overseas = team.squad.filter((p) => p.isOverseas).length;
  ctx.fillText(
    `${team.squad.length}/${team.maxSquadSize} Players   ·   ${overseas}/${team.maxOverseasPlayers} OS   ·   Spent ${formatMoney(team.spentLakh)}   ·   Left ${formatMoney(team.purseLakh)}`,
    44,
    138,
  );

  let y = 186;
  if (!groups.length) {
    ctx.fillStyle = "#6e7a73";
    ctx.font = "500 18px sans-serif";
    ctx.fillText("No players signed yet.", 44, y);
  } else {
    for (const group of groups) {
      ctx.fillStyle = "#8e9a93";
      ctx.font = "700 14px monospace";
      ctx.fillText(`${group.label} (${group.items.length})`, 44, y);
      y += 22;
      for (const player of group.items) {
        ctx.fillStyle = "#161d19";
        ctx.fillRect(44, y - 16, width - 88, 28);
        ctx.fillStyle = "#eef2ef";
        ctx.font = "600 16px sans-serif";
        const tag = player.isOverseas ? " (OS)" : "";
        ctx.fillText(`${player.playerName}${tag}`, 56, y + 3);
        ctx.fillStyle = "#84cc16";
        ctx.font = "700 15px monospace";
        const price = formatMoney(player.priceLakh);
        ctx.fillText(price, width - 56 - ctx.measureText(price).width, y + 3);
        y += 32;
      }
      y += 12;
    }
  }

  ctx.fillStyle = "#5f6a64";
  ctx.font = "500 13px monospace";
  ctx.fillText("BOUNDARY AUCTION STUDIO · IPL AUCTION ROOM", 44, height - 24);

  const link = document.createElement("a");
  link.download = `${team.code}-${roomId}-squad.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}
