import { runwayFrame, type RunwaySpec } from '../sim';

// Pure deterministic airfield pavement & graded-verge spatial mask.
// Replaces giant 2.5 km circular vegetation blackouts with exact oriented runway, blast-pad,
// Keflavik HAS dispersal apron, and placeholder building footprints so mown verge grass grows
// naturally right up to tarmac edges while keeping obstacles clear of active strips and pads.
//
// Zero Three.js or DOM dependencies so placement can be unit-tested in Vitest.

export type AirfieldZone = 'paved' | 'mown' | 'wild';

export interface AirfieldLike {
  id: string;
  x: number;
  y: number;
  radiusM: number;
  runways: readonly RunwaySpec[];
}

export interface OrientedBox {
  cx: number;
  cy: number;
  ux: number;
  uy: number;
  halfLen: number;
  halfWid: number;
}

interface AirfieldCluster {
  x: number;
  y: number;
  maxR: number;
  boxes: OrientedBox[];
}

export interface AirfieldZoneSample {
  zone: AirfieldZone;
  /** Signed distance (m) outside the nearest paved pad (<= 0 means on pavement / building footprint). */
  distToPavedM: number;
}

export interface AirfieldSurfaceMask {
  sampleZone(x: number, y: number): AirfieldZoneSample;
  /** True for any point on pavement or inside the 42 m obstacle-free graded strip/verge. */
  isClearedForObstacles(x: number, y: number): boolean;
}

export const MOWN_VERGE_WIDTH_M = 42;
const RUNWAY_OVER_M = 64;
const RUNWAY_SHOULDER_M = 5;

function boxFromRunwayOffset(
  x0: number,
  y0: number,
  ux: number,
  uy: number,
  alongMin: number,
  alongMax: number,
  acrossMin: number,
  acrossMax: number,
): OrientedBox {
  const alongMid = (alongMin + alongMax) * 0.5;
  const acrossMid = (acrossMin + acrossMax) * 0.5;
  const lx = -uy;
  const ly = ux;
  return {
    cx: x0 + ux * alongMid + lx * acrossMid,
    cy: y0 + uy * alongMid + ly * acrossMid,
    ux,
    uy,
    halfLen: (alongMax - alongMin) * 0.5,
    halfWid: (acrossMax - acrossMin) * 0.5,
  };
}

/** Euclidean distance outside an oriented rectangle (`<= 0` when inside). */
function distOutsideBox(x: number, y: number, b: OrientedBox): number {
  const dx = x - b.cx;
  const dy = y - b.cy;
  const projAlong = Math.abs(dx * b.ux + dy * b.uy) - b.halfLen;
  const projAcross = Math.abs(-dx * b.uy + dy * b.ux) - b.halfWid;
  if (projAlong <= 0 && projAcross <= 0) return Math.max(projAlong, projAcross);
  return Math.hypot(Math.max(projAlong, 0), Math.max(projAcross, 0));
}

/**
 * Builds an exact multi-airfield pavement + graded-verge mask.
 * In `standalone` mode (`includePlaceholders`), also masks Keflavik's standalone placeholder hangars/tanks.
 */
export function buildAirfieldSurfaceMask(
  airfields: readonly AirfieldLike[],
  keflavikId = 'BIKF',
  includePlaceholders = false,
): AirfieldSurfaceMask {
  const clusters: AirfieldCluster[] = airfields.map((af) => {
    const boxes: OrientedBox[] = [];
    for (const rwSpec of af.runways) {
      const rw = runwayFrame(rwSpec);
      boxes.push(
        boxFromRunwayOffset(
          rw.x0,
          rw.y0,
          rw.ux,
          rw.uy,
          -RUNWAY_OVER_M,
          rw.length + RUNWAY_OVER_M,
          -(rwSpec.widthM * 0.5 + RUNWAY_SHOULDER_M),
          rwSpec.widthM * 0.5 + RUNWAY_SHOULDER_M,
        ),
      );
    }

    if (af.id === keflavikId && af.runways.length > 0) {
      const rw = runwayFrame(af.runways[0]!);
      // 6 NATO Hardened Aircraft Shelters (HAS) + dispersal aprons along south-west QRA row (see keflavikBase.ts)
      boxes.push(boxFromRunwayOffset(rw.x0, rw.y0, rw.ux, rw.uy, 325, 780, 218, 316));
      // South-west QRA radar + crash tender / bowser apron lane
      boxes.push(boxFromRunwayOffset(rw.x0, rw.y0, rw.ux, rw.uy, 395, 900, 155, 250));
      // North-east ATC surveillance tower, HH-3E patrol ramp, crash tender & bowser pads
      boxes.push(boxFromRunwayOffset(rw.x0, rw.y0, rw.ux, rw.uy, 895, 1380, -252, -130));

      if (includePlaceholders) {
        // Standalone fallback hangars, tower & fuel farm (see airfield.ts placeholderBuildings)
        boxes.push(boxFromRunwayOffset(rw.x0, rw.y0, rw.ux, rw.uy, -840, -200, -390, -250));
        boxes.push(boxFromRunwayOffset(rw.x0, rw.y0, rw.ux, rw.uy, 470, 2260, -365, -210));
        boxes.push(boxFromRunwayOffset(rw.x0, rw.y0, rw.ux, rw.uy, 265, 475, 345, 415));
      }
    }

    let maxR = af.radiusM + RUNWAY_OVER_M + MOWN_VERGE_WIDTH_M + 80;
    for (const b of boxes) {
      const r = Math.hypot(b.cx - af.x, b.cy - af.y) + Math.hypot(b.halfLen, b.halfWid) + MOWN_VERGE_WIDTH_M + 20;
      if (r > maxR) maxR = r;
    }

    return { x: af.x, y: af.y, maxR, boxes };
  });

  const sampleZone = (x: number, y: number): AirfieldZoneSample => {
    let bestDist = Infinity;
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i]!;
      const dx = x - c.x;
      const dy = y - c.y;
      if (dx * dx + dy * dy > c.maxR * c.maxR) continue;
      for (let j = 0; j < c.boxes.length; j++) {
        const d = distOutsideBox(x, y, c.boxes[j]!);
        if (d < bestDist) bestDist = d;
        if (bestDist <= 0) return { zone: 'paved', distToPavedM: bestDist };
      }
    }
    if (bestDist <= 0) return { zone: 'paved', distToPavedM: bestDist };
    if (bestDist <= MOWN_VERGE_WIDTH_M) return { zone: 'mown', distToPavedM: bestDist };
    return { zone: 'wild', distToPavedM: bestDist };
  };

  return {
    sampleZone,
    isClearedForObstacles: (x: number, y: number) => sampleZone(x, y).zone !== 'wild',
  };
}
