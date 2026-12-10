import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import sharp from "sharp";
import { isSafeWebhookUrl } from "../auction/rules.js";

export type CompactPlayerImage = {
  url: string;
  sourceUrl: string;
  provider: string;
  attribution: string;
  isCutout?: boolean;
};

let cachedManifestPath = "";
let cachedMtimeMs = -1;
let cachedManifest: PlayerImageManifest | null = null;
let cachedCompactMap = new Map<string, CompactPlayerImage>();
let cachedCompactNameMap = new Map<string, CompactPlayerImage>();

/** Normalizes player IDs and display names for resilient name-to-image lookup. */
export function normalizePlayerLookupKey(value: string): string {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export type ImageReviewAction = "set-primary" | "approve" | "reject";

export interface ManifestImage {
  rank: number;
  provider: string;
  title: string;
  previewUrl: string;
  localUrl: string | null;
  sourceUrl: string;
  sourceName: string;
  license: string;
  licenseUrl: string;
  attribution: string;
  verifiedLicense: boolean;
  reviewStatus?: "approved" | "pending";
  width: number | null;
  height: number | null;
  sha256: string | null;
  fileBytes?: number | null;
  downloadStatus: string;
  relevanceScore: number;
}

export interface ManifestPlayerRecord {
  playerId: string;
  playerName: string;
  status: string;
  images: ManifestImage[];
  updatedAt?: string | null;
  error?: string | null;
}

export interface PlayerImageManifest {
  schemaVersion?: number;
  generatedAt: string | null;
  providerOrder?: string[];
  policy?: Record<string, unknown>;
  totals: {
    players: number;
    completed: number;
    withImages: number;
    downloaded: number;
    pending: number;
    failed: number;
  };
  players: Record<string, ManifestPlayerRecord>;
}

/** Recomputes manifest summary totals from player records. */
export function computeManifestTotals(playersMap: Record<string, ManifestPlayerRecord>) {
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

/** Detects JPEG, PNG, or WebP magic bytes and returns a normalized file extension or null. */
export function detectImageFormat(buffer: Buffer): "jpg" | "png" | "webp" | null {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpg";
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

function finalizeRecordSlots(
  manifest: PlayerImageManifest,
  record: ManifestPlayerRecord,
  images: ManifestImage[],
): { record: ManifestPlayerRecord; droppedLocalUrls: string[] } {
  const kept = images.slice(0, 5);
  const dropped = images.slice(5);
  const droppedLocalUrls = dropped.map((img) => img.localUrl).filter((url): url is string => Boolean(url));
  record.images = kept.map((image, idx) => ({ ...image, rank: idx + 1 }));
  record.status = record.images.length >= 5 ? "complete" : record.images.length > 0 ? "partial" : "failed";
  record.error = record.images.length > 0 ? null : "No reusable cricket photo candidates stored for this player.";
  record.updatedAt = new Date().toISOString();
  manifest.totals = computeManifestTotals(manifest.players);
  return { record, droppedLocalUrls };
}

/** Ensures a manifest record exists for any canonical player before adding or editing custom photos. */
export function ensurePlayerRecord(
  manifest: PlayerImageManifest,
  playerId: string,
  playerName: string,
): ManifestPlayerRecord {
  if (!manifest.players) manifest.players = {};
  if (!manifest.players[playerId]) {
    manifest.players[playerId] = {
      playerId,
      playerName,
      status: "pending",
      images: [],
      updatedAt: null,
    };
  }
  return manifest.players[playerId];
}

async function compressUpload(rawBuffer: Buffer) {
  const pipeline = sharp(rawBuffer, { failOn: "error", limitInputPixels: 16_000_000 });
  const info = await pipeline.metadata();
  if (!info.width || !info.height || info.width > 8192 || info.height > 8192 || (info.pages ?? 1) > 1) {
    throw new Error("Image dimensions or page count exceed the allowed limit.");
  }
  const encoded = await pipeline.rotate().resize({ width: 320, height: 384, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 80, alphaQuality: 90, effort: 4 }).toBuffer({ resolveWithObject: true });
  return { buffer: encoded.data, format: "webp" as const, width: encoded.info.width, height: encoded.info.height };
}

/** Saves an uploaded image buffer into public/player-images/<playerId>/ as lightweight WebP and promotes it to rank 1. */
export async function applyCustomImageUpload(
  manifest: PlayerImageManifest,
  webPublicRoot: string,
  playerId: string,
  playerName: string,
  fileBuffer: Buffer,
  originalName = "upload",
): Promise<{ record: ManifestPlayerRecord; droppedLocalUrls: string[] }> {
  const detectedFormat = detectImageFormat(fileBuffer);
  if (!detectedFormat) throw new Error("Unsupported image format. Upload a valid JPG, PNG, or WebP file.");

  const { buffer: finalBuffer, format, width, height } = await compressUpload(fileBuffer);
  const digest = createHash("sha256").update(finalBuffer).digest("hex");
  const filename = `custom-${digest.slice(0, 10)}.${format}`;
  const playerDir = path.resolve(webPublicRoot, "player-images", playerId);
  const resolvedRoot = path.resolve(webPublicRoot);
  if (!playerDir.startsWith(resolvedRoot + path.sep)) throw new Error("Invalid player storage directory.");

  await mkdir(playerDir, { recursive: true });
  await writeFile(path.join(playerDir, filename), finalBuffer);

  const localUrl = `/player-images/${playerId}/${filename}`;
  const record = ensurePlayerRecord(manifest, playerId, playerName);
  const cleanTitle = path.basename(originalName || filename).slice(0, 80) || filename;

  const newImage: ManifestImage = {
    rank: 1,
    provider: "Admin Upload",
    title: cleanTitle,
    previewUrl: localUrl,
    localUrl,
    sourceUrl: localUrl,
    sourceName: "Admin Upload",
    license: "Admin Uploaded",
    licenseUrl: "",
    attribution: "Uploaded by Auction Admin",
    verifiedLicense: false,
    reviewStatus: "approved",
    width,
    height,
    sha256: digest,
    fileBytes: finalBuffer.byteLength,
    downloadStatus: "uploaded",
    relevanceScore: 999,
  };

  const remaining = (record.images || []).filter((img) => img.localUrl !== localUrl && img.sha256 !== digest);
  return finalizeRecordSlots(manifest, record, [newImage, ...remaining]);
}

/** Adds an HTTPS image URL as the primary (#1) portrait for a player. */
export function applyCustomImageUrl(
  manifest: PlayerImageManifest,
  playerId: string,
  playerName: string,
  imageUrl: string,
  title?: string,
): { record: ManifestPlayerRecord; droppedLocalUrls: string[] } {
  if (!isSafeWebhookUrl(imageUrl.trim())) {
    throw new Error("Enter a valid public https:// image URL.");
  }
  const parsed = new URL(imageUrl.trim());

  const normalizedUrl = parsed.toString();
  const record = ensurePlayerRecord(manifest, playerId, playerName);
  const newImage: ManifestImage = {
    rank: 1,
    provider: "Admin URL",
    title: (title || `${playerName} custom URL`).trim().slice(0, 80),
    previewUrl: normalizedUrl,
    localUrl: null,
    sourceUrl: normalizedUrl,
    sourceName: parsed.hostname,
    license: "Admin Approved URL",
    licenseUrl: "",
    attribution: `Added by Auction Admin (${parsed.hostname})`,
    verifiedLicense: false,
    reviewStatus: "approved",
    width: null,
    height: null,
    sha256: null,
    downloadStatus: "approved-preview",
    relevanceScore: 999,
  };

  const remaining = (record.images || []).filter((img) => img.previewUrl !== normalizedUrl);
  return finalizeRecordSlots(manifest, record, [newImage, ...remaining]);
}

/** Applies a review action (set-primary, approve, or reject) to a player's manifest record. */
export function applyImageReviewAction(
  manifest: PlayerImageManifest,
  playerId: string,
  action: ImageReviewAction,
  rank: number,
): { record: ManifestPlayerRecord; removedLocalUrl: string | null } {
  const record = manifest.players?.[playerId];
  if (!record) throw new Error("Player image record not found.");
  const images = [...(record.images || [])];
  const index = images.findIndex((image) => image.rank === rank);
  if (index === -1) throw new Error(`Image rank ${rank} not found for ${playerId}.`);

  let removedLocalUrl: string | null = null;
  if (action === "set-primary") {
    const [selected] = images.splice(index, 1);
    images.unshift(selected);
  } else if (action === "approve") {
    const target = images[index];
    images[index] = {
      ...target,
      reviewStatus: "approved",
      downloadStatus: target.localUrl ? target.downloadStatus : "approved-preview",
    };
  } else if (action === "reject") {
    const [removed] = images.splice(index, 1);
    removedLocalUrl = removed?.localUrl || null;
  }

  record.images = images.map((image, idx) => ({ ...image, rank: idx + 1 }));
  record.status = record.images.length >= 5 ? "complete" : record.images.length > 0 ? "partial" : "failed";
  record.error = record.images.length > 0 ? null : "Rejected during admin image review.";
  record.updatedAt = new Date().toISOString();
  manifest.totals = computeManifestTotals(manifest.players);

  return { record, removedLocalUrl };
}

function rebuildCompactMaps(manifest: PlayerImageManifest): {
  byId: Map<string, CompactPlayerImage>;
  byName: Map<string, CompactPlayerImage>;
} {
  const byId = new Map<string, CompactPlayerImage>();
  const byName = new Map<string, CompactPlayerImage>();
  for (const [id, record] of Object.entries(manifest.players || {})) {
    const usable = (record.images || []).find(
      (img) => (img.verifiedLicense || img.reviewStatus === "approved" || img.localUrl || img.provider === "TheSportsDB") && (img.localUrl || img.previewUrl),
    );
    if (!usable) continue;
    const entry: CompactPlayerImage = {
      url: usable.localUrl || usable.previewUrl,
      sourceUrl: usable.sourceUrl,
      provider: usable.provider,
      attribution: usable.attribution,
      isCutout: usable.title.toLowerCase().includes("(cutout)"),
    };
    byId.set(id, entry);
    const idKey = normalizePlayerLookupKey(id);
    if (idKey && !byName.has(idKey)) byName.set(idKey, entry);
    const nameKey = normalizePlayerLookupKey(record.playerName);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, entry);
  }
  return { byId, byName };
}

/** Resolves a player's verified compact portrait from exact ID first, then normalized name lookup. */
export function resolveCompactPlayerImage(
  manifest: PlayerImageManifest,
  playerId: string,
  playerName?: string,
): CompactPlayerImage | null {
  const { byId, byName } = rebuildCompactMaps(manifest);
  const direct = byId.get(playerId);
  if (direct) return direct;
  const normalizedId = normalizePlayerLookupKey(playerId);
  if (normalizedId && byName.has(normalizedId)) return byName.get(normalizedId) || null;
  if (playerName) {
    const normalizedName = normalizePlayerLookupKey(playerName);
    if (normalizedName && byName.has(normalizedName)) return byName.get(normalizedName) || null;
  }
  return null;
}

/** Resolves a player's portrait using the in-memory cached manifest maps (by ID or normalized name). */
export function resolveCachedPlayerImage(playerId: string, playerName?: string): CompactPlayerImage | null {
  const direct = cachedCompactMap.get(playerId);
  if (direct) return direct;
  const idKey = normalizePlayerLookupKey(playerId);
  if (idKey && cachedCompactNameMap.has(idKey)) return cachedCompactNameMap.get(idKey) || null;
  if (playerName) {
    const nameKey = normalizePlayerLookupKey(playerName);
    if (nameKey && cachedCompactNameMap.has(nameKey)) return cachedCompactNameMap.get(nameKey) || null;
  }
  return null;
}

export async function loadImageManifest(manifestPath: string): Promise<PlayerImageManifest> {
  try {
    const info = await stat(manifestPath);
    if (cachedManifest && cachedManifestPath === manifestPath && cachedMtimeMs === info.mtimeMs) {
      return cachedManifest;
    }
    const raw = await readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw) as PlayerImageManifest;
    cachedManifestPath = manifestPath;
    cachedMtimeMs = info.mtimeMs;
    cachedManifest = parsed;
    const maps = rebuildCompactMaps(parsed);
    cachedCompactMap = maps.byId;
    cachedCompactNameMap = maps.byName;
    return parsed;
  } catch {
    const raw = await readFile(manifestPath, "utf8");
    return JSON.parse(raw) as PlayerImageManifest;
  }
}

export async function getCompactImageMap(manifestPath: string): Promise<Map<string, CompactPlayerImage>> {
  await loadImageManifest(manifestPath).catch(() => null);
  return cachedCompactMap;
}

export async function saveImageManifest(manifestPath: string, manifest: PlayerImageManifest): Promise<void> {
  manifest.generatedAt = new Date().toISOString();
  manifest.totals = computeManifestTotals(manifest.players);
  const temporaryPath = `${manifestPath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await rename(temporaryPath, manifestPath);
  cachedManifestPath = manifestPath;
  cachedManifest = manifest;
  const maps = rebuildCompactMaps(manifest);
  cachedCompactMap = maps.byId;
  cachedCompactNameMap = maps.byName;
  cachedMtimeMs = (await stat(manifestPath).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs;
}

/** Persist changed startup overrides, without rewriting timestamps on every boot. */
export async function saveImageManifestIfChanged(manifestPath: string, previous: PlayerImageManifest, next: PlayerImageManifest): Promise<boolean> {
  const totals = computeManifestTotals(next.players);
  if (isDeepStrictEqual(previous.players, next.players) && isDeepStrictEqual(previous.totals, totals)) return false;
  await saveImageManifest(manifestPath, next);
  return true;
}

/** Deletes a rejected local cached file only if no other player references it and path is confined. */
export async function collectCustomImageAssets(webPublicRoot: string, record: ManifestPlayerRecord): Promise<Record<string, string>> {
  const assets: Record<string, string> = {};
  for (const image of record.images) {
    const url = image.localUrl;
    if (!url || !url.startsWith("/player-images/" + record.playerId + "/") || !/^custom-[a-f0-9]{10}\.webp$/.test(path.basename(url))) continue;
    const target = path.resolve(webPublicRoot, url.slice(1));
    if (path.dirname(target) !== path.join(webPublicRoot, "player-images", record.playerId)) continue;
    assets[url] = (await readFile(target)).toString("base64");
  }
  return assets;
}

export async function removeUnusedLocalAsset(
  webPublicRoot: string,
  manifest: PlayerImageManifest,
  playerId: string,
  localUrl: string | null,
): Promise<void> {
  if (!localUrl) return;
  const expectedPrefix = `/player-images/${playerId}/`;
  if (!localUrl.startsWith(expectedPrefix) || localUrl.includes("..")) return;
  const stillReferenced = Object.values(manifest.players || {}).some((record) =>
    (record.images || []).some((image) => image.localUrl === localUrl),
  );
  if (stillReferenced) return;
  const resolvedRoot = path.resolve(webPublicRoot);
  const targetPath = path.resolve(resolvedRoot, localUrl.replace(/^\//, ""));
  if (!targetPath.startsWith(resolvedRoot + path.sep)) return;
  await unlink(targetPath).catch(() => {});
}
