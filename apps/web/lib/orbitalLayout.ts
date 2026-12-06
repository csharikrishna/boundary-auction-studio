export interface OrbitalSeatCoord {
  index: number;
  leftPct: number;
  topPct: number;
  isMineSlot: boolean;
  density: "normal" | "compact" | "dense";
}

/**
 * Computes superelliptical perimeter coordinates (in container %) around a centered
 * spotlight stage so 10..15 franchise pods sit evenly along the perimeter track with
 * verified pixel clearance around the center disc on laptop/desktop viewports.
 *
 * Index 0 is anchored at bottom-center (+pi/2) for the player's own team ("YOU").
 */
export function computeOrbitalSeatCoords(totalTeams: number): OrbitalSeatCoord[] {
  const count = Math.max(2, totalTeams);
  const density: OrbitalSeatCoord["density"] =
    count <= 10 ? "normal" : count <= 12 ? "compact" : "dense";

  const p = count <= 10 ? 0.68 : count <= 12 ? 0.65 : 0.72;
  const rx = count <= 10 ? 41.8 : 41.6;
  const ry = count <= 10 ? 41.8 : 42.2;

  const coords: OrbitalSeatCoord[] = [];
  for (let i = 0; i < count; i += 1) {
    const theta = Math.PI / 2 + (i * 2 * Math.PI) / count;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    const sx = Math.sign(cosT) * Math.pow(Math.abs(cosT), p);
    const sy = Math.sign(sinT) * Math.pow(Math.abs(sinT), p);

    coords.push({
      index: i,
      leftPct: Number((50 + rx * sx).toFixed(2)),
      topPct: Number((50 + ry * sy).toFixed(2)),
      isMineSlot: i === 0,
      density,
    });
  }
  return coords;
}
