import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const players = JSON.parse(await readFile(path.join(ROOT, "data/player-pool.json"), "utf8"));
const manifest = JSON.parse(await readFile(path.join(ROOT, "data/player-images/index.json"), "utf8"));
const playerIds = new Set(players.map((player) => player.id));
const issues = [];
const warnings = [];
let imageCount = 0;
let downloadedCount = 0;
const digests = new Set();

for (const [id, record] of Object.entries(manifest.players || {})) {
  if (!playerIds.has(id)) issues.push(`Unknown player ID in manifest: ${id}`);
  const images = record.images || [];
  if (images.length > 5) issues.push(`${id} has ${images.length} images (maximum is 5).`);
  const ranks = new Set();
  for (const image of images) {
    imageCount += 1;
    if (ranks.has(image.rank)) issues.push(`${id} has duplicate image rank ${image.rank}.`);
    ranks.add(image.rank);
    const isAdminLocalUpload = image.provider === "Admin Upload" && Boolean(image.localUrl);
    if (!isAdminLocalUpload && !String(image.previewUrl || "").startsWith("https://")) {
      issues.push(`${id} rank ${image.rank} has a non-HTTPS preview URL.`);
    }
    if (!isAdminLocalUpload && !image.sourceUrl) issues.push(`${id} rank ${image.rank} has no source page URL.`);
    if (!image.license) warnings.push(`${id} rank ${image.rank} has no license description.`);
    if (image.sha256) {
      if (digests.has(image.sha256)) warnings.push(`Duplicate image content hash: ${image.sha256}`);
      digests.add(image.sha256);
    }
    if (image.localUrl) {
      downloadedCount += 1;
      const expectedPrefix = `/player-images/${id}/`;
      if (!image.localUrl.startsWith(expectedPrefix) || image.localUrl.includes("..")) {
        issues.push(`${id} has an unsafe localUrl: ${image.localUrl}`);
      } else {
        const diskPath = path.join(ROOT, "apps/web/public", image.localUrl.replace(/^\//, ""));
        try { await access(diskPath); }
        catch { issues.push(`${id} local asset does not exist: ${image.localUrl}`); }
      }
      if (!image.verifiedLicense) warnings.push(`${id} has a locally cached image with unverified license metadata; review before publishing.`);
    }
  }
}

for (const player of players) {
  const row = manifest.players?.[player.id];
  if (!row) {
    issues.push(`Missing manifest row for canonical player: ${player.id}`);
  } else if (row.playerName !== player.name) {
    issues.push(`Player name mismatch for ${player.id}: manifest="${row.playerName}" pool="${player.name}"`);
  }
}

const stockAssetPath = path.join(ROOT, "apps/web/public/player-images/_stock/no-image-available.webp");
try { await access(stockAssetPath); }
catch { issues.push("Missing stock fallback portrait: apps/web/public/player-images/_stock/no-image-available.webp"); }

console.log(`Canonical players: ${players.length}`);
console.log(`Manifest player rows: ${Object.keys(manifest.players || {}).length}`);
console.log(`Image candidates: ${imageCount}`);
console.log(`Local image files: ${downloadedCount}`);
console.log(`Image totals recorded by scraper: ${JSON.stringify(manifest.totals || {})}`);
if (warnings.length) {
  console.log(`\nWarnings (${warnings.length}):`);
  for (const warning of warnings.slice(0, 30)) console.log(`- ${warning}`);
}
if (issues.length) {
  console.error(`\nValidation failed (${issues.length}):`);
  for (const issue of issues.slice(0, 50)) console.error(`- ${issue}`);
  process.exitCode = 1;
} else {
  console.log("\nPlayer image manifest validation passed.");
}
