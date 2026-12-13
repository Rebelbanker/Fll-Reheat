// Pure-TypeScript Terrain-Aware Placement Validator (zero DOM / Three.js).
// Guarantees that spawned campaign ground units sit on dry, reasonably flat terrain and warships
// sit over open ocean — while remaining an exact no-op on flat test worlds (where groundAt === () => 0).

export interface PlacementResult {
  x: number;
  y: number;
  z: number;
  adjusted: boolean;
}

/**
 * True when `groundAt` represents a synthetic flat plane (e.g. unit tests passing `() => 0` or `flatWorld()`).
 * Probes 4 well-separated points across Iceland (sea, BIEG valley, Mývatn highlands, Hellisheiði pass);
 * if all 4 equal the origin height, terrain-snapping is bypassed.
 */
export function isFlatTestTerrain(groundAt: (x: number, y: number) => number): boolean {
  const h0 = groundAt(0, 0);
  return (
    Math.abs(groundAt(381_899, 169_465) - h0) < 0.01 &&
    Math.abs(groundAt(285_000, 192_000) - h0) < 0.01 &&
    Math.abs(groundAt(58_798, 4_114) - h0) < 0.01
  );
}

/** Local elevation spread across 4 cardinal points at `radiusM` around `(x, y)`. */
export function localSlopeSpreadM(
  x: number,
  y: number,
  groundAt: (x: number, y: number) => number,
  radiusM = 60,
): number {
  const hs = [
    groundAt(x, y),
    groundAt(x + radiusM, y),
    groundAt(x - radiusM, y),
    groundAt(x, y + radiusM),
    groundAt(x, y - radiusM),
  ];
  return Math.max(...hs) - Math.min(...hs);
}

/**
 * Ensure `(x, y)` sits on dry land (`>= minElevationM`) without extreme cliff slopes (`<= maxSpreadM`).
 * If valid (or running on a flat test terrain), returns `{ x, y, z, adjusted: false }`.
 * Otherwise spirals outward deterministically to find the nearest valid dry low-slope spot.
 */
export function ensureDryLandPosition(
  x: number,
  y: number,
  groundAt: (x: number, y: number) => number,
  opts?: { minElevationM?: number; maxSpreadM?: number; maxRadiusM?: number },
): PlacementResult {
  const h = groundAt(x, y);
  if (isFlatTestTerrain(groundAt)) {
    return { x, y, z: Math.max(0, h), adjusted: false };
  }
  const minH = opts?.minElevationM ?? 1.0;
  const maxSpread = opts?.maxSpreadM ?? 24;
  const maxR = opts?.maxRadiusM ?? 4_000;

  if (h >= minH && localSlopeSpreadM(x, y, groundAt, 60) <= maxSpread) {
    return { x, y, z: h, adjusted: false };
  }

  let best: { x: number; y: number; z: number; score: number } | null = null;
  for (let r = 120; r <= maxR; r += r < 800 ? 120 : 240) {
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const cx = Math.round(x + Math.cos(ang) * r);
      const cy = Math.round(y + Math.sin(ang) * r);
      const cz = groundAt(cx, cy);
      if (cz < minH) continue;
      const spread = localSlopeSpreadM(cx, cy, groundAt, 60);
      if (spread <= maxSpread) {
        return { x: cx, y: cy, z: cz, adjusted: true };
      }
      const score = spread + r * 0.01;
      if (!best || score < best.score) best = { x: cx, y: cy, z: cz, score };
    }
  }
  if (best) return { x: best.x, y: best.y, z: best.z, adjusted: true };

  return { x, y, z: Math.max(0, h), adjusted: false };
}

/**
 * Ensure `(x, y)` sits over open water (`groundAt(x, y) <= maxElevationM`, default `0.1 m`).
 * If already on water (or on flat test terrain), returns `{ x, y, z: 0, adjusted: false }`.
 */
export function ensureOpenWaterPosition(
  x: number,
  y: number,
  groundAt: (x: number, y: number) => number,
  opts?: { maxElevationM?: number; maxRadiusM?: number },
): PlacementResult {
  const h = groundAt(x, y);
  if (isFlatTestTerrain(groundAt)) {
    return { x, y, z: 0, adjusted: false };
  }
  const maxH = opts?.maxElevationM ?? 0.1;
  const maxR = opts?.maxRadiusM ?? 8_000;

  if (h <= maxH) {
    return { x, y, z: 0, adjusted: false };
  }

  for (let r = 250; r <= maxR; r += r < 2_000 ? 250 : 500) {
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const cx = Math.round(x + Math.cos(ang) * r);
      const cy = Math.round(y + Math.sin(ang) * r);
      if (groundAt(cx, cy) <= maxH) {
        return { x: cx, y: cy, z: 0, adjusted: true };
      }
    }
  }

  return { x, y, z: 0, adjusted: false };
}
