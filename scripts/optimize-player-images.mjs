#!/usr/bin/env node
import { createHash } from "node:crypto";
import { access, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_PATH = path.join(ROOT, "data/player-images/index.json");
const WEB_PUBLIC = path.join(ROOT, "apps/web/public");
const MAX_WIDTH = 320;
const MAX_HEIGHT = 384;
const WEBP_QUALITY = 80;

function computeTotals(playersMap) {
  const records = Object.values(playersMap || {});
  return {
    players: records.length,
    completed: records.filter((item) => item.status === "complete" || item.status === "partial").length,
    withImages: records.filter((item) => (item.images || []).length > 0).length,
    downloaded: records.reduce(
      (sum, item) => sum + (item.images || []).filter((image) => Boolean(image.localUrl)).length,
      0,
    ),
    pending: records.filter((item) => item.status === "pending").length,
    failed: records.filter((item) => item.status === "failed").length,
  };
}

async function optimizeBufferToWebp(inputBuffer) {
  const instance = sharp(inputBuffer, { failOn: "none" }).rotate();
  const meta = await instance.metadata();
  const resized = instance.resize({
    width: MAX_WIDTH,
    height: MAX_HEIGHT,
    fit: "inside",
    withoutEnlargement: true,
  });
  const webpBuffer = await resized
    .webp({ quality: WEBP_QUALITY, alphaQuality: 90, effort: 5, smartSubsample: true })
    .toBuffer({ resolveWithObject: true });

  const alreadyCompactWebp =
    meta.format === "webp" &&
    (meta.width || 0) <= MAX_WIDTH &&
    (meta.height || 0) <= MAX_HEIGHT &&
    inputBuffer.byteLength <= webpBuffer.data.byteLength;

  if (alreadyCompactWebp) {
    return {
      buffer: inputBuffer,
      width: meta.width || webpBuffer.info.width,
      height: meta.height || webpBuffer.info.height,
    };
  }
  return {
    buffer: webpBuffer.data,
    width: webpBuffer.info.width,
    height: webpBuffer.info.height,
  };
}

const manifest = JSON.parse(await readFile(MANIFEST_PATH, "utf8"));
let beforeBytes = 0;
let afterBytes = 0;
let convertedCount = 0;
let keptCount = 0;
const unlinks = [];

for (const [playerId, record] of Object.entries(manifest.players || {})) {
  for (const image of record.images || []) {
    if (!image.localUrl) continue;
    const rel = image.localUrl.replace(/^\//, "");
    const absPath = path.join(WEB_PUBLIC, rel);
    const original = await readFile(absPath);
    beforeBytes += original.byteLength;

    const { buffer: outBuffer, width, height } = await optimizeBufferToWebp(original);
    afterBytes += outBuffer.byteLength;

    const digest = createHash("sha256").update(outBuffer).digest("hex");
    const origBase = path.basename(rel, path.extname(rel));
    const slotPrefix = origBase.includes("-") ? origBase.split("-")[0] : "01";
    const nextFileName = `${slotPrefix}-${digest.slice(0, 10)}.webp`;
    const nextLocalUrl = `/player-images/${playerId}/${nextFileName}`;
    const nextAbsPath = path.join(WEB_PUBLIC, nextLocalUrl.replace(/^\//, ""));

    await writeFile(nextAbsPath, outBuffer);
    if (absPath !== nextAbsPath) {
      unlinks.push(absPath);
      convertedCount += 1;
    } else if (outBuffer.byteLength < original.byteLength) {
      convertedCount += 1;
    } else {
      keptCount += 1;
    }

    const oldLocalUrl = image.localUrl;
    image.localUrl = nextLocalUrl;
    if (image.provider === "Admin Upload" || image.previewUrl === oldLocalUrl) {
      image.previewUrl = nextLocalUrl;
    }
    if (image.sourceUrl === oldLocalUrl) {
      image.sourceUrl = nextLocalUrl;
    }
    image.width = width;
    image.height = height;
    image.sha256 = digest;
    image.fileBytes = outBuffer.byteLength;
  }
}

for (const oldPath of unlinks) {
  await unlink(oldPath).catch(() => {});
}

// Optimize stock "No Image Available" portrait to lightweight WebP as well
const stockPng = path.join(WEB_PUBLIC, "player-images/_stock/no-image-available.png");
const stockWebp = path.join(WEB_PUBLIC, "player-images/_stock/no-image-available.webp");
let stockExists = false;
try {
  await access(stockPng);
  stockExists = true;
} catch { /* check webp */ }

if (stockExists) {
  const rawStock = await readFile(stockPng);
  beforeBytes += rawStock.byteLength;
  const { buffer: webpStock } = await optimizeBufferToWebp(rawStock);
  afterBytes += webpStock.byteLength;
  await writeFile(stockWebp, webpStock);
  await unlink(stockPng).catch(() => {});
  console.log(`Stock portrait compressed: ${(rawStock.byteLength / 1024).toFixed(1)} KB -> ${(webpStock.byteLength / 1024).toFixed(1)} KB`);
} else {
  const existingWebp = await readFile(stockWebp);
  beforeBytes += existingWebp.byteLength;
  afterBytes += existingWebp.byteLength;
}

manifest.generatedAt = new Date().toISOString();
manifest.totals = computeTotals(manifest.players);
const tmpManifest = `${MANIFEST_PATH}.tmp`;
await writeFile(tmpManifest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
await rename(tmpManifest, MANIFEST_PATH);

const savedPct = beforeBytes > 0 ? (((beforeBytes - afterBytes) / beforeBytes) * 100).toFixed(1) : "0.0";
console.log(
  `Optimized ${convertedCount + keptCount} player images (${convertedCount} compressed/converted, ${keptCount} already optimal).`,
);
console.log(
  `Total size: ${(beforeBytes / (1024 * 1024)).toFixed(2)} MB -> ${(afterBytes / (1024 * 1024)).toFixed(2)} MB (-${savedPct}%)`,
);
