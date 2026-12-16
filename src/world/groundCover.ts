import { GROUND, LC_CELLS, LC_CELL_M, lcClass, lcCover, type LandCoverField } from './landcover';

// Pure deterministic procedural ground cover placement for Iceland:
// turns elevation, slope, aperiodic cluster noise, and (when available) 20 m ESA WorldCover into
// plausible scattered 3D volcanic basalt boulders, mossy lava hummocks ("hraun"), sub-arctic dwarf
// birch/willow scrub, and heather/sedge tussock clumps.
//
// Zero Three.js dependencies so placement can be unit-tested directly in Vitest.

export const COVER_KIND = {
  rock: 0,
  lavaMound: 1,
  scrub: 2,
  tussock: 3,
} as const;
export type CoverKind = (typeof COVER_KIND)[keyof typeof COVER_KIND];

/** Floats per item in a GroundCoverPlan buffer: [worldX, worldY, groundH, widthM, heightM, yawRad, tint01, snowMix01]. */
export const COVER_STRIDE = 8;

/** Side length (metres) of one streamed ground-cover patch. */
export const COVER_PATCH_M = 800;

/** Cell spacing (metres) evaluated inside each patch (matches 20 m ESA WorldCover cells). */
export const COVER_STEP_M = 20;

export interface CoverExclusion {
  x: number;
  y: number;
  radiusM: number;
}

export interface GroundCoverPlan {
  rock: Float32Array;
  nRock: number;
  lavaMound: Float32Array;
  nLavaMound: number;
  scrub: Float32Array;
  nScrub: number;
  tussock: Float32Array;
  nTussock: number;
}

export interface CoverPatchInput {
  /** World coordinates (metres, x east, y north) of the patch's south-west corner. */
  x0: number;
  y0: number;
  /** Terrain height function in world metres (x east, y north). */
  heightAt: (x: number, y: number) => number;
  /** Optional 20 m landcover lookup returning the raw ESA byte (0 if unavailable). */
  landByteAt?: (x: number, y: number) => number;
  /** Density scale from the scenery tier (low ~0.55, medium 1.0, high 1.4). */
  density?: number;
  /** Exclusion discs (airfields, aprons) kept completely clear of rocks and scrub. */
  exclusions?: readonly CoverExclusion[];
  /** Optional exact obstacle-clearance predicate (e.g. from AirfieldSurfaceMask). */
  isExcluded?: (x: number, y: number) => boolean;
}

function hash3(a: number, b: number, c: number): number {
  let h = (Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth continuous world-space value noise (0..1) at `scaleM` metres per lattice cell. */
export function coverNoise(x: number, y: number, scaleM: number, seed: number): number {
  const gx = x / scaleM;
  const gy = y / scaleM;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash3(x0, y0, seed) * (1 - sx) + hash3(x0 + 1, y0, seed) * sx;
  const b = hash3(x0, y0 + 1, seed) * (1 - sx) + hash3(x0 + 1, y0 + 1, seed) * sx;
  return a + (b - a) * sy;
}

/** Multi-scale organic clumping factor (0..1) so rocks, moss mounds, and scrub form natural patches & clearings. */
export function coverCluster(x: number, y: number, seed: number): number {
  const macro = coverNoise(x, y, 220, seed);
  const meso = coverNoise(x, y, 65, seed + 41);
  return macro * 0.62 + meso * 0.38;
}

/**
 * Infers a plausible Icelandic ground-cover class purely from terrain geometry and continuous world-space noise
 * when ESA WorldCover is unavailable (e.g., fallback terrain or unstreamed tiles).
 */
export function inferProceduralGroundClass(x: number, y: number, heightM: number, slope: number): number {
  if (heightM <= 1.2) return GROUND.water;
  const climate = coverNoise(x, y, 1600, 301);
  const patch = coverNoise(x, y, 360, 349);
  if (heightM + (climate - 0.5) * 160 > 740 && slope < 0.32) return GROUND.snow;
  if (slope > 0.22 || heightM + (climate - 0.5) * 140 > 430) return GROUND.bare;
  if (heightM < 55 && slope < 0.04 && climate > 0.60) return GROUND.wetland;
  if (patch > 0.50) return GROUND.moss;
  if (heightM < 180 && patch < 0.24) return GROUND.shrub;
  return GROUND.grass;
}

/** Helper to read the raw ESA landcover byte at a world position from a map of decoded tile fields. */
export function sampleLandByte(
  x: number,
  y: number,
  grid: { tileX(x: number): number; tileY(y: number): number; west(tx: number): number; north(ty: number): number; key(tx: number, ty: number): number },
  fields: ReadonlyMap<number, LandCoverField>,
): number {
  const tx = grid.tileX(x);
  const ty = grid.tileY(y);
  const field = fields.get(grid.key(tx, ty));
  if (!field) return 0;
  const c = Math.floor((x - grid.west(tx)) / LC_CELL_M);
  const r = Math.floor((grid.north(ty) - y) / LC_CELL_M);
  if (c < 0 || c >= LC_CELLS || r < 0 || r >= LC_CELLS) return 0;
  return field.bytes[r * LC_CELLS + c]!;
}

/**
 * Generates deterministic 3D ground cover instances for one `COVER_PATCH_M` square starting at `(x0, y0)`.
 * Every item sits cleanly on the terrain surface and respects water, snow, steep cliffs, urban centers, and airfield exclusions.
 */
export function generateGroundCoverPatch(input: CoverPatchInput): GroundCoverPlan {
  const { x0, y0, heightAt, landByteAt, exclusions, isExcluded } = input;
  const density = Math.max(0, input.density ?? 1);
  const cells = Math.round(COVER_PATCH_M / COVER_STEP_M);
  // Generous upper-bound scratch buffers (trimmed to exact count before returning).
  const maxEach = Math.max(64, Math.ceil(cells * cells * 0.45 * Math.max(density, 0.5)));
  const rock = new Float32Array(maxEach * COVER_STRIDE);
  const lavaMound = new Float32Array(maxEach * COVER_STRIDE);
  const scrub = new Float32Array(maxEach * COVER_STRIDE);
  const tussock = new Float32Array(maxEach * COVER_STRIDE);
  let nRock = 0;
  let nLavaMound = 0;
  let nScrub = 0;
  let nTussock = 0;

  if (density <= 0) {
    return {
      rock: rock.subarray(0, 0),
      nRock: 0,
      lavaMound: lavaMound.subarray(0, 0),
      nLavaMound: 0,
      scrub: scrub.subarray(0, 0),
      nScrub: 0,
      tussock: tussock.subarray(0, 0),
      nTussock: 0,
    };
  }

  // Quick patch-level airfield exclusion check: keep only exclusions within reach of this patch.
  const patchCx = x0 + COVER_PATCH_M * 0.5;
  const patchCy = y0 + COVER_PATCH_M * 0.5;
  const patchHalfDiag = COVER_PATCH_M * 0.72;
  const nearExcl: CoverExclusion[] = [];
  if (exclusions) {
    for (const ex of exclusions) {
      const r = ex.radiusM + patchHalfDiag;
      const dx = patchCx - ex.x;
      const dy = patchCy - ex.y;
      if (dx * dx + dy * dy <= r * r) nearExcl.push(ex);
    }
  }

  const push = (
    buf: Float32Array,
    count: number,
    wx: number,
    wy: number,
    h: number,
    w: number,
    ht: number,
    yaw: number,
    tint: number,
    snowMix: number,
  ): number => {
    if (count >= maxEach) return count;
    const o = count * COVER_STRIDE;
    buf[o] = wx;
    buf[o + 1] = wy;
    buf[o + 2] = h;
    buf[o + 3] = w;
    buf[o + 4] = ht;
    buf[o + 5] = yaw;
    buf[o + 6] = tint;
    buf[o + 7] = snowMix;
    return count + 1;
  };

  const baseCellX = Math.floor(x0 / COVER_STEP_M);
  const baseCellY = Math.floor(y0 / COVER_STEP_M);
  const SLOPE_SAMPLE_M = 8;

  for (let gy = 0; gy < cells; gy++) {
    const cyIdx = baseCellY + gy;
    for (let gx = 0; gx < cells; gx++) {
      const cxIdx = baseCellX + gx;
      // Deterministic jitter inside the 20 m cell
      const jx = 0.08 + 0.84 * hash3(cxIdx, cyIdx, 101);
      const jy = 0.08 + 0.84 * hash3(cxIdx, cyIdx, 103);
      const wx = (cxIdx + jx) * COVER_STEP_M;
      const wy = (cyIdx + jy) * COVER_STEP_M;

      // Airfield / runway clearance
      if (isExcluded?.(wx, wy)) continue;
      let excluded = false;
      for (let e = 0; e < nearExcl.length; e++) {
        const ex = nearExcl[e]!;
        const dx = wx - ex.x;
        const dy = wy - ex.y;
        if (dx * dx + dy * dy <= ex.radiusM * ex.radiusM) {
          excluded = true;
          break;
        }
      }
      if (excluded) continue;

      const h = heightAt(wx, wy);
      if (h <= 1.6) continue; // open sea, tidal surf, or lake bed

      const hx = (heightAt(wx + SLOPE_SAMPLE_M, wy) - heightAt(wx - SLOPE_SAMPLE_M, wy)) / (2 * SLOPE_SAMPLE_M);
      const hy = (heightAt(wx, wy + SLOPE_SAMPLE_M) - heightAt(wx, wy - SLOPE_SAMPLE_M)) / (2 * SLOPE_SAMPLE_M);
      const slope = Math.hypot(hx, hy);
      if (slope > 0.56) continue; // near-vertical cliff wall

      const raw = landByteAt ? landByteAt(wx, wy) : 0;
      const rawCls = lcClass(raw);
      const canopy = lcCover(raw);
      const cls = rawCls !== GROUND.none ? rawCls : inferProceduralGroundClass(wx, wy, h, slope);

      if (cls === GROUND.water || cls === GROUND.built) continue;
      // Skip dense forest interior (already populated by WorldTrees)
      const forestMask = canopy >= 4 ? 0.15 : canopy >= 2 ? 0.45 : 1.0;

      // Alpine snow dusting factor matching the shader's May-1986 snowline (~540..880 m)
      const snowNoise = coverNoise(wx, wy, 1400, 509);
      const snowElev = h + (snowNoise - 0.5) * 240;
      const snowMix = cls === GROUND.snow ? 1.0 : Math.min(1, Math.max(0, (snowElev - 520) / 340));

      // Organic per-kind clumping fields
      const cRock = coverCluster(wx, wy, 701);
      const cMoss = coverCluster(wx, wy, 733);
      const cScrub = coverCluster(wx, wy, 769);
      const cTuss = coverCluster(wx, wy, 809);

      const roll = hash3(cxIdx, cyIdx, 199);
      const sSize = hash3(cxIdx, cyIdx, 227);
      const sAspect = hash3(cxIdx, cyIdx, 251);
      const yaw = hash3(cxIdx, cyIdx, 277) * Math.PI * 2;
      const tint = Math.min(1, Math.max(0, coverNoise(wx, wy, 180, 311) * 0.72 + hash3(cxIdx, cyIdx, 337) * 0.28));

      // 1. Volcanic basalt boulders & mountain scree outcrops
      let rockProb = 0;
      if (cls === GROUND.bare) rockProb = 0.14;
      else if (cls === GROUND.moss) rockProb = 0.085;
      else if (cls === GROUND.grass || cls === GROUND.shrub) rockProb = 0.032;
      else if (cls === GROUND.snow && slope > 0.18) rockProb = 0.055; // rocky alpine outcrops jutting from snow
      // Scree aprons & coastal basalt boulders get extra density
      if (slope > 0.13 && slope < 0.46) rockProb += 0.10 * Math.min(1, (slope - 0.13) / 0.20);
      if (h > 2.0 && h < 22.0 && slope > 0.04) rockProb += 0.055;
      rockProb *= (0.25 + 1.45 * cRock) * density * forestMask;

      if (roll < rockProb) {
        const w = (1.1 + 3.1 * sSize * sSize) * (cls === GROUND.bare || slope > 0.18 ? 1.2 : 0.92);
        const ht = w * (0.42 + 0.34 * sAspect);
        nRock = push(rock, nRock, wx, wy, h, w, ht, yaw, tint, snowMix * (1 - Math.min(slope * 1.8, 0.85)));
        continue;
      }

      if (cls === GROUND.snow || snowMix > 0.78) continue;

      // 2. Iconic Icelandic mossy lava hummocks ("hraun")
      let moundProb = 0;
      if (cls === GROUND.moss && h < 420 && slope < 0.28) moundProb = 0.18;
      else if (cls === GROUND.bare && h < 260 && slope < 0.20 && cMoss > 0.55) moundProb = 0.065;
      else if ((cls === GROUND.grass || cls === GROUND.shrub) && h < 280 && slope < 0.22 && cMoss > 0.62) moundProb = 0.045;
      moundProb *= (0.18 + 1.60 * cMoss) * density * forestMask * (1 - snowMix);

      const roll2 = hash3(cxIdx, cyIdx, 401);
      if (roll2 < moundProb) {
        const w = 1.9 + 3.2 * sSize;
        const ht = 0.65 + 1.25 * sAspect * (0.6 + 0.4 * sSize);
        nLavaMound = push(lavaMound, nLavaMound, wx, wy, h, w, ht, yaw, tint, snowMix);
        continue;
      }

      // 3. Sub-arctic dwarf birch & willow scrub (sheltered valleys, heath, field margins below 300 m)
      let scrubProb = 0;
      if (h < 300 && slope < 0.30) {
        if (cls === GROUND.shrub) scrubProb = 0.24;
        else if (cls === GROUND.grass || cls === GROUND.forest) scrubProb = 0.095;
        else if (cls === GROUND.moss && h < 210) scrubProb = 0.055;
        else if (cls === GROUND.wetland && h < 140) scrubProb = 0.065;
        else if (cls === GROUND.field && cScrub > 0.70) scrubProb = 0.025; // occasional hedgerow/margin scrub
      }
      scrubProb *= (0.15 + 1.65 * cScrub) * density * forestMask * (1 - snowMix);

      const roll3 = hash3(cxIdx, cyIdx, 449);
      if (roll3 < scrubProb) {
        const elevScale = Math.max(0.55, 1.08 - h / 380);
        const w = (1.6 + 2.5 * sSize) * elevScale;
        const ht = (0.95 + 1.65 * sAspect) * elevScale;
        nScrub = push(scrub, nScrub, wx, wy, h, w, ht, yaw, tint, snowMix * 0.5);
        continue;
      }

      // 4. Low arctic heather, sedge & grass tussock clumps (high low-level speed sensation)
      let tussProb = 0;
      if (h < 380 && slope < 0.32) {
        if (cls === GROUND.grass || cls === GROUND.wetland) tussProb = 0.24;
        else if (cls === GROUND.shrub) tussProb = 0.20;
        else if (cls === GROUND.moss) tussProb = 0.14;
        else if (cls === GROUND.field) tussProb = 0.065;
      }
      tussProb *= (0.25 + 1.45 * cTuss) * density * forestMask * (1 - snowMix);

      const roll4 = hash3(cxIdx, cyIdx, 499);
      if (roll4 < tussProb) {
        const w = 1.1 + 1.7 * sSize;
        const ht = 0.45 + 0.72 * sAspect;
        nTussock = push(tussock, nTussock, wx, wy, h, w, ht, yaw, tint, snowMix * 0.4);
      }
    }
  }

  return {
    rock: rock.subarray(0, nRock * COVER_STRIDE),
    nRock,
    lavaMound: lavaMound.subarray(0, nLavaMound * COVER_STRIDE),
    nLavaMound,
    scrub: scrub.subarray(0, nScrub * COVER_STRIDE),
    nScrub,
    tussock: tussock.subarray(0, nTussock * COVER_STRIDE),
    nTussock,
  };
}
