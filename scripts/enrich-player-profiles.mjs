#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT_FILE = path.join(ROOT, "data", "auction-snapshot.json");
const OUTPUT_FILE = path.join(ROOT, "data", "player-profiles.json");
const WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadContact() {
  try {
    const text = readFileSync(path.join(ROOT, ".env"), "utf8");
    const m = text.match(/^\s*IMAGE_SCRAPER_CONTACT\s*=\s*(.+)\s*$/m);
    if (m) return m[1].replace(/^(["'])(.*)\1$/, "$2").trim();
  } catch { /* ignore */ }
  return "boundary-auction-studio@local";
}

const CONTACT = loadContact();
const USER_AGENT = `BoundaryAuctionStudio/0.2.1 (${CONTACT}) Node.js cricket-profile-enricher`;

function cleanWikiValue(raw = "") {
  return String(raw)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, " ")
    .replace(/<ref[^>]*\/>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\{\{[^}]*\}\}/g, " ")
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, "$1")
    .replace(/['"\[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyBowling(rawBowl = "") {
  const b = rawBowl.toLowerCase();
  if (!b || b === "—" || b === "-") return { bowlingStyle: null, bowlingCategory: null };

  const arm = b.includes("left") ? "Left-arm" : b.includes("right") ? "Right-arm" : "";
  if (b.includes("leg break") || b.includes("leg-break") || b.includes("leg spin") || b.includes("googly")) {
    return { bowlingStyle: `${arm ? `${arm} ` : ""}Leg-spin`.trim(), bowlingCategory: "Leg-spin" };
  }
  if (b.includes("left-arm unorthodox") || b.includes("wrist spin") || b.includes("chinaman")) {
    return { bowlingStyle: "Left-arm Wrist-spin", bowlingCategory: "Left-arm Wrist-spin" };
  }
  if (b.includes("slow left-arm orthodox") || (b.includes("left") && b.includes("orthodox"))) {
    return { bowlingStyle: "Left-arm Orthodox", bowlingCategory: "Left-arm Orthodox" };
  }
  if (b.includes("off break") || b.includes("off-break") || b.includes("off spin") || b.includes("off-spin")) {
    return { bowlingStyle: `${arm ? `${arm} ` : ""}Off-spin`.trim(), bowlingCategory: "Off-spin" };
  }
  if (b.includes("fast-medium") || b.includes("fast medium")) {
    return { bowlingStyle: `${arm ? `${arm} ` : ""}Fast-medium (Seam)`.trim(), bowlingCategory: "Fast · Seam" };
  }
  if (b.includes("fast") || b.includes("pace")) {
    return { bowlingStyle: `${arm ? `${arm} ` : ""}Fast (Seam / Swing)`.trim(), bowlingCategory: "Fast · Seam/Swing" };
  }
  if (b.includes("medium-fast") || b.includes("medium fast")) {
    return { bowlingStyle: `${arm ? `${arm} ` : ""}Medium-fast (Swing)`.trim(), bowlingCategory: "Fast · Swing" };
  }
  if (b.includes("medium")) {
    return { bowlingStyle: `${arm ? `${arm} ` : ""}Medium Pace`.trim(), bowlingCategory: "Medium Pace" };
  }
  if (b.includes("spin")) {
    return { bowlingStyle: `${arm ? `${arm} ` : ""}Spin`.trim(), bowlingCategory: "Spin" };
  }
  return { bowlingStyle: rawBowl.slice(0, 48), bowlingCategory: null };
}

function classifyBatting(rawBat = "") {
  const b = rawBat.toLowerCase();
  if (b.includes("left")) return "Left-handed";
  if (b.includes("right")) return "Right-handed";
  return null;
}

function buildSpecialization(player, battingStyle, bowlingCategory, rawRole = "") {
  const roleLower = player.role.toLowerCase();
  const wikiRoleLower = rawRole.toLowerCase();
  const batTag = battingStyle === "Left-handed" ? "LHB" : battingStyle === "Right-handed" ? "RHB" : "";

  if (roleLower.includes("wicket") || roleLower.includes("keeper")) {
    return [batTag || "Keeper", "Wicketkeeper-Batter"].filter(Boolean).join(" · ");
  }
  if (roleLower.includes("all")) {
    const style = bowlingCategory
      ? (bowlingCategory.includes("spin") || bowlingCategory.includes("Orthodox") || bowlingCategory.includes("Spin")
        ? `Spin All-Rounder (${bowlingCategory})`
        : `Pace All-Rounder (${bowlingCategory})`)
      : "All-Rounder";
    return [batTag, style].filter(Boolean).join(" · ");
  }
  if (roleLower.includes("bowl")) {
    if (bowlingCategory) return bowlingCategory;
    return "Specialist Bowler";
  }
  if (wikiRoleLower.includes("opener") || wikiRoleLower.includes("opening")) {
    return [batTag, "Opener"].filter(Boolean).join(" · ");
  }
  if (wikiRoleLower.includes("top order") || wikiRoleLower.includes("top-order")) {
    return [batTag, "Top-order Batter"].filter(Boolean).join(" · ");
  }
  if (wikiRoleLower.includes("middle order") || wikiRoleLower.includes("middle-order")) {
    return [batTag, "Middle-order Batter"].filter(Boolean).join(" · ");
  }
  return [batTag, "Specialist Batter"].filter(Boolean).join(" · ");
}

function computeLastLoScore(player, purchase) {
  let score = 48;
  if (player.isCapped) score += 16;
  if (player.set.toLowerCase().includes("marquee")) score += 14;
  else if (player.basePrice >= 150) score += 10;
  else if (player.basePrice >= 100) score += 6;
  else if (player.basePrice >= 50) score += 3;

  if (purchase) {
    score += Math.min(18, Math.round(Math.sqrt(purchase.priceCrore) * 3.8));
    score += Math.min(4, Math.round(purchase.bidCount * 0.15));
  } else if (player.auctionStatus === "unsold") {
    score -= 4;
  }
  return Math.max(35, Math.min(99, Math.round(score)));
}

async function fetchInfoboxBatch(titles) {
  const params = new URLSearchParams({
    action: "query",
    titles: titles.join("|"),
    prop: "revisions|description",
    rvprop: "content",
    rvsection: "0",
    redirects: "1",
    format: "json",
    formatversion: "2",
  });
  const response = await fetch(`${WIKIPEDIA_API}?${params}`, {
    headers: { "User-Agent": USER_AGENT, "Api-User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) return [];
  const data = await response.json();
  return data?.query?.pages || [];
}

async function main() {
  const snapshot = JSON.parse(await readFile(SNAPSHOT_FILE, "utf8"));
  const purchaseById = new Map(snapshot.purchases.map((p) => [p.playerId, p]));
  const wikiByName = new Map();

  const players = snapshot.players;
  const batchSize = 25;
  for (let i = 0; i < players.length; i += batchSize) {
    const chunk = players.slice(i, i + batchSize);
    const titles = chunk.map((p) => p.name);
    const pages = await fetchInfoboxBatch(titles).catch(() => []);
    for (const page of pages) {
      if (page.missing) continue;
      const content = page.revisions?.[0]?.content || "";
      const desc = String(page.description || "").toLowerCase();
      if (!content.toLowerCase().includes("cricket") && !desc.includes("cricket")) continue;
      const batRaw = cleanWikiValue(content.match(/\|\s*batting\s*=\s*([^\n|}]+)/i)?.[1] || "");
      const bowlRaw = cleanWikiValue(content.match(/\|\s*bowling\s*=\s*([^\n|}]+)/i)?.[1] || "");
      const roleRaw = cleanWikiValue(content.match(/\|\s*role\s*=\s*([^\n|}]+)/i)?.[1] || "");
      wikiByName.set(page.title.toLowerCase(), { batRaw, bowlRaw, roleRaw });
    }
    // Check cricketer disambiguation for players missing direct article
    const missingNames = chunk
      .filter((p) => !wikiByName.has(p.name.toLowerCase()))
      .map((p) => `${p.name} (cricketer)`);
    if (missingNames.length) {
      await sleep(450);
      const disambigPages = await fetchInfoboxBatch(missingNames).catch(() => []);
      for (const page of disambigPages) {
        if (page.missing) continue;
        const content = page.revisions?.[0]?.content || "";
        const baseName = page.title.replace(/\s*\(cricketer\)$/i, "").toLowerCase();
        const batRaw = cleanWikiValue(content.match(/\|\s*batting\s*=\s*([^\n|}]+)/i)?.[1] || "");
        const bowlRaw = cleanWikiValue(content.match(/\|\s*bowling\s*=\s*([^\n|}]+)/i)?.[1] || "");
        const roleRaw = cleanWikiValue(content.match(/\|\s*role\s*=\s*([^\n|}]+)/i)?.[1] || "");
        wikiByName.set(baseName, { batRaw, bowlRaw, roleRaw });
      }
    }
    await sleep(450);
  }

  const profiles = {};
  let enrichedWikiCount = 0;
  for (const player of players) {
    const wiki = wikiByName.get(player.name.toLowerCase());
    if (wiki && (wiki.batRaw || wiki.bowlRaw)) enrichedWikiCount += 1;
    const battingStyle = classifyBatting(wiki?.batRaw || "");
    const { bowlingStyle, bowlingCategory } = classifyBowling(wiki?.bowlRaw || "");
    const specialization = buildSpecialization(player, battingStyle, bowlingCategory, wiki?.roleRaw || "");
    const purchase = purchaseById.get(player.id);
    const lastLoScore = computeLastLoScore(player, purchase);

    profiles[player.id] = {
      battingStyle,
      bowlingStyle,
      bowlingCategory,
      specialization,
      lastLoScore,
      lastAuctionPriceLakh: purchase ? purchase.priceLakh : null,
      lastAuctionTeamCode: purchase ? purchase.teamCode : null,
      lastAuctionBidCount: purchase ? purchase.bidCount : 0,
      lastAuctionStatus: player.auctionStatus || (purchase ? "sold" : "not-reached"),
    };
  }

  await writeFile(
    OUTPUT_FILE,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), count: Object.keys(profiles).length, enrichedFromWikipedia: enrichedWikiCount, profiles }, null, 2)}\n`,
    "utf8",
  );
  console.log(`Enriched ${Object.keys(profiles).length} player profiles (${enrichedWikiCount} with Wikipedia batting/bowling metadata).`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
