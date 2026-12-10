import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PerformanceEvidenceProvider, PerformanceEvidenceResult } from "../../auction-intelligence/decision.js";

export type EvidenceReportRecord = {
  playerId: string;
  status: string;
  sampleEvents?: number;
  uncertainty?: number;
  valuation?: {
    score: number;
    confidence: number;
    role: string;
  };
};

export type PlayerEvidenceReport = {
  provenance?: {
    catalogSha256?: string;
    evidenceLicense?: string;
    cutoffMaxSeason?: number | null;
  };
  records?: Record<string, EvidenceReportRecord>;
};

export type PlayerEvidenceDiagnostics = {
  status: "active" | "score_free_fallback" | "stale_catalog" | "malformed_artifact";
  sourceVersion: string;
  /** Digest of the actual loaded artifact, normalized for line endings. */
  artifactSha256?: string;
  provenance: string;
  catalogSha256Match: boolean | null;
  cutoffMaxSeason: number | null;
  totalRecords: number;
  verifiedRecords: number;
  unknownRecords: number;
  invalidRecordsSkipped: number;
};

export interface PlayerEvidenceProviderWithDiagnostics extends PerformanceEvidenceProvider {
  readonly diagnostics: PlayerEvidenceDiagnostics;
}

export type CreatePlayerEvidenceOptions = {
  expectedCatalogSha256?: string | null;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_EVIDENCE_PATH = path.resolve(__dirname, "../../../../../data/player-evidence.json");
const DEFAULT_SNAPSHOT_PATH = path.resolve(__dirname, "../../../../../data/auction-snapshot.json");
const SCORE_FREE_PROVENANCE = "Score-free structural catalog only";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildScoreFreeProvider(
  status: PlayerEvidenceDiagnostics["status"],
  catalogSha256Match: boolean | null = null,
  totalRecords = 0,
  invalidRecordsSkipped = 0,
): PlayerEvidenceProviderWithDiagnostics {
  const diagnostics: PlayerEvidenceDiagnostics = {
    status,
    sourceVersion: "score-free-v1",
    provenance: SCORE_FREE_PROVENANCE,
    catalogSha256Match,
    cutoffMaxSeason: null,
    totalRecords,
    verifiedRecords: 0,
    unknownRecords: totalRecords,
    invalidRecordsSkipped,
  };
  return {
    sourceVersion: diagnostics.sourceVersion,
    diagnostics,
    evaluate(): PerformanceEvidenceResult {
      return { status: "unknown" };
    },
  };
}

/** Creates a PerformanceEvidenceProvider from an offline-generated evidence report with strict schema and catalog checks. */
export function createPlayerEvidenceProvider(
  report?: PlayerEvidenceReport | null,
  options?: CreatePlayerEvidenceOptions,
): PlayerEvidenceProviderWithDiagnostics {
  if (report === null || report === undefined) {
    return buildScoreFreeProvider("score_free_fallback");
  }
  if (!isPlainObject(report) || !isPlainObject(report.provenance) || !isPlainObject(report.records)) {
    return buildScoreFreeProvider("malformed_artifact");
  }

  const catalogSha = typeof report.provenance.catalogSha256 === "string" ? report.provenance.catalogSha256.trim() : "";
  if (!catalogSha) {
    return buildScoreFreeProvider("malformed_artifact");
  }

  const expectedSha = options?.expectedCatalogSha256?.trim() || null;
  const catalogSha256Match = expectedSha ? catalogSha === expectedSha : null;
  if (expectedSha && !catalogSha256Match) {
    const rawCount = Object.keys(report.records).length;
    return buildScoreFreeProvider("stale_catalog", false, rawCount, 0);
  }

  const rawCutoff = report.provenance.cutoffMaxSeason;
  const cutoffMaxSeason = typeof rawCutoff === "number" && Number.isFinite(rawCutoff) ? rawCutoff : null;
  const provenance =
    typeof report.provenance.evidenceLicense === "string" && report.provenance.evidenceLicense.trim()
      ? report.provenance.evidenceLicense.trim()
      : SCORE_FREE_PROVENANCE;
  // Version the effective evidence below, not just the catalogue it describes.

  const verifiedMap = new Map<string, Extract<PerformanceEvidenceResult, { status: "verified" }>>();
  let totalRecords = 0;
  let unknownRecords = 0;
  let invalidRecordsSkipped = 0;

  for (const [key, rawRec] of Object.entries(report.records)) {
    totalRecords += 1;
    if (!isPlainObject(rawRec)) {
      invalidRecordsSkipped += 1;
      unknownRecords += 1;
      continue;
    }
    if (rawRec.status !== "verified_raw_evidence") {
      unknownRecords += 1;
      continue;
    }
    if (rawRec.playerId !== key) {
      invalidRecordsSkipped += 1;
      unknownRecords += 1;
      continue;
    }
    if (!isPlainObject(rawRec.valuation)) {
      invalidRecordsSkipped += 1;
      unknownRecords += 1;
      continue;
    }

    const rawScore = rawRec.valuation.score;
    const uncertainty = rawRec.uncertainty;
    const sampleSize = rawRec.sampleEvents;

    if (
      typeof rawScore !== "number" || !Number.isFinite(rawScore) ||
      rawScore < 0 ||
      rawScore > 1 ||
      typeof uncertainty !== "number" || !Number.isFinite(uncertainty) ||
      uncertainty < 0 ||
      uncertainty > 1 ||
      typeof sampleSize !== "number" || !Number.isSafeInteger(sampleSize) ||
      sampleSize < 1
    ) {
      invalidRecordsSkipped += 1;
      unknownRecords += 1;
      continue;
    }

    verifiedMap.set(key, {
      status: "verified",
      score: rawScore,
      uncertainty,
      sampleSize,
      provenance,
    });
  }

  const sourceVersion = "evidence-v2-" + createHash("sha256").update(JSON.stringify([
    catalogSha, cutoffMaxSeason, provenance,
    [...verifiedMap.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
  ])).digest("hex");
  const diagnostics: PlayerEvidenceDiagnostics = {
    status: "active",
    sourceVersion,
    provenance,
    catalogSha256Match,
    cutoffMaxSeason,
    totalRecords,
    verifiedRecords: verifiedMap.size,
    unknownRecords,
    invalidRecordsSkipped,
  };

  return {
    sourceVersion,
    diagnostics,
    evaluate(opportunityId: string): PerformanceEvidenceResult {
      return verifiedMap.get(opportunityId) ?? { status: "unknown" };
    },
  };
}

let cachedDefaultProvider: PlayerEvidenceProviderWithDiagnostics | null = null;

function readExpectedCatalogSha256(): string | null {
  if (!existsSync(DEFAULT_SNAPSHOT_PATH)) return null;
  try {
    const raw = readFileSync(DEFAULT_SNAPSHOT_PATH, "utf8").replace(/\r\n/g, "\n");
    return createHash("sha256").update(raw).digest("hex");
  } catch {
    return null;
  }
}

/** Loads optional offline data/player-evidence.json once; never downloads external datasets at runtime. */
export function getDefaultEvidenceProvider(): PlayerEvidenceProviderWithDiagnostics {
  if (cachedDefaultProvider) return cachedDefaultProvider;
  if (existsSync(DEFAULT_EVIDENCE_PATH)) {
    try {
      const raw = readFileSync(DEFAULT_EVIDENCE_PATH, "utf8").replace(/\r\n/g, "\n");
      const parsed = JSON.parse(raw) as PlayerEvidenceReport;
      const expectedCatalogSha256 = readExpectedCatalogSha256();
      cachedDefaultProvider = expectedCatalogSha256
        ? createPlayerEvidenceProvider(parsed, { expectedCatalogSha256 })
        : buildScoreFreeProvider("stale_catalog");
      cachedDefaultProvider.diagnostics.artifactSha256 = createHash("sha256").update(raw).digest("hex");
      return cachedDefaultProvider;
    } catch {
      cachedDefaultProvider = buildScoreFreeProvider("malformed_artifact");
      return cachedDefaultProvider;
    }
  }
  cachedDefaultProvider = buildScoreFreeProvider("score_free_fallback");
  return cachedDefaultProvider;
}

/** Returns non-sensitive operational diagnostics for the default evidence provider. */
export function getDefaultEvidenceDiagnostics(): PlayerEvidenceDiagnostics {
  return getDefaultEvidenceProvider().diagnostics;
}


// Retained artifacts are explicitly shipped with a release, never fetched over
// the network. The bounded cache is only an optimization: disk is authoritative.
const retainedProviders = new Map<string, PlayerEvidenceProviderWithDiagnostics>();
export function resolveRoomEvidenceProvider(version?: string): PlayerEvidenceProviderWithDiagnostics {
  const current = getDefaultEvidenceProvider();
  // All snapshots created before room pinning used the PR #20 default.
  // Keep that exact provider instead of upgrading legacy rooms on restore.
  version ??= "evidence-v2-cde5868e79aae7a5da654ca43ff3c8f412c9cd961bdc02144e562c11a2b015d3";
  if (version === current.sourceVersion) return current;
  if (version === "score-free-v1") return buildScoreFreeProvider("score_free_fallback");
  if (!/^evidence-v2-[a-f0-9]{64}$/.test(version)) throw new Error("Unsupported room evidence version");
  const cached = retainedProviders.get(version);
  if (cached) return cached;
  try {
    // Version is a validated literal digest; it cannot select arbitrary paths.
    const artifactPath = path.join(path.dirname(DEFAULT_EVIDENCE_PATH), "player-evidence." + version + ".json");
    const raw = readFileSync(artifactPath, "utf8").replace(/\r\n/g, "\n");
    const expectedCatalogSha256 = readExpectedCatalogSha256();
    if (!expectedCatalogSha256) throw new Error("Catalogue unavailable");
    const provider = createPlayerEvidenceProvider(JSON.parse(raw), {expectedCatalogSha256});
    if (provider.diagnostics.status !== "active" || provider.diagnostics.invalidRecordsSkipped !== 0 ||
        provider.sourceVersion !== version) throw new Error("Retained evidence mismatch");
    provider.diagnostics.artifactSha256 = createHash("sha256").update(raw).digest("hex");
    if (retainedProviders.size >= 4) retainedProviders.delete(retainedProviders.keys().next().value!);
    retainedProviders.set(version, provider);
    return provider;
  } catch {
    throw new Error("Room evidence version unavailable; restore its release artifact before recovery");
  }
}
