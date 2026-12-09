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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_EVIDENCE_PATH = path.resolve(__dirname, "../../../../../data/player-evidence.json");

/** Creates a PerformanceEvidenceProvider from an offline-generated evidence report. */
export function createPlayerEvidenceProvider(report?: PlayerEvidenceReport | null): PerformanceEvidenceProvider {
  const records = report?.records ?? {};
  const provenance = report?.provenance?.evidenceLicense || "Score-free structural catalog only";
  const sourceVersion = report?.provenance?.catalogSha256?.slice(0, 12) || "score-free-v1";

  return {
    sourceVersion,
    evaluate(opportunityId: string): PerformanceEvidenceResult {
      const rec = records[opportunityId];
      if (!rec || rec.status !== "verified_raw_evidence" || !rec.valuation) {
        return { status: "unknown" };
      }
      const rawScore = Number(rec.valuation.score);
      const uncertainty = Number(rec.uncertainty ?? 1);
      if (!Number.isFinite(rawScore) || !Number.isFinite(uncertainty)) {
        return { status: "unknown" };
      }
      return {
        status: "verified",
        score: Math.max(0, Math.min(1, rawScore)),
        uncertainty: Math.max(0, Math.min(1, uncertainty)),
        sampleSize: Math.max(0, Math.floor(rec.sampleEvents ?? 0)),
        provenance,
      };
    },
  };
}

let cachedDefaultProvider: PerformanceEvidenceProvider | null = null;

/** Loads optional offline data/player-evidence.json once; never downloads external datasets at runtime. */
export function getDefaultEvidenceProvider(): PerformanceEvidenceProvider {
  if (cachedDefaultProvider) return cachedDefaultProvider;
  if (existsSync(DEFAULT_EVIDENCE_PATH)) {
    try {
      const parsed = JSON.parse(readFileSync(DEFAULT_EVIDENCE_PATH, "utf8")) as PlayerEvidenceReport;
      cachedDefaultProvider = createPlayerEvidenceProvider(parsed);
      return cachedDefaultProvider;
    } catch {
      /* Fall back to score-free unknown provider if optional evidence file is unreadable. */
    }
  }
  cachedDefaultProvider = createPlayerEvidenceProvider(null);
  return cachedDefaultProvider;
}
