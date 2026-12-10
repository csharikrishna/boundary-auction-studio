import type { Franchise, Purchase } from "./types";
import type { ArchiveResult } from "./api";

type CardPlayer=Pick<Purchase,"playerId"|"playerName"|"role"|"priceLakh"|"country"|"isOverseas"|"specialization"> & {primaryImage?:{url:string}|null};
export type SquadCardTeam=Pick<Franchise,"code"|"name"|"color"|"purseLakh"|"spentLakh"|"ownerName"|"playingXI"> & {
  maxSquadSize?:number;maxOverseasPlayers?:number;squad:CardPlayer[];
};
import { formatMoney, getTeamMeta } from "./teams";

function groupByRole(squad: CardPlayer[]) {
  const groups: Array<{ label: string; items: CardPlayer[] }> = [
    { label: "WICKET-KEEPERS", items: [] },
    { label: "BATSMEN", items: [] },
    { label: "ALL-ROUNDERS", items: [] },
    { label: "BOWLERS", items: [] },
  ];
  for (const player of squad) {
    const r = player.role.toLowerCase();
    if (r.includes("wicket") || r.includes("keeper") || r==="wk") groups[0].items.push(player);
    else if (r.includes("all") || r==="ar") groups[2].items.push(player);
    else if (r.includes("bowl")) groups[3].items.push(player);
    else groups[1].items.push(player);
  }
  return groups.filter((g) => g.items.length > 0);
}

function loadCanvasImage(src?: string | null, timeoutMs = 2500): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  const safeSrc = src.startsWith("/") ? src : src.replace(/^https?:\/\/[^/]+(?=\/player-images\/)/, "");
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const done = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    img.onload = () => done(img.naturalWidth > 0 ? img : null);
    img.onerror = () => done(null);
    img.src = safeSrc;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > maxWidth) {
    s = s.slice(0, -1);
  }
  return `${s}…`;
}

/** Renders a broadcast-quality PNG squad sheet Blob with player portraits. */
export async function renderSquadCardBlob(team: SquadCardTeam, roomId: string): Promise<Blob | null> {
  const meta = getTeamMeta(team.code, team);
  const groups = groupByRole(team.squad);
  const xiSet = new Set(team.playingXI || []);

  const colGap = 16;
  const padX = 40;
  const width = 1080;
  const cardW = (width - padX * 2 - colGap) / 2;
  const rowH = 62;
  const rowGap = 10;

  let totalGridH = 0;
  if (!groups.length) {
    totalGridH = 70;
  } else {
    for (const g of groups) {
      const rows = Math.ceil(g.items.length / 2);
      totalGridH += 28 + rows * rowH + Math.max(0, rows - 1) * rowGap + 22;
    }
  }
  const headerH = 216;
  const footerH = 52;
  const height = Math.max(460, headerH + totalGridH + footerH);

  // Pre-load franchise logo + all unique player portraits in parallel before painting.
  const [logoImg, stockImg, playerImages] = await Promise.all([
    loadCanvasImage(meta.logoUrl),
    loadCanvasImage("/player-images/_stock/player-unavailable.webp"),
    Promise.all(
      team.squad.map(async (p) => [p.playerId, await loadCanvasImage(p.primaryImage?.url)] as const),
    ).then((entries) => new Map(entries)),
  ]);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Deep Boundary Navy backdrop
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, "#081427");
  bgGrad.addColorStop(1, "#0d1b33");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Top franchise + gold accent ribbons
  ctx.fillStyle = meta.color;
  ctx.fillRect(0, 0, width, 10);
  ctx.fillStyle = "#eab308";
  ctx.fillRect(0, 10, width, 3);

  // Header panel
  ctx.fillStyle = "#10213d";
  roundRect(ctx, padX, 28, width - padX * 2, 168, 16);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.1)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Franchise emblem / logo
  const logoCx = padX + 54;
  const logoCy = 84;
  ctx.save();
  ctx.beginPath();
  ctx.arc(logoCx, logoCy, 32, 0, Math.PI * 2);
  ctx.fillStyle = meta.color;
  ctx.fill();
  ctx.clip();
  if (logoImg) {
    ctx.drawImage(logoImg, logoCx - 32, logoCy - 32, 64, 64);
  } else {
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 22px system-ui, sans-serif";
    const codeW = ctx.measureText(team.code).width;
    ctx.fillText(team.code, logoCx - codeW / 2, logoCy + 8);
  }
  ctx.restore();

  // Title & manager subtitle
  ctx.fillStyle = "#f8fafc";
  ctx.font = "800 32px system-ui, -apple-system, sans-serif";
  ctx.fillText(truncateText(ctx, team.name, width - padX * 2 - 140), padX + 104, 78);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "500 17px system-ui, sans-serif";
  const owner = team.ownerName ? `Manager: ${team.ownerName}` : "IPL Franchise Squad";
  ctx.fillText(`${owner}   ·   Room ${roomId}   ·   ${team.code}`, padX + 104, 106);

  // KPI & Role summary pills inside header
  const overseas = team.squad.filter((p) => p.isOverseas).length;
  const wk = groups.find((g) => g.label === "WICKET-KEEPERS")?.items.length || 0;
  const bat = groups.find((g) => g.label === "BATSMEN")?.items.length || 0;
  const ar = groups.find((g) => g.label === "ALL-ROUNDERS")?.items.length || 0;
  const bowl = groups.find((g) => g.label === "BOWLERS")?.items.length || 0;
  const pills = [
    `${team.squad.length}${team.maxSquadSize===undefined?"":"/"+team.maxSquadSize} Players`,
    `${overseas}${team.maxOverseasPlayers===undefined?"":"/"+team.maxOverseasPlayers} Overseas`,
    `Spent ${formatMoney(team.spentLakh)}`,
    `Left ${formatMoney(team.purseLakh)}`,
    `WK ${wk} · BAT ${bat} · AR ${ar} · BOWL ${bowl}`,
  ];
  if (xiSet.size > 0) pills.push(`Playing XI (${xiSet.size})`);

  let px = padX + 24;
  const py = 138;
  ctx.font = "700 13px system-ui, sans-serif";
  for (const label of pills) {
    const pw = ctx.measureText(label).width + 20;
    if (px + pw > width - padX - 16) break;
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    roundRect(ctx, px, py, pw, 32, 999);
    ctx.fill();
    ctx.strokeStyle = "rgba(234,179,8,0.35)";
    ctx.stroke();
    ctx.fillStyle = "#f8fafc";
    ctx.fillText(label, px + 10, py + 21);
    px += pw + 8;
  }

  let y = headerH;
  if (!groups.length) {
    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 18px system-ui, sans-serif";
    ctx.fillText("No players signed yet.", padX, y + 20);
  } else {
    for (const group of groups) {
      // Group heading
      ctx.fillStyle = "#eab308";
      ctx.font = "800 13px ui-monospace, SFMono-Regular, monospace";
      ctx.fillText(`${group.label} (${group.items.length})`, padX, y + 14);
      y += 28;

      group.items.forEach((player, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const cx = padX + col * (cardW + colGap);
        const cy = y + row * (rowH + rowGap);
        const inXI = xiSet.has(player.playerId);

        // Card container
        ctx.fillStyle = inXI ? "#14294c" : "#10203b";
        roundRect(ctx, cx, cy, cardW, rowH, 12);
        ctx.fill();
        ctx.strokeStyle = inXI ? "rgba(234,179,8,0.65)" : "rgba(255,255,255,0.09)";
        ctx.lineWidth = inXI ? 1.5 : 1;
        ctx.stroke();

        // Circular portrait
        const imgCx = cx + 31;
        const imgCy = cy + rowH / 2;
        const portrait = playerImages.get(player.playerId) || stockImg;
        ctx.save();
        ctx.beginPath();
        ctx.arc(imgCx, imgCy, 21, 0, Math.PI * 2);
        ctx.fillStyle = "#1e293b";
        ctx.fill();
        ctx.clip();
        if (portrait) {
          const scale = Math.max(42 / portrait.naturalWidth, 42 / portrait.naturalHeight);
          const dw = portrait.naturalWidth * scale;
          const dh = portrait.naturalHeight * scale;
          ctx.drawImage(portrait, imgCx - dw / 2, imgCy - dh * 0.38, dw, dh);
        } else {
          ctx.fillStyle = meta.color;
          ctx.fillRect(imgCx - 21, imgCy - 21, 42, 42);
          ctx.fillStyle = "#ffffff";
          ctx.font = "800 14px system-ui, sans-serif";
          const initials = player.playerName.slice(0, 2).toUpperCase();
          ctx.fillText(initials, imgCx - ctx.measureText(initials).width / 2, imgCy + 5);
        }
        ctx.restore();

        // Portrait ring
        ctx.beginPath();
        ctx.arc(imgCx, imgCy, 21, 0, Math.PI * 2);
        ctx.strokeStyle = inXI ? "#eab308" : "rgba(255,255,255,0.22)";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Price on right
        const priceText = formatMoney(player.priceLakh);
        ctx.font = "800 15px ui-monospace, SFMono-Regular, monospace";
        const priceW = ctx.measureText(priceText).width;
        ctx.fillStyle = "#fbbf24";
        ctx.fillText(priceText, cx + cardW - 14 - priceW, cy + 36);

        // Name + tags on left
        const textX = cx + 62;
        const maxNameW = cardW - 62 - priceW - 24;
        const tags = [player.isOverseas ? "OS" : null, inXI ? "XI" : null].filter(Boolean).join(" · ");
        ctx.fillStyle = "#f8fafc";
        ctx.font = "700 15px system-ui, sans-serif";
        ctx.fillText(truncateText(ctx, player.playerName, maxNameW), textX, cy + 27);

        ctx.fillStyle = "#94a3b8";
        ctx.font = "500 12px system-ui, sans-serif";
        const sub = [player.country, player.specialization || player.role, tags].filter(Boolean).join(" · ");
        ctx.fillText(truncateText(ctx, sub, maxNameW), textX, cy + 46);
      });

      const rows = Math.ceil(group.items.length / 2);
      y += rows * rowH + Math.max(0, rows - 1) * rowGap + 22;
    }
  }

  // Footer
  ctx.fillStyle = "#64748b";
  ctx.font = "600 12px ui-monospace, SFMono-Regular, monospace";
  ctx.fillText(
    `BOUNDARY AUCTION STUDIO · ROOM ${roomId} · OFFICIAL FRANCHISE SQUAD SHEET`,
    padX,
    height - 20,
  );

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/png"));
}

/** Generates and downloads a broadcast-quality PNG squad sheet with player portraits. */
export async function downloadSquadCardPng(team: SquadCardTeam, roomId: string): Promise<void> {
  const blob = await renderSquadCardBlob(team, roomId);
  if (!blob) throw new Error("Unable to generate squad image.");
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = `${team.code}-${roomId}-squad.png`;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Text/vector only: no image requests, CORS dependency, credentials or hidden game state.
export async function renderResultCardBlob(data:ArchiveResult):Promise<Blob>{
  const rows=data.rankings.filter(r=>r.rank>0);
  const result=data.result;
  const title=result?.outcome==="champion"?"AUCTION CHAMPION":result?.outcome==="shared_champion"?"SHARED CHAMPIONS":result?.outcome==="early_finish"?"PROVISIONAL LEADERS":result?.outcome==="no_contest"?"NO CONTEST":"HISTORICAL STANDINGS";
  const leads=(result?.leaderCodes??[]).map(code=>data.rankings.find(r=>r.code===code)).filter(r=>r!==undefined);
  const canvas=document.createElement("canvas");canvas.width=1080;canvas.height=420+Math.max(1,leads.length)*64+Math.max(1,rows.length)*54;
  const ctx=canvas.getContext("2d");if(!ctx)throw new Error("Image generation is unavailable.");
  ctx.fillStyle="#081427";ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle="#eab308";ctx.fillRect(0,0,1080,12);
  ctx.font="700 26px system-ui";ctx.fillText("BOUNDARY AUCTION STUDIO",60,70);
  ctx.fillStyle="#94a3b8";ctx.font="500 23px system-ui";ctx.fillText("Room "+data.roomId+" · "+data.mode.toUpperCase(),60,110);
  ctx.fillStyle="#f8fafc";ctx.font="800 48px system-ui";ctx.fillText(title,60,185);
  let y=248;
  for(const lead of leads){ctx.font="700 32px system-ui";ctx.fillStyle="#facc15";ctx.fillText(truncateText(ctx,lead.name,760),60,y);ctx.textAlign="right";ctx.fillText(lead.score.toFixed(1)+"/100",1020,y);ctx.textAlign="left";y+=64;}
  if(!leads.length){ctx.font="500 26px system-ui";ctx.fillStyle="#cbd5e1";ctx.fillText("No championship leader recorded",60,y);y+=64;}
  ctx.fillStyle="#cbd5e1";ctx.font="700 24px system-ui";ctx.fillText("FINAL STANDINGS",60,y+26);y+=48;
  for(const row of rows){ctx.fillStyle="#142540";ctx.fillRect(60,y,960,46);ctx.fillStyle="#f8fafc";ctx.font="600 25px system-ui";ctx.fillText("#"+row.rank+"  "+truncateText(ctx,row.name,760),76,y+31);ctx.textAlign="right";ctx.fillText(row.score.toFixed(1),1004,y+31);ctx.textAlign="left";y+=54;}
  if(!rows.length){ctx.fillStyle="#cbd5e1";ctx.font="500 24px system-ui";ctx.fillText("No ranked franchises",60,y+30);}
  ctx.fillStyle="#94a3b8";ctx.font="500 20px system-ui";ctx.fillText("Auction-building scores · not real match predictions",60,canvas.height-50);
  const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/png"));
  if(!blob)throw new Error("Unable to generate result image.");
  return blob;
}

export async function downloadResultCardPng(data:ArchiveResult):Promise<void>{
  const blob=await renderResultCardBlob(data);
  const url=URL.createObjectURL(blob);
  const link=document.createElement("a");link.download="Boundary-"+data.roomId+"-results.png";link.href=url;
  document.body.appendChild(link);try{link.click();}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
