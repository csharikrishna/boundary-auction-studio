import { clamp01, hashString, sampleNormal } from "./prng.js";
import type { DifficultyLevel, Policy } from "./types.js";

export const CURRENT_POLICY_VERSION = 2;

export type PolicyPrototype = Omit<Policy, "policyVersion">;

/**
 * 4x4 MAP-Elites repertoire spanning Aggression (row 0..3) x Patience (col 0..3).
 * Refined offline via scripts/train-qd-archive.ts across self-play auction simulations.
 */
export const QD_ELITE_ARCHIVE: readonly PolicyPrototype[] = [
  { archetypeId: "qd-0-0", riskTolerance: 0.24, patience: 0.14, budgetDiscipline: 0.82, selectivity: 0.72, aggression: 0.16, adaptability: 0.56, bargainSensitivity: 0.84, diversification: 0.74, scarcitySensitivity: 0.54, commitment: 0.34, reactionTiming: 0.24 },
  { archetypeId: "qd-0-1", riskTolerance: 0.28, patience: 0.38, budgetDiscipline: 0.78, selectivity: 0.68, aggression: 0.20, adaptability: 0.64, bargainSensitivity: 0.80, diversification: 0.76, scarcitySensitivity: 0.58, commitment: 0.38, reactionTiming: 0.42 },
  { archetypeId: "qd-0-2", riskTolerance: 0.26, patience: 0.62, budgetDiscipline: 0.84, selectivity: 0.76, aggression: 0.18, adaptability: 0.70, bargainSensitivity: 0.88, diversification: 0.78, scarcitySensitivity: 0.64, commitment: 0.32, reactionTiming: 0.66 },
  { archetypeId: "qd-0-3", riskTolerance: 0.30, patience: 0.84, budgetDiscipline: 0.86, selectivity: 0.80, aggression: 0.22, adaptability: 0.74, bargainSensitivity: 0.90, diversification: 0.80, scarcitySensitivity: 0.68, commitment: 0.36, reactionTiming: 0.84 },

  { archetypeId: "qd-1-0", riskTolerance: 0.42, patience: 0.16, budgetDiscipline: 0.66, selectivity: 0.56, aggression: 0.38, adaptability: 0.60, bargainSensitivity: 0.68, diversification: 0.66, scarcitySensitivity: 0.62, commitment: 0.48, reactionTiming: 0.22 },
  { archetypeId: "qd-1-1", riskTolerance: 0.46, patience: 0.40, budgetDiscipline: 0.68, selectivity: 0.58, aggression: 0.42, adaptability: 0.72, bargainSensitivity: 0.66, diversification: 0.72, scarcitySensitivity: 0.68, commitment: 0.52, reactionTiming: 0.44 },
  { archetypeId: "qd-1-2", riskTolerance: 0.44, patience: 0.64, budgetDiscipline: 0.72, selectivity: 0.64, aggression: 0.40, adaptability: 0.78, bargainSensitivity: 0.72, diversification: 0.74, scarcitySensitivity: 0.72, commitment: 0.50, reactionTiming: 0.64 },
  { archetypeId: "qd-1-3", riskTolerance: 0.48, patience: 0.86, budgetDiscipline: 0.74, selectivity: 0.68, aggression: 0.44, adaptability: 0.80, bargainSensitivity: 0.76, diversification: 0.70, scarcitySensitivity: 0.76, commitment: 0.46, reactionTiming: 0.86 },

  { archetypeId: "qd-2-0", riskTolerance: 0.62, patience: 0.18, budgetDiscipline: 0.52, selectivity: 0.46, aggression: 0.62, adaptability: 0.64, bargainSensitivity: 0.52, diversification: 0.58, scarcitySensitivity: 0.74, commitment: 0.64, reactionTiming: 0.20 },
  { archetypeId: "qd-2-1", riskTolerance: 0.64, patience: 0.42, budgetDiscipline: 0.56, selectivity: 0.50, aggression: 0.64, adaptability: 0.74, bargainSensitivity: 0.54, diversification: 0.62, scarcitySensitivity: 0.78, commitment: 0.66, reactionTiming: 0.42 },
  { archetypeId: "qd-2-2", riskTolerance: 0.60, patience: 0.66, budgetDiscipline: 0.60, selectivity: 0.56, aggression: 0.60, adaptability: 0.82, bargainSensitivity: 0.58, diversification: 0.64, scarcitySensitivity: 0.82, commitment: 0.62, reactionTiming: 0.68 },
  { archetypeId: "qd-2-3", riskTolerance: 0.66, patience: 0.86, budgetDiscipline: 0.62, selectivity: 0.60, aggression: 0.66, adaptability: 0.84, bargainSensitivity: 0.60, diversification: 0.60, scarcitySensitivity: 0.84, commitment: 0.60, reactionTiming: 0.88 },

  { archetypeId: "qd-3-0", riskTolerance: 0.82, patience: 0.14, budgetDiscipline: 0.36, selectivity: 0.34, aggression: 0.84, adaptability: 0.58, bargainSensitivity: 0.34, diversification: 0.44, scarcitySensitivity: 0.86, commitment: 0.80, reactionTiming: 0.16 },
  { archetypeId: "qd-3-1", riskTolerance: 0.80, patience: 0.38, budgetDiscipline: 0.40, selectivity: 0.38, aggression: 0.82, adaptability: 0.68, bargainSensitivity: 0.38, diversification: 0.48, scarcitySensitivity: 0.88, commitment: 0.78, reactionTiming: 0.38 },
  { archetypeId: "qd-3-2", riskTolerance: 0.78, patience: 0.64, budgetDiscipline: 0.44, selectivity: 0.44, aggression: 0.80, adaptability: 0.76, bargainSensitivity: 0.42, diversification: 0.52, scarcitySensitivity: 0.90, commitment: 0.74, reactionTiming: 0.66 },
  { archetypeId: "qd-3-3", riskTolerance: 0.84, patience: 0.88, budgetDiscipline: 0.46, selectivity: 0.48, aggression: 0.86, adaptability: 0.82, bargainSensitivity: 0.44, diversification: 0.50, scarcitySensitivity: 0.92, commitment: 0.72, reactionTiming: 0.90 },
];

/** Deterministically generates a coherent, correlated 11-trait strategy from seed and participant id. */
export function createPolicy(
  seed: number,
  id: string,
  difficulty: DifficultyLevel = "pro",
  policyVersion = CURRENT_POLICY_VERSION,
  archive: readonly PolicyPrototype[] = QD_ELITE_ARCHIVE,
): Policy {
  const idx = hashString(seed, `${id}:niche`) % archive.length;
  const proto = archive[idx];

  // Shared latent factor creates realistic economic correlations across traits.
  const latentBold = sampleNormal(seed, `${id}:latentBold`) * 0.08;
  const latentCalm = sampleNormal(seed, `${id}:latentCalm`) * 0.08;
  const jitter = (trait: string, scale = 0.06) => sampleNormal(seed, `${id}:${trait}`) * scale;

  const disciplineBias = difficulty === "elite" ? 0.06 : difficulty === "beginner" ? -0.06 : 0;
  const adaptBias = difficulty === "elite" ? 0.08 : difficulty === "beginner" ? -0.14 : 0;

  return {
    archetypeId: proto.archetypeId,
    policyVersion,
    riskTolerance: clamp01(proto.riskTolerance + latentBold + jitter("risk")),
    patience: clamp01(proto.patience + latentCalm + jitter("patience")),
    budgetDiscipline: clamp01(proto.budgetDiscipline - latentBold * 0.75 + disciplineBias + jitter("discipline")),
    selectivity: clamp01(proto.selectivity - latentBold * 0.45 + jitter("selectivity")),
    aggression: clamp01(proto.aggression + latentBold * 0.9 + jitter("aggression")),
    adaptability: clamp01(proto.adaptability + adaptBias + jitter("adaptability")),
    bargainSensitivity: clamp01(proto.bargainSensitivity - latentBold * 0.55 + jitter("bargain")),
    diversification: clamp01(proto.diversification + jitter("diversification")),
    scarcitySensitivity: clamp01(proto.scarcitySensitivity + jitter("scarcity")),
    commitment: clamp01(proto.commitment + latentBold * 0.65 - latentCalm * 0.3 + jitter("commitment")),
    reactionTiming: clamp01(proto.reactionTiming + latentCalm * 0.8 + jitter("reaction")),
  };
}

/** Maps a continuous Policy onto a 4x4 MAP-Elites grid coordinate (aggression x patience). */
export function assignBehaviorCell(policy: Pick<Policy, "aggression" | "patience">): { row: number; col: number; key: string } {
  const row = Math.min(3, Math.max(0, Math.floor(policy.aggression * 4)));
  const col = Math.min(3, Math.max(0, Math.floor(policy.patience * 4)));
  return { row, col, key: `${row}:${col}` };
}

/** Mutates a policy archetype deterministically during offline MAP-Elites evolution. */
export function mutatePolicy(proto: PolicyPrototype, seed: number, tag: string): PolicyPrototype {
  const step = (trait: string, base: number, scale = 0.1) => clamp01(base + sampleNormal(seed, `${tag}:${trait}`) * scale);
  const aggression = step("aggression", proto.aggression, 0.14);
  const patience = step("patience", proto.patience, 0.14);
  const cell = assignBehaviorCell({ aggression, patience });
  return {
    archetypeId: `qd-${cell.row}-${cell.col}`,
    riskTolerance: step("risk", proto.riskTolerance),
    patience,
    budgetDiscipline: step("discipline", proto.budgetDiscipline),
    selectivity: step("selectivity", proto.selectivity),
    aggression,
    adaptability: step("adaptability", proto.adaptability),
    bargainSensitivity: step("bargain", proto.bargainSensitivity),
    diversification: step("diversification", proto.diversification),
    scarcitySensitivity: step("scarcity", proto.scarcitySensitivity),
    commitment: step("commitment", proto.commitment),
    reactionTiming: step("reaction", proto.reactionTiming),
  };
}

/** Computes pairwise L2 spread and QD cell coverage across an active room's AI roster. */
export function computePolicyDiversity(policies: readonly Policy[]): {
  occupiedCells: number;
  meanPairwiseDistance: number;
  minPairwiseDistance: number;
} {
  const cells = new Set<string>();
  for (const p of policies) cells.add(assignBehaviorCell(p).key);
  if (policies.length < 2) {
    return { occupiedCells: cells.size, meanPairwiseDistance: 0, minPairwiseDistance: 0 };
  }
  const vec = (p: Policy) => [
    p.riskTolerance,
    p.patience,
    p.budgetDiscipline,
    p.selectivity,
    p.aggression,
    p.adaptability,
    p.bargainSensitivity,
    p.diversification,
    p.scarcitySensitivity,
    p.commitment,
    p.reactionTiming,
  ];
  let sumDist = 0;
  let minDist = Infinity;
  let pairs = 0;
  for (let i = 0; i < policies.length; i += 1) {
    const a = vec(policies[i]);
    for (let j = i + 1; j < policies.length; j += 1) {
      const b = vec(policies[j]);
      let sq = 0;
      for (let k = 0; k < a.length; k += 1) sq += (a[k] - b[k]) ** 2;
      const d = Math.sqrt(sq / a.length);
      sumDist += d;
      if (d < minDist) minDist = d;
      pairs += 1;
    }
  }
  return {
    occupiedCells: cells.size,
    meanPairwiseDistance: pairs ? sumDist / pairs : 0,
    minPairwiseDistance: Number.isFinite(minDist) ? minDist : 0,
  };
}
