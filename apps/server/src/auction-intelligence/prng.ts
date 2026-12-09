/** Deterministic keyed pseudo-random helpers; avoids mutable streams needing rollback. */

export function hashString(seed: number, key: string): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < key.length; i += 1) {
    h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** Uniform sample in [0, 1) keyed by immutable (seed, key). */
export function sample(seed: number, key: string): number {
  return hashString(seed, key) / 4294967296;
}

/** Deterministic standard-normal sample via Box-Muller transform. */
export function sampleNormal(seed: number, key: string): number {
  const u1 = Math.max(1e-7, sample(seed, `${key}:u1`));
  const u2 = sample(seed, `${key}:u2`);
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0.02, Math.min(0.98, value));
}
