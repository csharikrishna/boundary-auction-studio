#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isReusableLicense, normalizeText, prioritizeCandidates, rankCandidates } from "./lib/image-ranking.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLAYER_FILE = path.join(ROOT, "data", "player-pool.json");
const MANIFEST_FILE = path.join(ROOT, "data", "player-images", "index.json");
const PUBLIC_IMAGE_ROOT = path.join(ROOT, "apps", "web", "public", "player-images");
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php";
const WIKIDATA_SPARQL = "https://query.wikidata.org/sparql";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadRootEnv() {
  // Small .env reader avoids adding a root-level runtime dependency to the CLI.
  try {
    const text = readFileSync(path.join(ROOT, ".env"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match || process.env[match[1]] !== undefined) continue;
      process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  } catch { /* .env is optional */ }
}
loadRootEnv();

function parseArgs(argv) {
  const options = { limit: Infinity, start: 0, player: "", force: false, maxImages: 5, delayMs: 450, dryRun: false, includeUnverified: process.env.IMAGE_ALLOW_UNVERIFIED_DOWNLOAD === "true" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--all") options.limit = Infinity;
    else if (arg === "--force") options.force = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--include-unverified") options.includeUnverified = true;
    else if (arg === "--limit") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1) throw new Error("--limit must be a positive integer.");
      options.limit = value;
    }
    else if (arg === "--start") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 0) throw new Error("--start must be a non-negative integer.");
      options.start = value;
    }
    else if (arg === "--player") options.player = String(argv[++i] || "");
    else if (arg === "--max-images") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1 || value > 5) throw new Error("--max-images must be an integer from 1 to 5.");
      options.maxImages = value;
    }
    else if (arg === "--delay-ms") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 350) throw new Error("--delay-ms must be an integer of at least 350.");
      options.delayMs = value;
    }
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

class Semaphore {
  constructor(max) { this.max = Math.max(1, Math.min(3, max)); this.active = 0; this.waiters = []; }
  async run(fn) {
    if (this.active >= this.max) await new Promise((resolve) => this.waiters.push(resolve));
    this.active += 1;
    try { return await fn(); }
    finally { this.active -= 1; this.waiters.shift()?.(); }
  }
}

class RequestGate {
  constructor(delayMs) { this.delayMs = delayMs; this.last = 0; this.tail = Promise.resolve(); }
  async wait() {
    const turn = this.tail.then(async () => {
      const jitter = Math.floor(Math.random() * 250);
      const waitMs = Math.max(0, this.last + this.delayMs + jitter - Date.now());
      if (waitMs) await sleep(waitMs);
      this.last = Date.now();
    });
    this.tail = turn.catch(() => {});
    await turn;
  }
}

const semaphore = new Semaphore(3);
let gate;
let sportsDbGate;
const userAgent = () => {
  const contact = process.env.IMAGE_SCRAPER_CONTACT;
  if (!contact) throw new Error("Set IMAGE_SCRAPER_CONTACT in .env (email or project URL) before using Wikimedia APIs.");
  return `BoundaryAuctionStudio/0.2.1 (${contact}) Node.js image-enrichment-worker`;
};

async function fetchJson(url, { wikimedia = false, sportsDb = false, attempts = 5, headers = {} } = {}) {
  return semaphore.run(async () => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (wikimedia) await gate.wait();
      if (sportsDb && sportsDbGate) await sportsDbGate.wait();
      const response = await fetch(url, {
        headers: wikimedia
          ? { "User-Agent": userAgent(), "Api-User-Agent": userAgent(), Accept: "application/json", ...headers }
          : { Accept: "application/json", ...headers },
        signal: AbortSignal.timeout(25000),
      });
      if ((response.status === 429 || response.status === 503) && attempt < attempts - 1) {
        const retryAfter = Number(response.headers.get("retry-after") || 0);
        await sleep(Math.max(retryAfter * 1000, 2000 * (attempt + 1)));
        continue;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(url).hostname}`);
      return response.json();
    }
    throw new Error("Request retries exhausted.");
  });
}

function textFromMetadata(metadata, key) {
  const raw = metadata?.[key]?.value || "";
  return String(raw).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}

function commonsPageToCandidate(page) {
  const info = page.imageinfo?.[0] || {};
  const metadata = info.extmetadata || {};
  const license = textFromMetadata(metadata, "LicenseShortName") || textFromMetadata(metadata, "UsageTerms");
  const artist = textFromMetadata(metadata, "Artist");
  const credit = textFromMetadata(metadata, "Credit");
  const description = textFromMetadata(metadata, "ImageDescription");
  const categories = textFromMetadata(metadata, "Categories");
  return {
    provider: "Wikimedia Commons", title: page.title?.replace(/^File:/, "") || page.title,
    previewUrl: info.thumburl || info.url || "", originalUrl: info.url || "",
    sourceUrl: page.canonicalurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title || "")}`,
    sourceName: "Wikimedia Commons", license, licenseUrl: textFromMetadata(metadata, "LicenseUrl"),
    attribution: [artist, credit].filter(Boolean).join(" · "), description, categories,
    width: Number(info.width || 0), height: Number(info.height || 0), mime: info.mime || "",
    verifiedLicense: isReusableLicense(license),
  };
}

function commonsFileFromUri(uri = "") {
  const match = String(uri).match(/Special:FilePath\/(.+)$/i);
  if (!match) return "";
  try { return decodeURIComponent(match[1]); }
  catch { return match[1]; }
}

async function batchLookupWikidata(players) {
  const map = new Map();
  const chunkSize = 20;
  for (let i = 0; i < players.length; i += chunkSize) {
    const chunk = players.slice(i, i + chunkSize);
    const values = chunk.map((p) => `"${p.name.replace(/"/g, '\\"')}"@en`).join(" ");
    const sparql = `
      SELECT ?name ?image ?commonsCat WHERE {
        VALUES ?name { ${values} }
        ?player wdt:P31 wd:Q5;
                wdt:P106 wd:Q12299841;
                rdfs:label ?name.
        FILTER(EXISTS { ?player wdt:P18 ?img } || EXISTS { ?player wdt:P373 ?cat })
        OPTIONAL { ?player wdt:P18 ?image. }
        OPTIONAL { ?player wdt:P373 ?commonsCat. }
      }
    `;
    try {
      const data = await fetchJson(
        `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(sparql)}`,
        { wikimedia: true, headers: { Accept: "application/sparql-results+json" } },
      );
      for (const row of data?.results?.bindings || []) {
        const key = normalizeText(row.name?.value || "");
        if (!key) continue;
        const entry = map.get(key) || { p18Files: new Set(), commonsCats: new Set() };
        const p18 = commonsFileFromUri(row.image?.value);
        if (p18) entry.p18Files.add(p18);
        if (row.commonsCat?.value) entry.commonsCats.add(row.commonsCat.value);
        map.set(key, entry);
      }
    } catch { /* Non-fatal: per-player Wikipedia & Commons search still proceed */ }
  }
  return map;
}

async function searchCommonsCategory(categoryName) {
  if (!categoryName) return [];
  const normalizedCat = String(categoryName).startsWith("Category:") ? String(categoryName) : `Category:${categoryName}`;
  const params = new URLSearchParams({
    action: "query", generator: "categorymembers", gcmtitle: normalizedCat, gcmnamespace: "6", gcmlimit: "25",
    prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiurlwidth: "720",
    format: "json", formatversion: "2", maxlag: "5",
  });
  const data = await fetchJson(`${COMMONS_API}?${params}`, { wikimedia: true });
  const pages = data?.query?.pages || [];
  return pages
    .map((page) => ({ ...commonsPageToCandidate(page), curatedCategory: true, provider: "Wikimedia Commons (Wikidata Category)" }))
    .filter((candidate) => candidate.previewUrl && ["image/jpeg", "image/png", "image/webp", "image/avif"].includes(candidate.mime.toLowerCase()));
}

async function searchCommons(player, query = `"${player.name}" (cricket OR cricketer OR IPL OR T20 OR ODI OR "Test match" OR BCCI OR ICC)`) {
  const params = new URLSearchParams({
    action: "query", generator: "search", gsrsearch: query, gsrnamespace: "6", gsrlimit: "35",
    prop: "imageinfo", iiprop: "url|size|mime|extmetadata", iiurlwidth: "720",
    format: "json", formatversion: "2", maxlag: "5",
  });
  const data = await fetchJson(`${COMMONS_API}?${params}`, { wikimedia: true });
  const pages = data?.query?.pages || [];
  return pages.map(commonsPageToCandidate).filter((candidate) => candidate.previewUrl && ["image/jpeg", "image/png", "image/webp", "image/avif"].includes(candidate.mime.toLowerCase()));
}

async function lookupCommonsFile(fileTitle) {
  if (!fileTitle) return null;
  const normalizedTitle = String(fileTitle).startsWith("File:") ? String(fileTitle) : `File:${fileTitle}`;
  const params = new URLSearchParams({
    action: "query", titles: normalizedTitle, prop: "imageinfo",
    iiprop: "url|size|mime|extmetadata", iiurlwidth: "720",
    format: "json", formatversion: "2", maxlag: "5",
  });
  const data = await fetchJson(`${COMMONS_API}?${params}`, { wikimedia: true });
  const page = (data?.query?.pages || []).find((item) => item.imageinfo?.length);
  if (!page) return null;
  const candidate = commonsPageToCandidate(page);
  return candidate.previewUrl && ["image/jpeg", "image/png", "image/webp", "image/avif"].includes(candidate.mime.toLowerCase()) ? candidate : null;
}

async function searchWikipedia(player, enwikiTitles = []) {
  const titleSet = new Set([player.name, `${player.name} (cricketer)`, ...enwikiTitles].filter(Boolean));
  const titleParams = new URLSearchParams({
    action: "query", prop: "pageimages|description|info", titles: [...titleSet].slice(0, 6).join("|"),
    pithumbsize: "900", pilicense: "free", piprop: "thumbnail|name|original", inprop: "url", redirects: "1", format: "json", formatversion: "2",
  });
  const searchParams = new URLSearchParams({
    action: "query", generator: "search", gsrsearch: `"${player.name}" cricketer`, gsrlimit: "4",
    prop: "pageimages|description|info", pithumbsize: "900", pilicense: "free", piprop: "thumbnail|name|original", inprop: "url", format: "json", formatversion: "2",
  });
  const [titleData, searchData] = await Promise.all([
    fetchJson(`${WIKIPEDIA_API}?${titleParams}`, { wikimedia: true }).catch(() => null),
    fetchJson(`${WIKIPEDIA_API}?${searchParams}`, { wikimedia: true }).catch(() => null),
  ]);
  const seenPages = new Set();
  const targetNorm = normalizeText(player.name);
  const enwikiNorms = new Set(enwikiTitles.map((t) => normalizeText(t)));
  const pages = [...(titleData?.query?.pages || []), ...(searchData?.query?.pages || [])].filter((page) => {
    if (!page.thumbnail?.source || seenPages.has(page.pageid || page.title)) return false;
    seenPages.add(page.pageid || page.title);
    const pageTitleNorm = normalizeText(page.title || "");
    const desc = `${page.title || ""} ${page.description || ""}`.toLowerCase();
    if (desc.includes("disambiguation") || desc.includes("topics referred to")) return false;
    const isCricketPage = desc.includes("cricket") || enwikiTitles.includes(page.title);
    const matchesPlayer =
      enwikiNorms.has(pageTitleNorm) ||
      pageTitleNorm === targetNorm ||
      pageTitleNorm.startsWith(`${targetNorm} `);
    return isCricketPage && matchesPlayer;
  });
  const candidates = [];
  for (const page of pages) {
    const commonsCandidate = await lookupCommonsFile(page.pageimage).catch(() => null);
    if (commonsCandidate) {
      const mergedDesc = [commonsCandidate.description, page.description, page.title].filter(Boolean).join(" · ");
      candidates.push({
        ...commonsCandidate,
        description: mergedDesc,
        curatedPortrait: true,
        provider: "Wikipedia PageImages + Commons license metadata",
      });
    } else {
      candidates.push({
        provider: "Wikipedia PageImages", title: page.title || player.name,
        previewUrl: page.thumbnail.source, originalUrl: page.original?.source || page.thumbnail.source,
        sourceUrl: page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title || player.name).replace(/%20/g, "_")}`,
        sourceName: "Wikipedia", license: "Free image surfaced by PageImages (original-file license unresolved)",
        licenseUrl: page.fullurl || "https://commons.wikimedia.org/wiki/Special:MediaSearch",
        attribution: "See original file page for creator and exact license",
        description: [page.description, page.title].filter(Boolean).join(" · "),
        categories: "Wikipedia cricketer article",
        curatedPortrait: true,
        width: Number(page.original?.width || page.thumbnail.width || 0),
        height: Number(page.original?.height || page.thumbnail.height || 0), mime: "image/unknown",
        verifiedLicense: false,
      });
    }
  }
  return candidates;
}

async function searchTheSportsDb(player) {
  const key = process.env.THESPORTSDB_KEY;
  if (!key) return [];
  const data = await fetchJson(
    `https://www.thesportsdb.com/api/v1/json/${encodeURIComponent(key)}/searchplayers.php?p=${encodeURIComponent(player.name)}`,
    { sportsDb: true },
  );
  const targetNorm = normalizeText(player.name);
  const matches = (data?.player || []).filter((item) => {
    if (String(item.strSport || "").toLowerCase() !== "cricket") return false;
    const itemNorm = normalizeText(item.strPlayer || "");
    return itemNorm === targetNorm || (targetNorm.length >= 6 && itemNorm.includes(targetNorm));
  });
  const candidates = [];
  for (const item of matches) {
    const sourceUrl = item.idPlayer
      ? `https://www.thesportsdb.com/player/${item.idPlayer}`
      : "https://www.thesportsdb.com";
    const teamNote = item.strTeam ? ` · ${item.strTeam}` : "";
    const addAsset = (url, kind) => {
      if (!url || !String(url).startsWith("https://")) return;
      candidates.push({
        provider: "TheSportsDB",
        title: `${item.strPlayer} (${kind})`,
        previewUrl: url,
        originalUrl: url,
        sourceUrl,
        sourceName: "TheSportsDB",
        license: "TheSportsDB preview (non-commercial dev key; supporter license for commercial use)",
        licenseUrl: "https://www.thesportsdb.com/api.php",
        attribution: `TheSportsDB Cricket${teamNote}`,
        description: `${item.strPlayer} cricketer${teamNote}`,
        categories: "TheSportsDB Cricket",
        curatedPortrait: true,
        width: kind === "cutout" ? 500 : 700,
        height: kind === "cutout" ? 500 : 700,
        mime: kind === "cutout" ? "image/png" : "image/jpeg",
        verifiedLicense: false,
      });
    };
    addAsset(item.strCutout, "cutout");
    addAsset(item.strThumb, "portrait");
  }
  return candidates;
}

async function searchSerpApi(player) {
  const key = process.env.SERPAPI_KEY;
  if (!key) return [];
  const params = new URLSearchParams({ engine: "google_images", q: `${player.name} cricket player portrait`, api_key: key, safe: "active", num: "20" });
  const data = await fetchJson(`https://serpapi.com/search.json?${params}`);
  return (data?.images_results || []).map((item) => ({
    provider: "Google Images via SerpAPI", title: item.title || player.name,
    previewUrl: item.thumbnail || item.original || "", originalUrl: item.original || item.thumbnail || "",
    sourceUrl: item.link || "", sourceName: item.source || (item.link ? new URL(item.link).hostname : "Google Images"),
    license: "Unknown — review source terms before reuse", licenseUrl: item.link || "",
    attribution: "Attribution and reuse rights not verified", description: item.title || "",
    width: Number(item.original_width || 0), height: Number(item.original_height || 0),
    mime: "image/unknown", verifiedLicense: false,
  })).filter((candidate) => candidate.previewUrl.startsWith("https://"));
}

function extensionFor(contentType, url) {
  const type = (contentType || "").toLowerCase();
  if (type.includes("jpeg") || type.includes("jpg")) return ".jpg";
  if (type.includes("png")) return ".png";
  if (type.includes("webp")) return ".webp";
  if (type.includes("avif")) return ".avif";
  const fromUrl = new URL(url).pathname.match(/\.(jpe?g|png|webp|avif)$/i)?.[0];
  return fromUrl ? fromUrl.toLowerCase() : ".img";
}

async function downloadImage(candidate, playerId, rank, includeUnverified) {
  const allowed = candidate.verifiedLicense || includeUnverified;
  if (!allowed) return { ...candidate, localUrl: null, downloadStatus: "not-downloaded-license-unverified" };
  if (!candidate.previewUrl?.startsWith("https://")) return { ...candidate, localUrl: null, downloadStatus: "invalid-url" };
  let response;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    response = await fetch(candidate.previewUrl, { headers: { "User-Agent": userAgent() }, signal: AbortSignal.timeout(30000) });
    if ((response.status === 429 || response.status === 503) && attempt < 3) {
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      await sleep(Math.max(retryAfter * 1000, 1500 * (attempt + 1)));
      continue;
    }
    break;
  }
  if (!response?.ok) throw new Error(`Image download failed (${response?.status || "unknown"})`);
  const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp", "image/avif"].includes(type)) throw new Error(`Unsupported image type: ${type || "missing content-type"}`);
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > 1_500_000) throw new Error(`Image exceeds 1.5 MB limit (${declaredLength} bytes).`);
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Image response body is unavailable.");
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1_500_000) {
      await reader.cancel();
      throw new Error("Image exceeds 1.5 MB streaming limit.");
    }
    chunks.push(Buffer.from(value));
  }
  const bytes = Buffer.concat(chunks, size);
  if (bytes.length < 2048) throw new Error(`Image is too small (${bytes.length} bytes).`);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const extension = extensionFor(type, candidate.previewUrl);
  if (!/^[a-z0-9-]{1,100}$/i.test(playerId)) throw new Error("Unsafe player ID; refusing to write outside the player image cache.");
  const folder = path.join(PUBLIC_IMAGE_ROOT, playerId);
  await mkdir(folder, { recursive: true });
  const filename = `${String(rank).padStart(2, "0")}-${digest.slice(0, 10)}${extension}`;
  const target = path.join(folder, filename);
  await writeFile(target, bytes);
  return { ...candidate, localUrl: `/player-images/${playerId}/${filename}`, sha256: digest, fileBytes: bytes.length, downloadStatus: "downloaded" };
}

let manifestWriteQueue = Promise.resolve();
async function atomicWriteManifest(manifest) {
  const writeTask = manifestWriteQueue.then(async () => {
    manifest.generatedAt = new Date().toISOString();
    const records = Object.values(manifest.players || {});
    manifest.totals = {
      players: records.length,
      completed: records.filter((x) => x.status === "complete" || x.status === "partial").length,
      withImages: records.filter((x) => (x.images || []).length > 0).length,
      downloaded: records.reduce((sum, x) => sum + (x.images || []).filter((image) => image.localUrl).length, 0),
      pending: records.filter((x) => x.status === "pending").length,
      failed: records.filter((x) => x.status === "failed").length,
    };
    const temporary = `${MANIFEST_FILE}.tmp`;
    await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await rename(temporary, MANIFEST_FILE);
  });
  manifestWriteQueue = writeTask.catch(() => {});
  await writeTask;
}

function printHelp() {
  console.log(`\nBoundary Auction Studio — player image scraper\n\nUsage:\n  npm run images:scrape -- --limit 25\n  npm run images:scrape -- --all\n  npm run images:scrape -- --player "Virat Kohli" --force\n\nOptions:\n  --all                  Process every player in player-pool.json\n  --limit N              Process at most N players (default: all pending)\n  --start N              Start at zero-based player offset\n  --player NAME          Process one exact/partial player name\n  --max-images N         Keep 1–5 images per player (default: 5)\n  --delay-ms N           Minimum interval between Wikimedia API requests (min: 350)\n  --force                Refresh existing player records\n  --dry-run              Search and rank without downloading or saving\n  --include-unverified   Allow download of results with unknown licensing\n\nSet IMAGE_SCRAPER_CONTACT in .env. Optionally set SERPAPI_KEY for broader Google Images discovery.\n`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return printHelp();
  gate = new RequestGate(options.delayMs);
  sportsDbGate = new RequestGate(680);
  const contact = process.env.IMAGE_SCRAPER_CONTACT;
  if (!contact) throw new Error("Missing IMAGE_SCRAPER_CONTACT. Add an email or project URL to .env before scraping.");

  const players = JSON.parse(await readFile(PLAYER_FILE, "utf8"));
  const manifest = JSON.parse(await readFile(MANIFEST_FILE, "utf8"));
  let selected = players;
  if (options.player) {
    const query = options.player.toLowerCase();
    selected = players.filter((player) => player.name.toLowerCase().includes(query));
    if (!selected.length) throw new Error(`No player matched '${options.player}'.`);
  } else selected = players.slice(options.start, options.start + options.limit);
  if (!options.force) selected = selected.filter((player) => manifest.players[player.id]?.status !== "complete");

  console.log(`Image enrichment: ${selected.length} player(s), up to ${options.maxImages} each. Wikimedia concurrency <= 3.`);
  console.log(`TheSportsDB Cricket API: ${process.env.THESPORTSDB_KEY ? "enabled (preview portraits)" : "disabled (set THESPORTSDB_KEY=123 for local previews)"}.`);
  if (process.env.SERPAPI_KEY) console.log("Optional SerpAPI provider: enabled (unverified images will not be downloaded unless explicitly allowed).");
  else console.log("Optional SerpAPI provider: disabled (set SERPAPI_KEY for broader search coverage).");

  const wikidataMap = selected.length ? await batchLookupWikidata(selected) : new Map();

  let cursor = 0;
  const workers = Array.from({ length: Math.min(3, selected.length) }, async () => {
    while (cursor < selected.length) {
      const player = selected[cursor++];
      const record = manifest.players[player.id] || { playerId: player.id, playerName: player.name, images: [] };
      if (!options.dryRun) {
        record.status = "processing";
        record.error = null;
        record.updatedAt = new Date().toISOString();
        manifest.players[player.id] = record;
        await atomicWriteManifest(manifest);
      }
      try {
        const wd = wikidataMap.get(normalizeText(player.name));
        let candidates = [];

        // 1. Human-curated Wikidata P18 portraits + P373 exact Commons category
        if (wd?.p18Files?.size) {
          for (const file of wd.p18Files) {
            const c = await lookupCommonsFile(file).catch(() => null);
            if (c) candidates.push({ ...c, curatedPortrait: true, provider: "Wikidata P18 + Wikimedia Commons" });
          }
        }
        if (wd?.commonsCats?.size) {
          for (const cat of wd.commonsCats) {
            const catFiles = await searchCommonsCategory(cat).catch(() => []);
            candidates.push(...catFiles);
          }
        }

        // 2. Verified Wikipedia cricketer article PageImages
        let rankedPool = rankCandidates(player.name, candidates, 50);
        if (rankedPool.filter((c) => c.verifiedLicense).length < 2) {
          const wiki = await searchWikipedia(player)
            .catch((error) => { record.warnings = [...(record.warnings || []), `Wikipedia: ${error.message}`]; return []; });
          candidates.push(...wiki);
          rankedPool = rankCandidates(player.name, candidates, 50);
        }

        // 3. Cricket-scoped Commons full-text search if curated sources yielded < 2 CC-licensed images
        if (rankedPool.filter((c) => c.verifiedLicense).length < 2) {
          const commonsHits = await searchCommons(player)
            .catch((error) => { record.warnings = [...(record.warnings || []), `Commons: ${error.message}`]; return []; });
          candidates.push(...commonsHits);
          rankedPool = rankCandidates(player.name, candidates, 50);
        }

        // 4. TheSportsDB Cricket portraits & transparent cutouts (supplement when Commons portraits are scarce)
        if (rankedPool.length < options.maxImages) {
          const tsdb = await searchTheSportsDb(player)
            .catch((error) => { record.warnings = [...(record.warnings || []), `TheSportsDB: ${error.message}`]; return []; });
          candidates.push(...tsdb);
          rankedPool = rankCandidates(player.name, candidates, 50);
        }

        if (rankedPool.length === 0) {
          const web = await searchSerpApi(player).catch((error) => { record.warnings = [...(record.warnings || []), `SerpAPI: ${error.message}`]; return []; });
          candidates.push(...web);
          rankedPool = rankCandidates(player.name, candidates, 50);
        }
        const ranked = prioritizeCandidates(rankedPool, options.maxImages);
        if (options.dryRun) {
          console.log(`[DRY RUN] ${player.name}: ${ranked.length}/${options.maxImages} ranked candidate(s); no manifest or files changed.`);
          continue;
        }
        const finalImages = [];
        const hashes = new Set();
        for (const [index, candidate] of ranked.entries()) {
          let image = candidate;
          if (!options.dryRun && (candidate.verifiedLicense || options.includeUnverified)) {
            try { image = await downloadImage(candidate, player.id, index + 1, options.includeUnverified); }
            catch (error) { image = { ...candidate, localUrl: null, downloadStatus: "download-failed", downloadError: error.message }; }
          } else image = { ...candidate, localUrl: null, downloadStatus: options.dryRun ? "dry-run" : "license-review-required" };
          if (image.sha256 && hashes.has(image.sha256)) continue;
          if (image.sha256) hashes.add(image.sha256);
          finalImages.push({
            rank: finalImages.length + 1, provider: image.provider, title: image.title,
            previewUrl: image.previewUrl, localUrl: image.localUrl || null,
            sourceUrl: image.sourceUrl, sourceName: image.sourceName,
            license: image.license || "Unknown", licenseUrl: image.licenseUrl || image.sourceUrl,
            attribution: image.attribution || "Attribution not supplied", verifiedLicense: Boolean(image.verifiedLicense),
            width: image.width || null, height: image.height || null, sha256: image.sha256 || null,
            fileBytes: image.fileBytes || null, downloadStatus: image.downloadStatus || "not-downloaded",
            relevanceScore: image.relevanceScore,
          });
        }
        record.images = finalImages;
        record.status = finalImages.length >= options.maxImages ? "complete" : finalImages.length ? "partial" : "failed";
        if (!finalImages.length) record.error = "No relevant image candidates passed the relevance threshold.";
        record.updatedAt = new Date().toISOString();
        await atomicWriteManifest(manifest);
        console.log(`[${record.status.toUpperCase()}] ${player.name}: ${finalImages.length}/${options.maxImages} image(s), ${finalImages.filter((x) => x.localUrl).length} cached`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!options.dryRun) {
          record.status = "failed";
          record.error = message;
          record.updatedAt = new Date().toISOString();
          await atomicWriteManifest(manifest);
        }
        console.error(`[FAILED] ${player.name}: ${message}`);
      }
    }
  });
  await Promise.all(workers);
  await atomicWriteManifest(manifest);
  console.log("\nFinished:", manifest.totals);
  console.log(`Manifest: ${path.relative(ROOT, MANIFEST_FILE)}`);
  console.log(`Local image cache: ${path.relative(ROOT, PUBLIC_IMAGE_ROOT)}`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
