import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  applyCustomImageUrl,
  applyImageReviewAction,
  detectImageFormat,
  normalizePlayerLookupKey,
  resolveCompactPlayerImage,
  computeManifestTotals,
  saveImageManifestIfChanged,
  type PlayerImageManifest,
} from "../src/media/imageManifest.js";

function sampleManifest(): PlayerImageManifest {
  return {
    generatedAt: null,
    totals: { players: 1, completed: 1, withImages: 1, downloaded: 1, pending: 0, failed: 0 },
    players: {
      "pat-cummins": {
        playerId: "pat-cummins",
        playerName: "Pat Cummins",
        status: "partial",
        images: [
          {
            rank: 1,
            provider: "Wikimedia Commons",
            title: "First.jpg",
            previewUrl: "https://example.com/1.jpg",
            localUrl: "/player-images/pat-cummins/01-aaa.jpg",
            sourceUrl: "https://commons.wikimedia.org/wiki/File:First.jpg",
            sourceName: "Wikimedia Commons",
            license: "CC BY 4.0",
            licenseUrl: "https://creativecommons.org/licenses/by/4.0",
            attribution: "Author 1",
            verifiedLicense: true,
            width: 720,
            height: 900,
            sha256: "aaa",
            downloadStatus: "downloaded",
            relevanceScore: 150,
          },
          {
            rank: 2,
            provider: "Wikipedia PageImages",
            title: "Second.jpg",
            previewUrl: "https://example.com/2.jpg",
            localUrl: null,
            sourceUrl: "https://en.wikipedia.org/wiki/Pat_Cummins",
            sourceName: "Wikipedia",
            license: "GODL-India",
            licenseUrl: "https://example.com/license",
            attribution: "Author 2",
            verifiedLicense: false,
            width: 700,
            height: 850,
            sha256: null,
            downloadStatus: "license-review-required",
            relevanceScore: 130,
          },
        ],
        updatedAt: null,
      },
    },
  };
}

test("applyImageReviewAction promotes a portrait to rank 1", () => {
  const manifest = sampleManifest();
  const { record } = applyImageReviewAction(manifest, "pat-cummins", "set-primary", 2);
  assert.deepEqual(record.images.map((item) => [item.rank, item.title]), [
    [1, "Second.jpg"],
    [2, "First.jpg"],
  ]);
});

test("applyImageReviewAction approves an image without asserting copyright clearance and rejects incorrect images", () => {
  const manifest = sampleManifest();
  applyImageReviewAction(manifest, "pat-cummins", "approve", 2);
  assert.equal(manifest.players["pat-cummins"].images[1].verifiedLicense, false);
  assert.equal(manifest.players["pat-cummins"].images[1].reviewStatus, "approved");
  assert.equal(manifest.players["pat-cummins"].images[1].downloadStatus, "approved-preview");

  const { record, removedLocalUrl } = applyImageReviewAction(manifest, "pat-cummins", "reject", 1);
  assert.equal(removedLocalUrl, "/player-images/pat-cummins/01-aaa.jpg");
  assert.equal(record.images.length, 1);
  assert.equal(record.images[0].rank, 1);
  assert.equal(manifest.totals.downloaded, 0);
  assert.equal(manifest.totals.withImages, 1);
});

test("detectImageFormat validates JPEG, PNG, WebP headers and applyCustomImageUrl caps at 5 slots", () => {
  assert.equal(detectImageFormat(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), "jpg");
  assert.equal(detectImageFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), "png");
  assert.equal(detectImageFormat(Buffer.from("RIFF1234WEBP")), "webp");
  assert.equal(detectImageFormat(Buffer.from("not-an-image")), null);

  const manifest = sampleManifest();
  const { record } = applyCustomImageUrl(manifest, "pat-cummins", "Pat Cummins", "https://example.com/custom.jpg");
  assert.equal(record.images[0].provider, "Admin URL");
  assert.equal(record.images[0].rank, 1);
  assert.equal(record.images[0].verifiedLicense, false);
  assert.equal(record.images.length, 3);
});

test("resolveCompactPlayerImage resolves by exact playerId and normalized display name", () => {
  const manifest = sampleManifest();
  manifest.players["mohammad-siraj"] = {
    playerId: "mohammad-siraj",
    playerName: "Mohammed Siraj",
    status: "partial",
    images: [
      {
        rank: 1,
        provider: "Admin Upload",
        title: "siraj.webp",
        previewUrl: "/player-images/mohammad-siraj/custom-abc123.webp",
        localUrl: "/player-images/mohammad-siraj/custom-abc123.webp",
        sourceUrl: "/player-images/mohammad-siraj/custom-abc123.webp",
        sourceName: "Admin Upload",
        license: "Admin Uploaded",
        licenseUrl: "",
        attribution: "Uploaded by Auction Admin",
        verifiedLicense: true,
        width: null,
        height: null,
        sha256: "abc123",
        downloadStatus: "uploaded",
        relevanceScore: 999,
      },
    ],
    updatedAt: null,
  };

  assert.equal(normalizePlayerLookupKey("Mohammed Siraj"), "mohammed-siraj");
  const byId = resolveCompactPlayerImage(manifest, "mohammad-siraj");
  assert.equal(byId?.url, "/player-images/mohammad-siraj/custom-abc123.webp");
  const bySlugAlias = resolveCompactPlayerImage(manifest, "mohammed-siraj", "Mohammed Siraj");
  assert.equal(bySlugAlias?.url, "/player-images/mohammad-siraj/custom-abc123.webp");
  const byNameOnly = resolveCompactPlayerImage(manifest, "unknown-id", "Pat Cummins");
  assert.equal(byNameOnly?.url, "/player-images/pat-cummins/01-aaa.jpg");
});

test("unchanged startup overrides do not rewrite the tracked image manifest",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"boundary-manifest-"));
  try {
    const file=path.join(dir,"index.json");
    const original=sampleManifest();
    original.totals=computeManifestTotals(original.players);
    const raw=JSON.stringify(original);
    await writeFile(file,raw);
    assert.equal(await saveImageManifestIfChanged(file,original,structuredClone(original)),false);
    assert.equal(await readFile(file,"utf8"),raw);
    const next=structuredClone(original);
    next.players["pat-cummins"].playerName="Patrick Cummins";
    assert.equal(await saveImageManifestIfChanged(file,original,next),true);
    assert.equal(JSON.parse(await readFile(file,"utf8")).players["pat-cummins"].playerName,"Patrick Cummins");
  } finally {await rm(dir,{recursive:true,force:true});}
});
