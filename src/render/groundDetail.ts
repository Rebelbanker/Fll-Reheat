import { snowDriftNode, snowDriftUniforms } from './tsl/snowDrift';
import { renderScaleUniforms } from './tsl/renderScale';
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three';
import {
  abs, clamp, dFdx, dFdy, dot, float, floor, Fn, fract, If, int, max, min, mix, mod, normalize, pow, sin, smoothstep, sqrt, step, struct, texture, vec2, vec3, vec4,
} from 'three/tsl';
import { DETAIL_REACH as R, FAR_DETAIL, MAT_VARY } from '../world/detailReach';
import { LC_CELLS } from '../world/landcover';
import { MATERIAL_LAYERS, MATERIAL_SLOT_COUNT, VARIANT_SLOT_BY_BASE } from './materialArray';
import { DESERT_RELIEF_METRES, HUMP_METRES, HUMP_SETS, RELIEF_METRES, humpsNode, patchIdNode, patchShift, reliefLod, reliefNode } from './groundRelief';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { gnoise2Node, hash22Node, texArrayGrad, texArrayLevel, texSampleGrad, texSampleLod, type TslVal } from './tsl/noiseNodes';
import { wxTslUniforms } from './tsl/weatherNodes';

// Build C4c: `?gdbg=layer` paints each pixel with the colour of the ground material layer that wins there (magenta: no material), `?gdbg=weights`
// with the land-cover weights (red rock, green grass and fields, blue wetland) and `?gdbg=photo` with the plain photo, so the ground weights can be
// looked at from a picture. Read once when the shader is built; without it nothing is added to the shader.
/** Test switch: height of the lava humps against normal (`?humps=`, 0 = none). */
const HUMP_TEST = (() => { const v = typeof location === 'undefined' ? NaN : Number(new URLSearchParams(location.search).get('humps') ?? NaN); return Number.isFinite(v) ? v : 1; })();
const GROUND_DEBUG: string | null = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('gdbg') : null;
const DEBUG_LAYER_COLOURS: Record<(typeof MATERIAL_LAYERS)[number], [number, number, number]> = {
  basalt: [0.12, 0.12, 0.16], 'black-sand': [0.0, 0.0, 0.5], cliff: [0.5, 0.3, 0.1], grass: [0.1, 0.5, 0.1], gravel: [0.7, 0.7, 0.7], heath: [0.5, 0.5, 0.1],
  'moss-lava': [0.1, 0.5, 0.5], snow: [1.0, 1.0, 1.0], ice: [0.5, 0.8, 1.0], wetland: [0.9, 0.5, 0.0], farmland: [0.6, 1.0, 0.2], pahoehoe: [0.6, 0.1, 0.6],
};

/** Array layers of the two materials the shader reads outside the biome picker (their normals are MATERIAL_LAYER_COUNT layers further on). */
const SNOW_LAYER = MATERIAL_LAYERS.indexOf('snow');
const ICE_LAYER = MATERIAL_LAYERS.indexOf('ice');

// High-resolution tiling-free ground material synthesis for Iceland (worldTerrain.ts).
//
// Eliminates all periodic stamp/grid artifacts at every altitude (20 ft to 40,000 ft) by combining:
// 1. True aperiodic world-space GLSL gradient fBM & ridged multifractal noise (infinite period across the island)
//    for macro features: alpine snowline, rock outcrops, soil/moisture variation, and flood-basalt strata warping.
// 2. GPU Simplex/Hex-Grid Stochastic Texture Sampling (3-tap textureGrad with per-cell random UV offsets & sharpened
//    barycentric weights) for 512x512 seamless PBR detail & analytic normal/AO/puddle maps.
// 3. Soft 4-tap blended 20 m ESA WorldCover biomes + automatic procedural Icelandic biome fallback when landcover
//    tiles are outside streaming range, with anti-stretch triplanar basalt cliffs and wind-carved snow sastrugi.
// 4. Physically grounded terrain lighting: directional relief + cool North Atlantic sky hemisphere bounce +
//    micro cavity AO + Schlick Fresnel reflections + live rain wetness & standing puddles.

/**
 * Metres of ground covered by one base texture unit for each hex-tiled detail octave.
 *   0: fine surface texture (5.5 m)
 *   1: secondary cross-scale micro grain (2.9 m)
 *   2: meso rock/moss/snow structure (24 m)
 *   3: broad tonal variation (88 m, always hex-tiled + aperiodically modulated)
 *   4: sub-metre TFR ground-rush micro-grain (0.90 m, visible below 240 m AGL)
 */
export const DETAIL_SCALES = [
  { metres: 4.2, angle: 0.0 },
  { metres: 2.3, angle: 1.27 },
  { metres: 18.0, angle: 0.83 },
  { metres: 76.0, angle: 1.94 },
  { metres: 0.85, angle: 0.52 },
  // 2K material layers allow 5.2 m fine + 41.7 m @ 37° macro spans at identical close-up texel density (4x less tile repeat).
  { metres: 5.2, angle: 0.0 },
  { metres: 41.7, angle: 0.6457718 },
] as const;

/** Where on the base lattice (0..1 each way) a point east / south of the origin falls for scale `k`, in double precision. */
export function noiseOffset(k: number, east: number, south: number): [number, number] {
  const { metres, angle } = DETAIL_SCALES[k]!;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const u = (c * east - s * south) / metres;
  const v = (s * east + c * south) / metres;
  return [u - Math.floor(u), v - Math.floor(v)];
}

const hash2 = (x: number, y: number, seed: number): number => {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Fast periodic 2D value noise using bitmask wrapping (period MUST be a power of 2). */
function makePeriodicGrid(period: number, seed: number): Float32Array {
  const g = new Float32Array(period * period);
  for (let y = 0; y < period; y++) {
    for (let x = 0; x < period; x++) {
      g[y * period + x] = hash2(x, y, seed);
    }
  }
  return g;
}

function samplePeriodicGrid(grid: Float32Array, period: number, u: number, v: number): number {
  const mask = period - 1;
  const x = (u - Math.floor(u)) * period;
  const y = (v - Math.floor(v)) * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  // Quintic C2 smoothstep prevents grid-aligned creases in analytic normal maps
  const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const ix0 = x0 & mask;
  const ix1 = (x0 + 1) & mask;
  const iy0 = (y0 & mask) * period;
  const iy1 = ((y0 + 1) & mask) * period;
  const a = grid[iy0 + ix0]! * (1 - sx) + grid[iy0 + ix1]! * sx;
  const b = grid[iy1 + ix0]! * (1 - sx) + grid[iy1 + ix1]! * sx;
  return a + (b - a) * sy;
}

interface PeriodicFbm {
  grids: Float32Array[];
  periods: number[];
  amps: number[];
  invNorm: number;
}

function makePeriodicFbm(basePeriod: number, seed: number, octaves: number, persistence = 0.5): PeriodicFbm {
  const grids: Float32Array[] = [];
  const periods: number[] = [];
  const amps: number[] = [];
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const p = basePeriod << o;
    grids.push(makePeriodicGrid(p, seed + o * 37));
    periods.push(p);
    amps.push(amp);
    norm += amp;
    amp *= persistence;
  }
  return { grids, periods, amps, invNorm: 1 / norm };
}

function samplePeriodicFbm(f: PeriodicFbm, u: number, v: number): number {
  let sum = 0;
  for (let o = 0; o < f.grids.length; o++) {
    sum += f.amps[o]! * samplePeriodicGrid(f.grids[o]!, f.periods[o]!, u, v);
  }
  return sum * f.invNorm;
}

interface WorleyGrid {
  cells: number;
  mask: number;
  px: Float32Array;
  py: Float32Array;
}

function makeWorleyGrid(cells: number, seed: number): WorleyGrid {
  const n = cells * cells;
  const px = new Float32Array(n);
  const py = new Float32Array(n);
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const idx = y * cells + x;
      px[idx] = 0.12 + 0.76 * hash2(x, y, seed);
      py[idx] = 0.12 + 0.76 * hash2(x, y, seed + 13);
    }
  }
  return { cells, mask: cells - 1, px, py };
}

function sampleWorleyGrid(g: WorleyGrid, u: number, v: number): number {
  const x = (u - Math.floor(u)) * g.cells;
  const y = (v - Math.floor(v)) * g.cells;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  let best = 4;
  for (let j = -1; j <= 1; j++) {
    const gy = cy + j;
    const wy = (gy & g.mask) * g.cells;
    for (let i = -1; i <= 1; i++) {
      const gx = cx + i;
      const idx = wy + (gx & g.mask);
      const dx = gx + g.px[idx]! - x;
      const dy = gy + g.py[idx]! - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) best = d2;
    }
  }
  return Math.min(Math.sqrt(best) / 0.78, 1);
}

/**
 * Seamless 512x512 domain-warped procedural PBR detail texture (all 4 channels mean-centered at 0.5):
 *   R: soft organic soil/moss/meadow variation (also drives lake ripples)
 *   G: crisp high-frequency mineral/basalt grain (also drives lake ripples)
 *   B: ridged volcanic cracks & anisotropic wind-drift ripples
 *   A: multi-scale domain-warped Worley clumping (moss cushions, lava hummocks, scree pebbles)
 */
export function groundNoiseTexture(): DataTexture {
  const size = 512;
  const data = new Uint8Array(size * size * 4);
  const warpX = makePeriodicFbm(4, 17, 3, 0.5);
  const warpY = makePeriodicFbm(4, 53, 3, 0.5);
  const fbmR = makePeriodicFbm(8, 11, 5, 0.52);
  const fbmG = makePeriodicFbm(16, 31, 4, 0.56);
  const fbmRidge = makePeriodicFbm(8, 71, 4, 0.5);
  const wCoarse = makeWorleyGrid(16, 91);
  const wFine = makeWorleyGrid(32, 137);
  const stretch = (val: number, gain: number) => Math.min(Math.max(0.5 + (val - 0.5) * gain, 0), 1);

  for (let j = 0; j < size; j++) {
    const v = j / size;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const dx = (samplePeriodicFbm(warpX, u, v) - 0.5) * 0.14;
      const dy = (samplePeriodicFbm(warpY, u, v) - 0.5) * 0.14;
      const wu = u + dx;
      const wv = v + dy;

      const r = stretch(samplePeriodicFbm(fbmR, wu, wv), 1.85);
      const g = stretch(samplePeriodicFbm(fbmG, wu + 0.17, wv - 0.23), 1.95);
      // Anisotropic ridged fracture / sastrugi channel (stretched gently along one axis)
      const rv = samplePeriodicFbm(fbmRidge, wu * 1.0 + wv * 0.5, wv * 2.0 - wu * 0.25);
      const ridge = 1 - Math.abs(2 * rv - 1);
      const b = Math.min(Math.max((ridge * ridge - 0.28) / 0.72, 0), 1);
      // Domain-warped 2-scale Worley clumps (never grid-like)
      const clumps = sampleWorleyGrid(wCoarse, wu, wv) * 0.62 + sampleWorleyGrid(wFine, u + dx * 0.6, v + dy * 0.6) * 0.38;

      const k = (j * size + i) * 4;
      data[k] = Math.round(r * 255);
      data[k + 1] = Math.round(g * 255);
      data[k + 2] = Math.round(b * 255);
      data[k + 3] = Math.round(clumps * 255);
    }
  }

  // Mean-center every channel at 0.5 so detail darkens and brightens satellite photos equally.
  for (let c = 0; c < 4; c++) {
    let sum = 0;
    for (let k = c; k < data.length; k += 4) sum += data[k]!;
    const shift = 127.5 - sum / (size * size);
    for (let k = c; k < data.length; k += 4) data[k] = Math.round(Math.min(Math.max(data[k]! + shift, 0), 255));
  }

  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Seamless 512x512 analytic terrain micro-normal + cavity AO + rain-puddle mask texture:
 *   R, G: tangent-space slope (nx, nz) mapped to 0..255 (128 = flat)
 *   B:    micro cavity AO (0.40..1.0) darkening volcanic cracks, lava seams, and moss crevices
 *   A:    organic low-spot puddle depression mask (0..1) where rainwater pools on flat ground
 */
export function groundNormalTexture(): DataTexture {
  const size = 512;
  const h = new Float32Array(size * size);
  const puddle = new Float32Array(size * size);
  const warpX = makePeriodicFbm(4, 211, 3, 0.5);
  const warpY = makePeriodicFbm(4, 251, 3, 0.5);
  const rockFbm = makePeriodicFbm(8, 107, 5, 0.54);
  const cragFbm = makePeriodicFbm(16, 149, 4, 0.5);
  const puddleFbm = makePeriodicFbm(4, 241, 4, 0.5);
  const pebbles = makeWorleyGrid(32, 193);

  for (let j = 0; j < size; j++) {
    const v = j / size;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const dx = (samplePeriodicFbm(warpX, u, v) - 0.5) * 0.12;
      const dy = (samplePeriodicFbm(warpY, u, v) - 0.5) * 0.12;
      const rock = samplePeriodicFbm(rockFbm, u + dx, v + dy);
      const crag = 1 - Math.abs(2 * samplePeriodicFbm(cragFbm, u - dy * 0.7, v + dx * 0.7) - 1);
      const peb = 1 - sampleWorleyGrid(pebbles, u + dx * 0.5, v + dy * 0.5);
      h[j * size + i] = rock * 0.48 + crag * crag * 0.30 + peb * 0.22;
      puddle[j * size + i] = 1 - samplePeriodicFbm(puddleFbm, u + dx * 0.6, v + dy * 0.6);
    }
  }

  const data = new Uint8Array(size * size * 4);
  const strength = 8.5;
  const mask = size - 1;
  for (let j = 0; j < size; j++) {
    const jm = ((j - 1) & mask) * size;
    const j0 = j * size;
    const jp = ((j + 1) & mask) * size;
    for (let i = 0; i < size; i++) {
      const im = (i - 1) & mask;
      const ip = (i + 1) & mask;
      const gx = (h[j0 + ip]! - h[j0 + im]!) * strength;
      const gz = (h[jp + i]! - h[jm + i]!) * strength;
      const invLen = 1 / Math.hypot(gx, gz, 1);
      const nx = -gx * invLen;
      const nz = -gz * invLen;
      const hc = h[j0 + i]!;
      const avg = (h[j0 + im]! + h[j0 + ip]! + h[jm + i]! + h[jp + i]!) * 0.25;
      const ao = Math.min(1, Math.max(0.40, 0.87 + (hc - avg) * 4.2 + (hc - 0.5) * 0.28));
      const k = (j0 + i) * 4;
      data[k] = Math.round(Math.min(Math.max(nx * 0.5 + 0.5, 0), 1) * 255);
      data[k + 1] = Math.round(Math.min(Math.max(nz * 0.5 + 0.5, 0), 1) * 255);
      data[k + 2] = Math.round(ao * 255);
      data[k + 3] = Math.round(Math.min(Math.max(puddle[j0 + i]!, 0), 1) * 255);
    }
  }

  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export type TslTexNode = ReturnType<typeof texture>;

export interface GroundDetailBindings {
  uNoiseTex: TslTexNode;
  uGroundNrmTex: TslTexNode;
  uLandTex: TslTexNode;
  uHasLand: TslVal;
  uNoiseOff: readonly TslVal[];
  uTileOriginKm: TslVal;
  uRelief: TslVal;
  uDetail: TslVal;
  vNrm: TslVal;
  /** The smooth 64 m mesh normal, when vNrm carries finer detail (Build C2). The snow line follows mostly this one: a sharp slope cut-off on the
   * 20 m normal turns the snow edge along a crest into steps the size of the 20 m grid. Defaults to vNrm. */
  vNrmBroad?: TslVal;
  /** Build C3: the ground material array (materialArray.ts) and whether it is loaded and switched on (0 or 1). Omitted: no material layer. */
  uMatTex?: TslTexNode;
  uMatOn?: TslVal;
  uMatSize?: TslVal;
  uMatAvgMip?: TslVal;
  /** Build C4: the altitude in metres where snow half covers the ground (the season sets it). Omitted: 715, early autumn. */
  uSnowline?: TslVal;
  /** Build C4: how drab snow-free ground looks, 0 = the summer photo .. 1 = deep winter. Omitted: 0. */
  uDrab?: TslVal;
  /** Desert ground (settled when the shader is built, so the northern maps' shader is the same as without it): no lava, moss or lawns, dry lakes, tan stone. */
  desert?: boolean;
  /** Signed geomorphology & D8 hydraulic erosion index (-1 sharp ridge .. +1 concave gully/talus). Omitted: 0. */
  vErosion?: TslVal;
  /** Uniform-control-flow tile coordinate screen derivatives so callers can invoke ground detail inside `If(needLand)`. */
  tileDx?: TslVal;
  tileDy?: TslVal;
  /** Unit vector from the ground to the camera, and how far out the ground relief reaches in metres, 0 = off (groundRelief.ts). Omitted: no relief. */
  toCam?: TslVal;
  uReliefReach?: TslVal;
}

export interface GroundDetailResult {
  /** Linear surface albedo ready for PBR diffuse + CSM shadows. */
  albedo: TslVal;
  /** World-space perturbed micro-normal (flat inside rain puddles). */
  normalW: TslVal;
  /** PBR roughness (0.08..0.96). */
  roughness: TslVal;
  /** Dielectric specular intensity weight (stronger on snow, wet basalt, puddles). */
  specWeight: TslVal;
  /** Combined snow + glacier mask (0..1). */
  snowMask: TslVal;
  /** Build G3: 0 to 1, how much of the pixel mirrors the sky (standing water; a faint sheen on flat wet ground). */
  wetMirror: TslVal;
  /** 0 to 1: direct sunlight left after the ground relief's own small shadows (1 = none). */
  reliefSun: TslVal;
}

/** Rotate & scale tile-local `(east, south)` coordinates in metres by `DETAIL_SCALES[k]`. */
function scaleTileUv(tile: TslVal, k: number): TslVal {
  const { metres, angle } = DETAIL_SCALES[k]!;
  const c = Math.cos(angle) / metres;
  const s = Math.sin(angle) / metres;
  return vec2(tile.x.mul(c).sub(tile.y.mul(s)), tile.x.mul(s).add(tile.y.mul(c)));
}

/**
 * 3-tap simplex/hex-grid stochastic sampler in TSL (`textureGrad` preserves hardware mipmaps & anisotropy).
 * `ddx`/`ddy` MUST be computed in uniform control flow by the caller.
 */
function texHexNode(texNode: TslTexNode, uv: TslVal, ddx: TslVal, ddy: TslVal): TslVal {
  const uvVar = uv.toVar();
  const st = vec2(uvVar.x.mul(0.71).sub(uvVar.y.mul(0.4099187)), uvVar.y.mul(0.8198374)).toVar();
  const i0 = floor(st).toVar();
  const fr = fract(st).toVar();
  const gt = fr.x.greaterThan(fr.y).toVar();
  const i1 = gt.select(i0.add(vec2(1.0, 0.0)), i0.add(vec2(0.0, 1.0)));
  const i2 = i0.add(vec2(1.0, 1.0));
  const wRaw = gt.select(
    vec3(float(1.0).sub(fr.x), fr.x.sub(fr.y), fr.y),
    vec3(float(1.0).sub(fr.y), fr.y.sub(fr.x), fr.x),
  ).toVar();
  const wPow = pow(max(wRaw, vec3(0.0001)), vec3(2.4)).toVar();
  const w = wPow.div(wPow.x.add(wPow.y).add(wPow.z)).toVar();
  const s0 = texSampleGrad(texNode, uvVar.add(hash22Node(i0)), ddx, ddy);
  const s1 = texSampleGrad(texNode, uvVar.add(hash22Node(i1)), ddx, ddy);
  const s2 = texSampleGrad(texNode, uvVar.add(hash22Node(i2)), ddx, ddy);
  return s0.mul(w.x).add(s1.mul(w.y)).add(s2.mul(w.z));
}

/** Satellite photos are measured under white light with the sky's blue taken out as grey; a desert seen by eye or camera is warmer and a little richer. */
export const desertWarm = (c: TslVal): TslVal => mix(vec3(dot(c, vec3(0.299, 0.587, 0.114))), c, 1.25).mul(vec3(1.17, 1.07, 0.84));

/** What the end of the ground shader makes of a colour. Desert photos are stored the other way round (build_imagery_s2.py), so they come out as the ground really is. */
export const desertTone = (c: TslVal): TslVal => {
  const k = pow(max(desertWarm(c), vec3(0.001)), vec3(1.13)).mul(1.75);
  return k.div(k.mul(0.82).add(1.0)).mul(1.24);
};

const GroundDetailStruct = struct(
  {
    albedo: 'vec3',
    normalW: 'vec3',
    roughness: 'float',
    specWeight: 'float',
    snowMask: 'float',
    wetMirror: 'float',
    reliefSun: 'float',
  },
  'GroundDetailStruct',
);

/**
 * Build tiling-free, biome-stratified, hex-tiled PBR ground material evaluation nodes for a tile of `tileM` metres.
 */
export function createGroundDetailNode(
  tileM: number,
  b: GroundDetailBindings,
): (photo: TslVal, tile: TslVal, depth: TslVal, coastalWet: TslVal, worldY: TslVal) => GroundDetailResult {
  const cellM = tileM / LC_CELLS;
  const desert = b.desert ?? false;

  const evalGroundDetail = Fn(
    ([photo, tile, depth, coastalWet, worldY]: [TslVal, TslVal, TslVal, TslVal, TslVal]) => {
      const N = normalize(b.vNrm).toVar();
    const slope = float(1.0).sub(N.y).toVar();
    const steep = smoothstep(0.07, 0.30, slope).toVar();
    const cliff = smoothstep(0.18, 0.44, slope).toVar();
    // Snow and ice edges follow the smooth slope (see vNrmBroad); rock and lighting use the full detail.
    const slopeBroad = (b.vNrmBroad ? float(1.0).sub(normalize(mix(b.vNrmBroad, N, 0.3)).y) : slope).toVar();
    const steepBroad = smoothstep(0.07, 0.30, slopeBroad).toVar();

    const near = float(1.0).sub(smoothstep(220.0 * R, 1800.0 * R, depth)).toVar();
    const mid = float(1.0).sub(smoothstep(1400.0 * R, 9500.0 * R, depth)).toVar();
    const micro = float(1.0).sub(smoothstep(26.0, 240.0, depth)).toVar();

    // Screen-space UV derivatives (precomputed by caller in uniform control flow when inside a branch).
    const tileDx = (b.tileDx ? b.tileDx : dFdx(tile).mul(renderScaleUniforms.mip)).toVar();
    const tileDy = (b.tileDy ? b.tileDy : dFdy(tile).mul(renderScaleUniforms.mip)).toVar();
    const tileDxKm = tileDx.mul(0.001).toVar();
    const tileDyKm = tileDy.mul(0.001).toVar();
    const uvBaseFine = scaleTileUv(tile, 0).toVar();
    const uvBaseMeso = scaleTileUv(tile, 2).toVar();
    const uvBaseMicro = scaleTileUv(tile, 4).toVar();
    const ddxFine = scaleTileUv(tileDx, 0).toVar();
    const ddyFine = scaleTileUv(tileDy, 0).toVar();
    const ddxMeso = scaleTileUv(tileDx, 2).toVar();
    const ddyMeso = scaleTileUv(tileDy, 2).toVar();
    const ddxMicro = scaleTileUv(tileDx, 4).toVar();
    const ddyMicro = scaleTileUv(tileDy, 4).toVar();

    const uvBaseMatA = b.uMatTex ? scaleTileUv(tile, 5).toVar() : null;
    const uvBaseMatB = b.uMatTex ? scaleTileUv(tile, 6).toVar() : null;
    const ddxMatA = uvBaseMatA ? scaleTileUv(tileDx, 5).toVar() : null;
    const ddyMatA = uvBaseMatA ? scaleTileUv(tileDy, 5).toVar() : null;
    const ddxMatB = uvBaseMatB ? scaleTileUv(tileDx, 6).toVar() : null;
    const ddyMatB = uvBaseMatB ? scaleTileUv(tileDy, 6).toVar() : null;
    // Material layer results, filled in below once the biome weights are known (stay neutral when the layer is off).
    const matSlope = vec2(0.0).toVar();

    const wKm = b.uTileOriginKm.add(tile.mul(0.001)).toVar();
    const rotB = (v: TslVal): TslVal => vec2(v.x.mul(0.273).sub(v.y.mul(0.169)), v.x.mul(0.169).add(v.y.mul(0.273)));
    const mSampA = texSampleGrad(b.uNoiseTex, wKm.mul(0.115), tileDxKm.mul(0.115), tileDyKm.mul(0.115)).toVar();
    const mSampB = texSampleGrad(
      b.uNoiseTex,
      rotB(wKm).add(mSampA.rg.sub(0.5).mul(0.18)),
      rotB(tileDxKm),
      rotB(tileDyKm),
    ).toVar();
    const macroA = mSampA.r.mul(0.68).add(mSampB.r.mul(0.32)).toVar();
    const macroB = mSampB.g.mul(0.65).add(mSampA.a.mul(0.35)).toVar();
    const macroR = mSampB.b.toVar();
    const mesoW = texSampleGrad(
      b.uNoiseTex,
      wKm.mul(1.85).add(vec2(macroB.mul(0.24), macroA.mul(0.19))),
      tileDxKm.mul(1.85),
      tileDyKm.mul(1.85),
    ).r.toVar();

    const uvMeso = uvBaseMeso.add(b.uNoiseOff[2]!).add(vec2(macroB.sub(0.5), macroA.sub(0.5)).mul(0.45)).toVar();
    const gb = vec4(0.5).toVar();
    If(mid.greaterThan(0.005), () => {
      gb.assign(texHexNode(b.uNoiseTex, uvMeso, ddxMeso, ddyMeso));
    }).Else(() => {
      gb.assign(texSampleGrad(b.uNoiseTex, uvMeso, ddxMeso, ddyMeso));
    });
    // The 76 m noise tile repeats, which from high up showed as a grid of dots on ice and snow: its share there ends at this distance.
    const tileFade = float(1.0).sub(smoothstep(4000.0 * R, 9000.0 * R, depth)).toVar();
    const ga = vec4(0.5).toVar();
    const nMid = vec4(0.5, 0.5, 0.88, 0.5).toVar();
    // Patches of ground (540 m noise, 8 km noise and 18 m clumps mixed) that decide where the fine grain is smoother or rougher, and where a second,
    // coarser and turned copy of the grain replaces the first (see the "Less repeating ground" note further down; both off with ?gvary=0).
    const patchField = mesoW.mul(0.55).add(macroR.mul(0.25)).add(gb.a.mul(0.20)).toVar();
    const nBroad = vec4(0.5, 0.5, 0.88, 0.5).toVar();
    If(mid.greaterThan(0.005).or(steep.greaterThan(0.02)), () => {
      nBroad.assign(texHexNode(b.uGroundNrmTex, uvMeso.mul(0.85), ddxMeso.mul(0.85), ddyMeso.mul(0.85)));
    });
    const nSub = vec4(0.5, 0.5, 0.88, 0.5).toVar();
    const wGrass = float(0.0).toVar();
    const wMoss = float(0.0).toVar();
    const wRock = float(0.0).toVar();
    const wSnow = float(0.0).toVar();
    const wWet = float(0.0).toVar();
    const wField = float(0.0).toVar();
    const wBuilt = float(0.0).toVar();

    If(b.uHasLand.greaterThan(0.5), () => {
      const lcWarp = vec2(mesoW.sub(0.5), macroR.sub(0.5)).mul(36.0).add(gb.rg.sub(0.5).mul(16.0));
      const q = tile.add(lcWarp).add(tileM / 2).div(cellM).sub(0.5);
      const c0 = floor(q);
      const frRaw = q.sub(c0);
      const fr = frRaw.mul(frRaw).mul(float(3.0).sub(frRaw.mul(2.0)));
      const invN = 1.0 / LC_CELLS;
      const uv00 = clamp(c0, 0.0, LC_CELLS - 1).add(0.5).mul(invN);
      const uv10 = clamp(c0.add(vec2(1.0, 0.0)), 0.0, LC_CELLS - 1).add(0.5).mul(invN);
      const uv01 = clamp(c0.add(vec2(0.0, 1.0)), 0.0, LC_CELLS - 1).add(0.5).mul(invN);
      const uv11 = clamp(c0.add(vec2(1.0, 1.0)), 0.0, LC_CELLS - 1).add(0.5).mul(invN);
      // The class numbers and the shares of the four cells round the point, summed per kind of ground without branches.
      const cls = mod(floor(vec4(
        texSampleLod(b.uLandTex, uv00, float(0.0)).r,
        texSampleLod(b.uLandTex, uv10, float(0.0)).r,
        texSampleLod(b.uLandTex, uv01, float(0.0)).r,
        texSampleLod(b.uLandTex, uv11, float(0.0)).r,
      ).mul(255.0).add(0.5)), 16.0).toVar();
      const wt = vec4(
        float(1.0).sub(fr.x).mul(float(1.0).sub(fr.y)),
        fr.x.mul(float(1.0).sub(fr.y)),
        float(1.0).sub(fr.x).mul(fr.y),
        fr.x.mul(fr.y),
      ).toVar();
      const share = (k: number): TslVal => dot(wt, step(abs(cls.sub(k)), vec4(0.5)));
      // In a desert, moss is the litter under pinyon and juniper, and wet ground the clay of a dry lake.
      wGrass.assign(desert ? share(1).add(share(6).mul(0.9)) : share(1).add(share(6).add(share(7)).mul(0.9)));
      wMoss.assign(desert ? share(7).mul(0.9) : share(0).add(share(2)));
      wRock.assign(share(3));
      wSnow.assign(share(4));
      // Build C4c: water cells that are not drawn as a lake (braided river beds, ponds) used to get no weight at all, so no material, and showed
      // as dark 20 m blocks with hard edges; they now count as wet ground.
      wWet.assign(desert ? share(11).add(share(10).mul(0.7)) : share(5).add(share(10).mul(0.7)));
      if (desert) wGrass.addAssign(share(5));
      wField.assign(share(8));
      wBuilt.assign(share(9));
    }).Else(() => {
      const hi = smoothstep(140.0, 460.0, worldY.add(macroA.sub(0.5).mul(140.0)));
      const glacier = smoothstep(760.0, 1080.0, worldY.add(macroA.sub(0.5).mul(160.0))).mul(float(1.0).sub(steepBroad));
      const lowland = float(1.0).sub(hi);
      wSnow.assign(desert ? float(0.0) : glacier);
      wRock.assign(clamp(hi.mul(0.85).add(steep.mul(0.90)), 0.0, 1.0).mul(float(1.0).sub(glacier)));
      wMoss.assign(lowland.mul(smoothstep(0.32, 0.68, macroB)).mul(float(1.0).sub(steep.mul(0.8))));
      wGrass.assign(lowland.mul(float(1.0).sub(smoothstep(0.38, 0.72, macroB))).mul(float(1.0).sub(steep.mul(0.85))));
      wWet.assign(
        float(1.0).sub(smoothstep(8.0, 75.0, worldY))
          .mul(smoothstep(0.95, 0.995, N.y))
          .mul(smoothstep(0.55, 0.80, macroA)),
      );
    });

    const wSum = max(wGrass.add(wMoss).add(wRock).add(wSnow).add(wWet).add(wField).add(wBuilt), 0.001).toVar();
    const rockWeight = clamp(max(wRock.div(wSum), steep.mul(1.05)), 0.0, 1.0).toVar();
    const mossWeight = wMoss.div(wSum).mul(float(1.0).sub(steep.mul(0.85))).toVar();
    const grassWeight = wGrass.add(wField).div(wSum).mul(float(1.0).sub(steep.mul(0.90))).toVar();
    const fieldWeight = wField.div(wSum).mul(float(1.0).sub(steep)).toVar();
    const wetWeight = wWet.div(wSum).mul(float(1.0).sub(steep)).toVar();
    // The land-cover map calls every pixel of an ice cap ice, the rock walls that stand out of it too. Ice does not hold on faces that steep, and with
    // it they were bright blue patches on dark mountains.
    const rockFace = smoothstep(0.15, 0.30, slopeBroad.add(macroR.sub(0.5).mul(0.08))).toVar();
    const glacierWeight = wSnow.div(wSum).mul(float(1.0).sub(rockFace)).toVar();
    const builtWeight = wBuilt.div(wSum).toVar();

    // Work out where the snow lies before any close-up ground detail is read: a pixel buried under solid snow shows none of the grain, stones, moss,
    // far patches or material layers below it, and in March that is most of the country.
    const erosion = (b.vErosion ?? float(0.0)).toVar();
    const northBias = clamp(N.z.mul(-115.0), -75.0, 95.0).toVar();
    const lowFlat = float(1.0).sub(smoothstep(0.02, 0.12, slopeBroad)).mul(float(1.0).sub(smoothstep(250.0, 500.0, worldY))).toVar();
    const gullyDrift = macroR.sub(0.5).mul(145.0).mul(float(1.0).sub(lowFlat.mul(0.85))).toVar();
    // Hollows hold snow longer (ribs shed it: ribShed below). The other way round left grey smudges in the hollows of open snowfields.
    const gullySnowShift = max(erosion, 0.0).mul(90.0).mul(float(1.0).sub(lowFlat));
    const snowElev = worldY
      .add(northBias)
      .add(macroA.sub(0.5).mul(260.0))
      .add(macroB.sub(0.5).mul(125.0))
      .add(gullyDrift)
      .add(gullySnowShift)
      .add(mesoW.sub(0.5).mul(42.0))
      .toVar();
    const ribShed = clamp(erosion.mul(0.14), -0.18, 0.18);
    // Iceland's mountains are piles of lava flows, each 10 to 30 m thick: a dark upright wall of columns over a ledge of broken rock. Snow lies on the ledges
    // and falls off the walls, so in winter the hillsides are ruled in black and white. `bedWall` is 1 on a wall and 0 on a ledge.
    const bedWall = float(0.5).toVar();
    const bedK = float(0.0).toVar();
    const bedRed = float(0.0).toVar();
    const bedAlong = float(0.0).toVar();
    // Desert hills are tilted beds and not piles of lava.
    if (!desert) If(slopeBroad.greaterThan(0.05).and(worldY.greaterThan(25.0)), () => {
      // The pile leans a few degrees and sags, and no flow is quite as thick as the next.
      const wM = wKm.mul(1000.0);
      // Metres along the hillside, by whichever map axis runs along it more (a turning axis would swing far-off points about).
      bedAlong.assign(abs(N.x).greaterThan(abs(N.z)).select(wM.y, wM.x));
      // Broken edges: buttresses some 40 m and 11 m wide stand out or have slid, each at its own height.
      const step1 = (x: TslVal, seed: number): TslVal => {
        const i = floor(x);
        const h = (n: TslVal): TslVal => fract(sin(n.mul(17.13).add(seed)).mul(9631.7));
        return mix(h(i), h(i.add(1.0)), smoothstep(0.30, 0.70, fract(x)));
      };
      // Where the hill turns from one axis to the other the two pictures are blended: a plain switch left straight cuts and little stairs in rock and snow.
      const turn = smoothstep(-0.12, 0.12, abs(N.x).sub(abs(N.z))).toVar();
      const both = (f: (along: TslVal) => TslVal): TslVal => mix(f(wM.x), f(wM.y), turn);
      const butt = both((a) => step1(a.div(43.0), 1.0)).toVar();
      const crag = both((a) => step1(a.div(11.0), 5.0)).sub(0.5).mul(float(1.0).sub(smoothstep(1500.0, 5000.0, depth))).toVar();
      const rag = both((a) => texSampleLod(b.uNoiseTex, vec2(a.div(170.0), worldY.div(75.0)), clamp(depth.div(1400.0), 0.0, 3.0))).toVar();
      const y = worldY.add(butt.sub(0.5).mul(8.0)).add(crag.mul(4.5)).add(rag.r.sub(0.5).mul(7.0)).add(macroB.sub(0.5).mul(34.0)).add(macroR.sub(0.5).mul(16.0)).add(mesoW.sub(0.5).mul(7.0));
      const q = y.div(23.0).add(sin(y.div(61.0)).mul(0.62)).add(sin(y.div(17.3)).mul(0.13)).toVar();
      const id = floor(q);
      const f = fract(q).toVar();
      const hard = fract(sin(id.mul(12.9898)).mul(43758.5453)).toVar();
      const foot = clamp(mix(float(0.70), float(0.32), hard).add(rag.g.sub(0.5).mul(0.35)), 0.2, 0.9);
      // Softened to a pixel, and gone where a whole flow is only a pixel or two high.
      const px = depth.mul(0.00095).div(23.0);
      const soft = max(px, 0.045);
      bedWall.assign(smoothstep(foot.sub(soft), foot.add(soft), f).mul(float(1.0).sub(smoothstep(float(1.0).sub(soft), 1.0, f))));
      // Gullies and slides break the flows up along the hill; weak ones hardly show.
      const whole = smoothstep(0.30, 0.58, mesoW.mul(0.30).add(macroA.mul(0.25)).add(butt.mul(0.20)).add(rag.b.mul(0.25))).mul(mix(0.35, 1.0, hard));
      bedK.assign(smoothstep(0.05, 0.13, slopeBroad).mul(smoothstep(25.0, 70.0, worldY)).mul(float(1.0).sub(smoothstep(0.22, 0.7, px))).mul(whole).mul(float(1.0).sub(glacierWeight)));
      // Between some flows lies a thin bed of red baked soil.
      bedRed.assign(smoothstep(0.55, 0.7, hard).mul(float(1.0).sub(smoothstep(0.05, 0.05 + 0.045, abs(f.sub(foot).add(0.03))))).mul(float(1.0).sub(smoothstep(0.03, 0.12, px))));
    });
    // A wall sheds its snow on a slope of 20 degrees already (the model of the hill is far smoother than the hill), a ledge holds it up to 50.
    const bedShed = bedWall.sub(0.5).mul(bedK).mul(0.30);
    const cliffShed = float(1.0).sub(smoothstep(0.12, 0.34, slopeBroad.sub(macroR.sub(0.5).mul(0.08)).sub(ribShed).add(bedShed))).toVar();
    const wetEdge = coastalWet.toVar();
    // Only saltwater coastline surf zone (< 16 m MSL) sheds snow to black volcanic beach sand; upland frozen lakes keep snow right to the shore
    const beachShed = float(1.0)
      .sub(smoothstep(0.08, 0.35, wetEdge).mul(float(1.0).sub(smoothstep(4.0, 18.0, worldY))).mul(0.92))
      .toVar();
    const snowLine = b.uSnowline ? float(b.uSnowline) : float(715.0);
    // A glacier shows its own blue ice in the melt season. In winter it lies under the same snow as the land around it, and bare ice shows only on
    // steep icefalls and in a few wind-scoured spots; without this every glacier was a hard-edged blue patch in a white landscape.
    const icefall = smoothstep(0.05, 0.16, slopeBroad.add(mesoW.sub(0.5).mul(0.06)));
    const bareIce = max(clamp(climateTslUniforms.glacierMelt, 0.0, 1.0), icefall.mul(0.8)).toVar();
    const alpineBase = smoothstep(snowLine.sub(175.0), snowLine.add(175.0), snowElev)
      .mul(cliffShed)
      .mul(beachShed)
      .mul(float(1.0).sub(glacierWeight.mul(bareIce)))
      .toVar();
    // Solid snow: `alpineSnow` below is exactly 1 here whatever the two noise terms in it say (their largest effect is 8 and 5 percent of the base).
    const snowSolid = alpineBase.mul(0.87).greaterThan(mix(float(0.84), float(0.36), lowFlat)).toVar();
    const patchPick = float(0.0).toVar();
    if (uvBaseMatA && uvBaseMatB && MAT_VARY > 0) {
      const own = patchShift(mesoW, tile).toVar();
      patchPick.assign(mod(patchIdNode(mesoW, tile), 2.0));
      uvBaseMatA.addAssign(own);
      uvBaseMatB.addAssign(own.yx);
    }
    // Which material layers lie here (worked out before the snow, because the relief needs it and the snow lies in the relief's hollows).
    const w1 = float(0.0).toVar();
    const i1 = float(0.0).toVar();
    const w2 = float(0.0).toVar();
    const i2 = float(0.0).toVar();
    const reliefSun = float(1.0).toVar();
    // How far a point stands above (+) or below (-) the middle of the relief here, 0 where there is none.
    const reliefHigh = float(0.0).toVar();
    // Slope to the east and to the south of the lava humps (groundRelief.ts), too large for the pictures and too small for the height map.
    const humpSlope = vec2(0.0).toVar();
    const sandW = clamp(wetEdge.mul(1.2).add(wetWeight.mul(0.2)), 0.0, 1.0).mul(float(1.0).sub(steep)).toVar();
    if (b.uMatTex && b.uMatOn && uvBaseMatA && uvBaseMatB && ddxMatA && ddyMatA && ddxMatB && ddyMatB) {
      If(float(b.uMatOn).greaterThan(0.5).and(snowSolid.not()).and(depth.lessThan(7000.0 * R)), () => {
        const gravelPatch = smoothstep(0.50, 0.72, mesoW).toVar();
        const heathMix = smoothstep(0.35, 0.75, macroR).toVar();
        const rockLow = rockWeight.mul(float(1.0).sub(cliff)).toVar();
        // Each biome layer gets a weight; the two strongest are read. Snow and ice come with the alpine snow and the glacier below. Build C4c:
        // wet ground has its own layer (it used to be gravel), fields theirs (they used to be grass), and young smooth lava on low ground
        // (a patchy share of the rock) the pahoehoe layer instead of the rougher basalt.
        const grassOnly = max(grassWeight.sub(fieldWeight), 0.0);
        const lowRockBase = rockLow.mul(float(1.0).sub(gravelPatch.mul(0.9))).mul(float(1.0).sub(sandW));
        // Desert: pavement of small stones on the flats, broken rock (the pahoehoe slot) as soon as it slopes.
        const smoothLava = desert ? smoothstep(0.015, 0.07, slope.add(mesoW.sub(0.5).mul(0.03))) : smoothstep(0.42, 0.62, macroB).mul(float(1.0).sub(smoothstep(140.0, 460.0, worldY)));
        const weightOf: Array<[string, TslVal]> = [
          ['basalt', lowRockBase.mul(float(1.0).sub(smoothLava))],
          ['black-sand', sandW],
          ['cliff', cliff],
          ['grass', grassOnly.mul(float(1.0).sub(heathMix))],
          ['gravel', rockLow.mul(gravelPatch).mul(0.9).mul(float(1.0).sub(sandW.mul(0.5)))],
          ['heath', grassOnly.mul(heathMix).add(mossWeight.mul(0.25))],
          ['moss-lava', mossWeight.mul(0.75)],
          ['wetland', wetWeight.mul(0.9).mul(float(1.0).sub(sandW.mul(0.5)))],
          ['farmland', fieldWeight.mul(0.9)],
          ['pahoehoe', lowRockBase.mul(smoothLava)],
        ];
        const weights = weightOf.map(([name, w]) => ({ layer: MATERIAL_LAYERS.indexOf(name as (typeof MATERIAL_LAYERS)[number]), w: clamp(w, 0.0, 1.0).toVar() }));
        weights.forEach(({ layer: k, w }) => {
          If(w.greaterThan(w1), () => {
            w2.assign(w1);
            i2.assign(i1);
            w1.assign(w);
            i1.assign(float(k));
          }).ElseIf(w.greaterThan(w2), () => {
            w2.assign(w);
            i2.assign(float(k));
          });
        });
      });
      if (b.toCam && b.uReliefReach) {
        const matTex = b.uMatTex;
        const reach = float(b.uReliefReach);
        const reliefFade = float(1.0).sub(smoothstep(reach.mul(0.4), max(reach, 1.0), depth)).mul(float(b.uMatOn)).toVar();
        If(reliefFade.greaterThan(0.01), () => {
          // Bare ground keeps its own relief until snow half covers it; deeper snow has a low wind-packed relief of its own. The height goes to
          // nothing at every seam between two layers, so the ground never jumps there.
          const cover = smoothstep(mix(float(0.14), float(0.16), lowFlat), mix(float(0.84), float(0.36), lowFlat), alpineBase).toVar();
          const isSnow = step(0.5, cover).toVar();
          const metresOf = (i: TslVal): TslVal =>
            MATERIAL_LAYERS.reduce<TslVal>((sum, name, k) => sum.add(step(k - 0.5, i).mul(step(i, k + 0.5)).mul((desert ? DESERT_RELIEF_METRES : RELIEF_METRES)[name])), float(0.0));
          const bareAmp = metresOf(i1).mul(smoothstep(0.0, 0.07, w1.sub(w2))).mul(smoothstep(0.05, 0.22, w1)).mul(float(1.0).sub(smoothstep(0.15, 0.5, cover)));
          const snowAmp = float(RELIEF_METRES.snow).mul(smoothstep(0.5, 0.9, cover));
          const amp = mix(bareAmp, snowAmp, isSnow).mul(reliefFade).mul(float(1.0).sub(cliff)).mul(float(1.0).sub(builtWeight.mul(0.8))).mul(float(1.0).sub(glacierWeight.mul(bareIce))).toVar();
          If(amp.greaterThan(0.004), () => {
            const hit = reliefNode({
              matTex,
              layer: mix(i1, float(SNOW_LAYER), isSnow),
              amp,
              uvA: uvBaseMatA.add(b.uNoiseOff[5]!),
              uvB: uvBaseMatB.add(b.uNoiseOff[6]!),
              toUvA: (v) => scaleTileUv(v, 5),
              toUvB: (v) => scaleTileUv(v, 6),
              lodA: reliefLod(ddxMatA, ddyMatA, b.uMatSize ?? 1024),
              lodB: reliefLod(ddxMatB, ddyMatB, b.uMatSize ?? 1024),
              normal: N,
              toCam: b.toCam!,
              toSun: normalize(atmoUniforms.sunDir),
            }).toVar();
            // Everything drawn close up moves with the relief, so the grain stays on its stone.
            const shift = hit.xy;
            uvBaseMatA.addAssign(scaleTileUv(shift, 5));
            uvBaseMatB.addAssign(scaleTileUv(shift, 6));
            uvBaseFine.addAssign(scaleTileUv(shift, 0));
            uvBaseMicro.addAssign(scaleTileUv(shift, 4));
            const strength = clamp(amp.div(0.25), 0.0, 1.0).toVar();
            reliefSun.assign(mix(float(1.0), hit.z, strength));
            reliefHigh.assign(hit.w.sub(0.5).mul(strength));
          });
        });
        if (!desert) If(reach.greaterThan(0.5).and(snowSolid.not()).and(depth.lessThan(HUMP_SETS[0].far)), () => {
          // Only some of the ground is hummocky, in fields a few hundred metres to a kilometre across; snow fills the clefts and levels it.
          const humpOf = (i: TslVal): TslVal =>
            MATERIAL_LAYERS.reduce<TslVal>((sum, name, k) => sum.add(step(k - 0.5, i).mul(step(i, k + 0.5)).mul(HUMP_METRES[name])), float(0.0));
          const both = max(w1.add(w2), 0.001);
          const byLayer = humpOf(i1).mul(w1).add(humpOf(i2).mul(w2)).div(both).mul(smoothstep(0.05, 0.3, w1));
          // Only genuine volcanic rock/moss fields get lava humps — never graded/grass airfield verges or dark asphalt shadows
          const lavaPlain = float(1.0).sub(smoothstep(0.03, 0.10, dot(photo, vec3(0.299, 0.587, 0.114))))
            .mul(float(1.0).sub(fieldWeight))
            .mul(float(1.0).sub(grassWeight))
            .mul(float(1.0).sub(builtWeight))
            .mul(smoothstep(0.15, 0.55, rockWeight.add(mossWeight)))
            .mul(HUMP_METRES['moss-lava']);
          const tall = max(byLayer, lavaPlain).mul(HUMP_TEST);
          const amp = tall
            .mul(mix(float(0.35), float(1.0), smoothstep(0.38, 0.60, macroB)))
            .mul(float(1.0).sub(smoothstep(0.2, 0.9, alpineBase).mul(0.8)))
            .mul(float(1.0).sub(steep)).mul(float(1.0).sub(builtWeight)).mul(float(1.0).sub(sandW)).mul(float(1.0).sub(glacierWeight))
            .toVar();
          If(amp.greaterThan(0.05), () => {
            const humps = humpsNode(wKm.mul(1000.0), amp, depth).toVar();
            humpSlope.assign(humps.xy);
            reliefHigh.addAssign(humps.z.mul(clamp(amp.div(6.0), 0.0, 1.0)).mul(0.95));
          });
        });
      }
    }
    If(near.greaterThan(0.005).and(b.uDetail.greaterThan(0.0)).and(snowSolid.not()), () => {
      const uvFine = uvBaseFine.add(b.uNoiseOff[0]!).add(gb.rg.sub(0.5).mul(0.22)).toVar();
      ga.assign(texHexNode(b.uNoiseTex, uvFine, ddxFine, ddyFine));
      if (MAT_VARY > 0) {
        const altSel = smoothstep(0.46, 0.62, patchField).mul(float(Math.min(MAT_VARY, 1.0))).toVar();
        If(altSel.greaterThan(0.02), () => {
          const fineScale = 1.0 / (DETAIL_SCALES[0]!.metres * 1.43);
          const rot2 = (v: TslVal): TslVal => {
            const fc = Math.cos(0.93) * fineScale;
            const fs = Math.sin(0.93) * fineScale;
            return vec2(v.x.mul(fc).sub(v.y.mul(fs)), v.x.mul(fs).add(v.y.mul(fc)));
          };
          const uvFine2 = rot2(tile).add(vec2(0.37, 0.61)).add(gb.ba.sub(0.5).mul(0.22));
          const ga2 = texHexNode(b.uNoiseTex, uvFine2, rot2(tileDx), rot2(tileDy));
          ga.assign(mix(ga, ga2, altSel));
        });
      }
      nMid.assign(texHexNode(b.uGroundNrmTex, uvFine.mul(0.78).add(vec2(0.19, 0.37)), ddxFine.mul(0.78), ddyFine.mul(0.78)));
    });
    If(micro.greaterThan(0.005).and(b.uDetail.greaterThan(0.0)).and(snowSolid.not()), () => {
      const uvSub = uvBaseMicro.add(b.uNoiseOff[4]!).add(ga.rg.sub(0.5).mul(0.16));
      nSub.assign(texSampleGrad(b.uGroundNrmTex, uvSub, ddxMicro, ddyMicro));
    });

    // Remove Sentinel-2 Rayleigh blue haze baked into very dark lava/black-sand pixels before biome grading.
    const rawPhotoLum = dot(photo, vec3(0.299, 0.587, 0.114));
    const maxPhotoRG = max(photo.r, photo.g);
    const blueExcess = max(photo.b.sub(maxPhotoRG.mul(1.02)), 0.0);
    const darkVolcanic = desert ? float(0.0) : float(1.0).sub(smoothstep(0.03, 0.135, rawPhotoLum)).mul(float(1.0).sub(glacierWeight));
    const photoClean = vec3(photo.r, photo.g, photo.b.sub(blueExcess.mul(darkVolcanic).mul(0.85))).toVar();

    const amp = grassWeight.mul(1.05)
      .add(mossWeight.mul(1.38))
      .add(rockWeight.mul(1.48))
      .add(glacierWeight.mul(0.30))
      .add(wetWeight.mul(0.82))
      .add(builtWeight.mul(0.28))
      .mul(b.uDetail)
      .toVar();
    const bump = float(
      grassWeight.mul(0.68)
        .add(mossWeight.mul(1.12))
        .add(rockWeight.mul(1.42))
        .add(glacierWeight.mul(0.26))
        .add(wetWeight.mul(0.34))
        .add(builtWeight.mul(0.18))
        .mul(b.uDetail),
    ).toVar();
    const gloss = clamp(
      grassWeight.mul(0.06)
        .add(mossWeight.mul(0.09))
        .add(rockWeight.mul(0.19))
        .add(glacierWeight.mul(0.52))
        .add(wetWeight.mul(desert ? 0.07 : 0.56))
        .add(builtWeight.mul(0.22)),
      0.04,
      0.72,
    ).toVar();

    const ridgeClean = float(1.0).sub(steep.mul(0.75));
    const alpineSnow = smoothstep(
      mix(float(0.14), float(0.16), lowFlat),
      mix(float(0.84), float(0.36), lowFlat),
      // Thin snow fills the hollows first and leaves the high stones bare (smooth transition on steep ridges without blocky stipple).
      alpineBase
        .sub(reliefHigh.mul(alpineBase.mul(float(1.0).sub(alpineBase))).mul(1.6).mul(ridgeClean))
        .add(gb.r.sub(0.5).mul(0.16).mul(tileFade).mul(alpineBase).mul(ridgeClean))
        .add(ga.r.sub(0.5).mul(0.10).mul(near).mul(alpineBase).mul(ridgeClean)),
    ).toVar();
    const snowMask = clamp(max(glacierWeight, alpineSnow), 0.0, 1.0).toVar();
    const bareLandVis = float(1.0).sub(smoothstep(0.76, 0.96, snowMask)).toVar();

    const detClamp = clamp(b.uDetail, 0.0, 1.0).toVar();
    const cavity = float(1.0).toVar();
    const colour = vec3(0.0).toVar();
    // The bare ground's own colour, only where some of it shows through the snow (or where a glacier needs its hollows).
    If(alpineSnow.lessThan(1.0).or(glacierWeight.greaterThan(0.02)), () => {
      const macroTone = macroA.sub(0.5).mul(0.30).add(macroB.sub(0.5).mul(0.26)).add(mesoW.sub(0.5).mul(0.26)).toVar();
      // Less repeating ground (Alex, 2026-12-16: "repetitive textures at lower level and altitude"). The Mac pictures with the ground material layers
      // switched off (gmat=0) show the same stipple on a lava field, so it is this fine grain (one 512 px noise picture read at 2.3 and 4.2 m, the same
      // everywhere) and the matching micro-cavity darkening, not the material layers. Both now change strength from patch to patch (the 540 m noise,
      // the 8 km noise and the 18 m clumps mixed): smoother here, rougher there, about 0.45x to 1.45x, and rock and lava also shift a little between
      // warm brown and cool grey. `?gvary=0` is the old, even look; 2 is stronger.
      const grainK = max(float(1.0).add(mix(float(0.45), float(1.45), smoothstep(0.30, 0.70, patchField)).sub(1.0).mul(float(MAT_VARY))), 0.2).toVar();
      const vegGrain = ga.r.sub(0.5).mul(1.15)
        .add(float(0.5).sub(ga.a).mul(1.35))
        .add(ga.g.sub(0.5).mul(0.55))
        .mul(near.mul(grainK))
        .add(gb.r.sub(0.5).mul(0.72).mul(mid))
        .toVar();
      const rockGrain = ga.g.sub(0.5).mul(1.45)
        .add(float(0.5).sub(ga.a).mul(1.15))
        .sub(smoothstep(0.55, 0.94, gb.b).mul(0.62))
        .mul(near.mul(grainK))
        .add(gb.g.sub(0.5).mul(0.85).add(float(0.5).sub(gb.a).mul(0.45)).mul(mid))
        .toVar();
      const detailVal = float(mix(vegGrain, rockGrain, rockWeight).add(macroTone.mul(float(0.45).add(mid.mul(0.55))))).toVar();
      detailVal.addAssign(nSub.b.sub(0.84).mul(1.25).mul(micro).mul(float(1.0).sub(glacierWeight.mul(0.75))));

      // Far ground detail (the "blurry, flat mid-distance" fix). The fixed octaves above (2.3 to 18 m) average out to grey in the mip chain past a few
      // km, so the photo was left alone there and read as one smooth sheet. Two more world-anchored octaves, 61 m and 233 m across, fade in as the
      // finer ones fade out, so there is always some patchy variation about 5 to 20 pixels across. Single plain taps of the noise texture (no hex
      // blend, no new texture, no material reads) and each octave is warped by the macro field so the pattern does not read as a grid.
      // `ground-far` switch: ?gfar=0 turns it off (R is 1 unless ?dreach changes it).
      const farRot = (v: TslVal, ang: number, s: number): TslVal => {
        const fc = Math.cos(ang) * s;
        const fs = Math.sin(ang) * s;
        return vec2(v.x.mul(fc).sub(v.y.mul(fs)), v.x.mul(fs).add(v.y.mul(fc)));
      };
      const farW1 = smoothstep(380.0, 1400.0, depth).mul(float(1.0).sub(smoothstep(4200.0, 11000.0, depth))).toVar();
      const farW2 = smoothstep(2200.0, 6000.0, depth).mul(float(1.0).sub(smoothstep(24000.0, 60000.0, depth))).toVar();
      const farWarp = vec2(macroB.sub(0.5), macroA.sub(0.5)).toVar();
      const farUv1 = farRot(wKm, 0.61, 16.39).add(farWarp.mul(0.55)).add(vec2(0.31, 0.77)).toVar();
      const farUv2 = farRot(wKm, -0.93, 4.29).add(farWarp.mul(vec2(-0.40, 0.46))).add(vec2(0.58, 0.12)).toVar();
      // Hex-blended taps (no lattice) with the gradients widened 3.5x: only the broad blobs of the noise survive, so it reads as patchy ground
      // and not as speckle, and it does not shimmer.
      const farN1 = vec4(0.5).toVar();
      const farN2 = vec4(0.5).toVar();
      If(farW1.greaterThan(0.004).and(snowSolid.not()), () => {
        farN1.assign(texHexNode(b.uNoiseTex, farUv1, farRot(tileDxKm, 0.61, 16.39 * 3.5), farRot(tileDyKm, 0.61, 16.39 * 3.5)));
      });
      If(farW2.greaterThan(0.004).and(snowSolid.not()), () => {
        farN2.assign(texHexNode(b.uNoiseTex, farUv2, farRot(tileDxKm, -0.93, 4.29 * 3.5), farRot(tileDyKm, -0.93, 4.29 * 3.5)));
      });
      // Only the soft R channel is used (G is crisp grain and B is ridged cracks: both read as a net or speckle at this size). The strength
      // varies from place to place (mesoW, about 540 m across) so the pattern is not the same size and strength everywhere, and it is held back on
      // water-like wet ground, snow and buildings.
      const farPatchy = mix(float(0.30), float(1.0), smoothstep(0.30, 0.72, mesoW)).toVar();
      const farKind = float(1.0).add(rockWeight.mul(0.30)).mul(float(1.0).sub(glacierWeight.mul(0.8))).mul(float(1.0).sub(builtWeight.mul(0.7))).mul(float(1.0).sub(wetWeight.mul(0.75))).mul(farPatchy).toVar();
      const farD = farN1.r.sub(0.5).mul(1.7).mul(farW1).add(farN2.r.sub(0.5).mul(2.0).mul(farW2)).mul(farKind).toVar();
      detailVal.addAssign(farD.mul(float(FAR_DETAIL)));
      const farTone = farN1.r.sub(farN2.r).mul(0.5).mul(farW1.max(farW2)).mul(grassWeight.add(mossWeight)).mul(farPatchy).mul(float(FAR_DETAIL)).toVar();

      If(fieldWeight.greaterThan(0.05).and(near.greaterThan(0.01)), () => {
        const fieldAngle = floor(macroA.mul(6.0)).mul(0.52);
        const fDir = vec2(fieldAngle.cos(), fieldAngle.sin());
        const furrow = sin(dot(tile, fDir).mul(0.55).add(gb.r.sub(0.5).mul(1.2))).mul(0.5);
        detailVal.addAssign(furrow.mul(0.16).mul(fieldWeight).mul(near));
      });

      const vegTint = mix(desert ? vec3(1.04, 1.0, 0.94) : vec3(1.08, 0.99, 0.83), desert ? vec3(0.97, 1.01, 0.96) : vec3(0.88, 1.05, 0.85), clamp(macroB.mul(0.8).add(gb.r.sub(0.5).mul(0.6)).add(0.1), 0.0, 1.0)).toVar();
      const mossTint = mix(vec3(1.06, 1.07, 0.72), vec3(0.82, 1.03, 0.76), clamp(ga.a.mul(0.7).add(mesoW.mul(0.4)), 0.0, 1.0)).toVar();
      const biomeTint = mix(vec3(1.0), vegTint, grassWeight.mul(0.68).mul(detClamp)).toVar();
      if (!desert) biomeTint.assign(mix(biomeTint, mossTint, mossWeight.mul(0.82).mul(detClamp)));
      const rockShift = mesoW.sub(0.5).mul(1.6).add(macroB.sub(0.5).mul(0.8)).mul(rockWeight).mul(detClamp).mul(float(Math.min(MAT_VARY, 2.0) * 0.5)).toVar();
      biomeTint.mulAssign(vec3(float(1.0).add(rockShift.mul(0.16)), float(1.0).add(rockShift.mul(0.03)), float(1.0).sub(rockShift.mul(0.16))));
      biomeTint.mulAssign(vec3(float(1.0).add(farTone.mul(0.30)), float(1.0).add(farTone.mul(0.10)), float(1.0).sub(farTone.mul(0.28))));

      const cavBlend = mix(nBroad.b, mix(nMid.b, nSub.b, micro.mul(0.52)), near.mul(0.82)).toVar();
      cavity.assign(mix(float(1.0), cavBlend, clamp(mid.mul(0.36).add(near.mul(0.56).mul(grainK)).add(steep.mul(0.48)).mul(b.uDetail), 0.0, 0.94)));
      // Subtle macro root/soil contact-AO under living grass/moss zones so 3D plants anchor seamlessly to ground
      const rootContactAo = mix(
        float(1.0),
        float(0.82).add(cavity.mul(0.18)),
        clamp(grassWeight.add(mossWeight.mul(0.85)), 0.0, 1.0).mul(near.mul(0.55).add(mid.mul(0.25))).mul(detClamp),
      ).toVar();
      colour.assign(photoClean.mul(biomeTint).mul(clamp(float(1.0).add(detailVal.mul(amp).mul(0.60)), 0.42, 1.62)).mul(cavity).mul(rootContactAo));
    });

    // Build C3: real material layers (materialArray.ts) under the photo. Each pixel's biome weights (land cover, slope, shore) are turned into
    // weights for 7 material layers, the two strongest are read and blended by their height maps (so rock pokes through moss), and the result
    // is tinted by the photo's own colour so a mossy flow stays the photo's green. Solid snow/glacier pixels early-out for GPU throughput.
    const matGloss = float(0.0).toVar();
    const matGlossAmt = float(0.0).toVar();
    const dbgLayer = float(-1.0).toVar();
    const dbgAmt = float(0.0).toVar();
    if (b.uMatTex && b.uMatOn && uvBaseMatA && uvBaseMatB && ddxMatA && ddyMatA && ddxMatB && ddyMatB) {
      const matTex = b.uMatTex;
      const matBlend = float(b.uMatOn)
        .mul(float(1.0).sub(smoothstep(1800.0 * R, 7000.0 * R, depth)))
        .mul(bareLandVis)
        .toVar();
      If(matBlend.greaterThan(0.01), () => {
        const half = vec2(0.5);
        const avgMip = b.uMatAvgMip ?? float(9.0);
        const decode = (v: TslVal): TslVal => pow(v, vec3(2.2));
        const variantIdx = (baseIdx: TslVal, pickBit: TslVal): TslVal => {
          let out = baseIdx;
          for (const [bIdxStr, vIdx] of Object.entries(VARIANT_SLOT_BY_BASE)) {
            const bIdx = Number(bIdxStr);
            const isBase = step(bIdx - 0.5, baseIdx).mul(step(baseIdx, bIdx + 0.5));
            out = mix(out, float(vIdx), isBase.mul(pickBit));
          }
          return out;
        };
        // One layer: [linear albedo, height centred on the layer's own average, normal east, normal south, roughness, occlusion, average colour].
        const layer = (idx: TslVal) => {
          const iA = int(variantIdx(idx, patchPick));
          const iA2 = int(variantIdx(idx, float(1.0).sub(patchPick)));
          const iB = int(variantIdx(idx, patchPick).add(float(MATERIAL_SLOT_COUNT)));
          const a1 = texArrayGrad(matTex, uvBaseMatA.add(b.uNoiseOff[5]!), iA, ddxMatA, ddyMatA);
          const a2 = texArrayGrad(matTex, uvBaseMatB.add(b.uNoiseOff[6]!), iA2, ddxMatB, ddyMatB);
          const nb = texArrayGrad(matTex, uvBaseMatA.add(b.uNoiseOff[5]!), iB, ddxMatA, ddyMatA);
          const avg = texArrayLevel(matTex, half, iA, avgMip);
          const albedo = decode(a1.rgb.mul(0.68).add(a2.rgb.mul(0.32)));
          const h = a1.a.mul(0.68).add(a2.a.mul(0.32)).sub(avg.a);
          const avgLin = decode(avg.rgb);
          const nxy = nb.rg.mul(2.0).sub(1.0);
          return { albedo, h, avgLin, nx: nxy.x, nz: nxy.y.negate(), rough: nb.b, ao: nb.a };
        };
        const L1 = layer(i1);
        const L2 = layer(i2);
        const s1 = w1.add(L1.h.mul(0.6));
        const s2 = w2.add(L2.h.mul(0.6));
        const t1 = max(smoothstep(-0.14, 0.14, s1.sub(s2)), float(1.0).sub(smoothstep(0.0, 0.08, w2))).toVar();
        const mixv = <T extends TslVal>(x: T, y: T): TslVal => mix(y, x, t1);
        const albedo = mixv(L1.albedo, L2.albedo);
        const avgLin = mixv(L1.avgLin, L2.avgLin);
        const rawRough = mixv(L1.rough, L2.rough);
        // Grass and moss-lava come with a low roughness that would look wet: floor it.
        // Dry ground is never glossy: a low roughness there showed as a pinkish wet sheen towards a low sun, so every layer is floored. Build C4c,
        // real GPU: the old floors (0.62, black sand 0.5) were far glossier than the 0.81 to 0.94 that the same ground has without the material
        // layers, and at a low viewing angle the sky's reflection showed as pale blue-grey patches on every rocky or sandy layer (grey patches in
        // the fields, a navy black-sand plain). So rock, sand and cliff now match the old rock (0.82), plants 0.94 and the bog 0.90 (it was 0.70 and left flat
        // blue-grey sheen patches on every bog); the shore's own wetness (totalWet) still makes the wet beach glossy.
        const isLayer = (i: TslVal, name: (typeof MATERIAL_LAYERS)[number]) => {
          const k = MATERIAL_LAYERS.indexOf(name);
          return step(k - 0.5, i).mul(step(i, k + 0.5));
        };
        const minRough = (i: TslVal) =>
          float(0.82)
            .add(isLayer(i, 'grass').add(isLayer(i, 'moss-lava')).add(isLayer(i, 'farmland')).add(isLayer(i, 'heath')).mul(0.12))
            .add(isLayer(i, 'wetland').mul(0.08));
        // How much of the result is the layer's own colour (the rest is the photo's colour with the layer's detail on it): a third, but less on
        // the bog, fields and gravel, whose own colours (mustard, bright green, pale grey) pulled the green photo to grey; and less wherever the
        // photo itself is clearly green (the land cover says bare in places where the photo shows plants).
        const ownShareOf = (i: TslVal) =>
          float(0.35)
            .sub(isLayer(i, 'wetland').mul(0.15))
            .sub(isLayer(i, 'farmland').mul(0.15))
            .sub(isLayer(i, 'gravel').mul(0.10));
        const rough = max(rawRough, mixv(minRough(i1), minRough(i2)));
        const lumW = vec3(0.299, 0.587, 0.114);
        const lumPhoto = max(dot(colour, lumW), 0.02);
        const lumMat = max(dot(avgLin, lumW), 0.02);
        // Detail transfer: the material's own variation around its average, painted onto the photo's colour; a third of its own colour on top.
        const detailOnPhoto = colour.mul(clamp(albedo.div(max(avgLin, vec3(0.01))), vec3(0.3), vec3(3.0)));
        // Warm dark volcanic stand-ins slightly toward neutral charcoal so basalt/pahoehoe/black-sand never read navy-blue.
        const sandTint = desert ? vec3(1.0) : mix(
          vec3(1.0),
          vec3(1.18, 1.03, 0.80),
          mixv(isLayer(i1, 'black-sand'), isLayer(i2, 'black-sand')),
        ).mul(
          mix(
            vec3(1.0),
            vec3(1.05, 1.01, 0.91),
            clamp(mixv(isLayer(i1, 'basalt').add(isLayer(i1, 'pahoehoe')), isLayer(i2, 'basalt').add(isLayer(i2, 'pahoehoe'))), 0.0, 1.0)
              .mul(float(1.0).sub(smoothstep(0.04, 0.14, lumPhoto))),
          ),
        );
        const ownColour = albedo.mul(sandTint).mul(lumPhoto.div(lumMat));
        // The satellite photo has a blue cast over very dark ground (atmosphere), which made the black beaches navy: on sand the material's own
        // neutral dark colour counts for most of the result, elsewhere a third.
        const greenDom = clamp(colour.y.sub(max(colour.x, colour.z)).div(lumPhoto), 0.0, 1.0);
        const vegGreen = smoothstep(0.12, 0.5, greenDom);
        const ownShare = mixv(ownShareOf(i1), ownShareOf(i2)).mul(float(1.0).sub(vegGreen.mul(0.55)));
        const matColour = mix(detailOnPhoto, ownColour, mix(ownShare, float(0.85), sandW));
        const coverage = smoothstep(0.08, 0.45, w1.add(w2)).toVar();
        const amt = matBlend.mul(coverage).toVar();
        colour.assign(mix(colour, matColour, amt.mul(0.92)));
        colour.mulAssign(mix(float(1.0), mixv(L1.ao, L2.ao), amt.mul(0.6)));
        matSlope.assign(vec2(mixv(L1.nx, L2.nx), mixv(L1.nz, L2.nz)).mul(amt));
        // The 23.7 m copy has a normal of its own: hummocks and flow ridges that a low sun picks out from the air. (Its picture is turned, so its
        // slope is turned back.) Only the stronger layer, and only as far as it is bigger than a few pixels.
        if (b.uReliefReach) {
          const broadW = float(1.0).sub(smoothstep(900.0, 3500.0, depth)).mul(step(1.0, float(b.uReliefReach))).mul(t1).mul(amt).toVar();
          If(broadW.greaterThan(0.01), () => {
            const g = texArrayGrad(matTex, uvBaseMatB.add(b.uNoiseOff[6]!), int(variantIdx(i1, float(1.0).sub(patchPick)).add(float(MATERIAL_SLOT_COUNT))), ddxMatB, ddyMatB).rg.mul(2.0).sub(1.0).toVar();
            const c = Math.cos(DETAIL_SCALES[6].angle);
            const sn = Math.sin(DETAIL_SCALES[6].angle);
            const gu = g.x;
            const gv = g.y.negate();
            matSlope.addAssign(vec2(gu.mul(c).add(gv.mul(sn)), gv.mul(c).sub(gu.mul(sn))).mul(broadW).mul(desert ? 0.5 : 1.25));
          });
        }
        matGloss.assign(float(1.0).sub(rough));
        matGlossAmt.assign(amt);
        dbgLayer.assign(i1);
        dbgAmt.assign(amt);
      });
    }

    If(near.greaterThan(0.005).and(b.uDetail.greaterThan(0.0)).and(bareLandVis.greaterThan(0.02)), () => {
      const crest = smoothstep(0.56, 0.90, float(1.0).sub(ga.a).mul(0.65).add(ga.g.mul(0.35))).mul(smoothstep(0.76, 0.98, cavity));
      const grainLift = vec3(0.036, 0.042, 0.022).mul(mossWeight)
        .add(vec3(0.028, 0.028, 0.030).mul(rockWeight))
        .add(vec3(0.030, 0.027, 0.017).mul(grassWeight));
      colour.addAssign(grainLift.mul(crest.mul(near).mul(detClamp).mul(bareLandVis)));
    });

    if (!desert) If(bareLandVis.greaterThan(0.02).and(steep.greaterThan(0.02).or(rockWeight.greaterThan(0.25))), () => {
      const benchStep = mix(float(0.5), float(1.0).sub(bedWall), bedK).toVar();
      const photoLum = clamp(dot(colour, vec3(0.299, 0.587, 0.114)), 0.08, 0.65).toVar();
      const basaltBase = mix(vec3(0.085, 0.088, 0.096), vec3(0.165, 0.158, 0.148), benchStep)
        .mul(float(0.76).add(photoLum.mul(0.85)))
        .mul(mix(0.76, 1.16, clamp(ga.g.mul(0.65).add(gb.g.mul(0.35)), 0.0, 1.0)))
        .mul(cavity)
        .toVar();
      // The upright columns of a wall: about 2 m wide with darker joints, seen from close by only.
      const colVis = float(1.0).sub(smoothstep(350.0, 1300.0, depth)).mul(bedWall).mul(bedK).toVar();
      const colX = bedAlong.div(2.1).add(gb.r.sub(0.5).mul(1.6));
      const joint = smoothstep(0.30, 0.5, abs(fract(colX).sub(0.5))).mul(smoothstep(0.15, 0.6, fract(sin(floor(colX).mul(7.13)).mul(415.3))));
      basaltBase.mulAssign(float(1.0).sub(joint.mul(colVis).mul(0.55)));
      basaltBase.assign(mix(basaltBase, vec3(0.20, 0.075, 0.045), bedRed.mul(bedK).mul(0.75)));
      // Where the real cliff material is drawn (close up), the painted strata only add to it; far away they still stand in for it.
      colour.assign(mix(colour, basaltBase, max(cliff.mul(0.58), bedK.mul(steep).mul(bedWall.mul(0.35).add(0.35))).mul(detClamp).mul(float(1.0).sub(matGlossAmt.mul(0.72)))));
      const rockCrevice = smoothstep(0.92, 0.50, cavity).toVar();
      colour.mulAssign(mix(float(1.0), float(0.86).add(benchStep.mul(0.18)), steep.mul(0.65).mul(float(0.35).add(mid.mul(0.65)))));
      colour.assign(mix(colour, colour.mul(vec3(0.62, 0.66, 0.74)), rockCrevice.mul(max(rockWeight, steep)).mul(0.60)));
    });

    If(glacierWeight.greaterThan(0.02).and(snowSolid.not()), () => {
      const crevasse = clamp(
        smoothstep(0.92, 0.58, cavity).mul(0.65).add(steep.mul(0.55)).add(smoothstep(0.62, 0.94, gb.b).mul(0.38).mul(tileFade)),
        0.0,
        1.0,
      );
      const glacialIce = vec3(0.28, 0.68, 0.85);
      // Build C4b: close up, the real ice layer gives the surface grain (its own variation around its average, so the glacier keeps the colour
      // above) and its normal tilts the lit normal. Same 2.6 m scale and 1.8 to 7 km fade as the other layers.
      const iceGrain = vec3(1.0).toVar();
      if (b.uMatTex && b.uMatOn && uvBaseMatA && ddxMatA && ddyMatA) {
        const matTex = b.uMatTex;
        const iceMat = float(b.uMatOn).mul(float(1.0).sub(smoothstep(1800.0 * R, 7000.0 * R, depth))).toVar();
        If(iceMat.greaterThan(0.01), () => {
          const uvI = uvBaseMatA.add(b.uNoiseOff[5]!);
          const iA = texArrayGrad(matTex, uvI, int(ICE_LAYER), ddxMatA, ddyMatA);
          const iN = texArrayGrad(matTex, uvI, int(MATERIAL_SLOT_COUNT + ICE_LAYER), ddxMatA, ddyMatA);
          const iAvg = texArrayLevel(matTex, vec2(0.5), int(ICE_LAYER), b.uMatAvgMip ?? float(9.0));
          const ratio = clamp(pow(iA.rgb, vec3(2.2)).div(max(pow(iAvg.rgb, vec3(2.2)), vec3(0.01))), vec3(0.55), vec3(1.6));
          // The layer is a low-contrast stand-in, so its variation is stretched (squared) to show from the air.
          iceGrain.assign(mix(vec3(1.0), clamp(ratio.mul(ratio), vec3(0.4), vec3(1.8)), iceMat.mul(0.9)));
          const ixy = iN.rg.mul(2.0).sub(1.0);
          matSlope.addAssign(vec2(ixy.x, ixy.y.negate()).mul(glacierWeight).mul(iceMat).mul(1.55));
        });
      }
      // From a kilometre or more a glacier must not be one white sheet: slow mottling, luminous cyan-blue hollows, and winter snow cover over ablation moraines.
      const iceMottle = mix(float(0.88), float(1.05), macroB).mul(mix(float(0.94), float(1.05), mesoW));
      const hollow = smoothstep(0.56, 0.24, mesoW);
      const ablation = float(1.0).sub(smoothstep(780.0, 1140.0, worldY.add(macroA.sub(0.5).mul(150.0))));
      // Dark summer moraine dust on low glacier tongues softens in winter snow/frost so Vatnajokull keeps its turquoise-white ice glow
      const winterIceMask = mix(float(0.85), float(0.25), clamp(climateTslUniforms.glacierMelt, 0.0, 1.0));
      const iceDirt = mix(vec3(1.0), vec3(0.76, 0.82, 0.89), ablation.mul(float(0.45).add(macroB.mul(0.5))).mul(0.68).mul(float(1.0).sub(winterIceMask.mul(0.55))));
      const iceBlue = mix(vec3(1.0), vec3(0.44, 0.82, 1.06), hollow.mul(0.78));
      iceGrain.mulAssign(iceBlue.mul(iceDirt).mul(iceMottle));
      // Build C4c: crevasses and meltwater streams, drawn from noise (the ice cap's height data is far too coarse to carry either), colour only.
      const zeroLine = (q: TslVal): TslVal => float(1.0).sub(abs(gnoise2Node(q).mul(2.0).sub(1.0)));
      const dirN = gnoise2Node(wKm.mul(1.9).add(vec2(7.0, 19.0)));
      const sel1 = step(0.40, dirN).mul(step(dirN, 0.60));
      const sel2 = step(0.60, dirN);
      const dirCos = float(1.0).sub(sel1.add(sel2).mul(0.5));
      const dirSin = sel1.sub(sel2).mul(0.8660254);
      const dirEdge = smoothstep(0.0, 0.035, min(abs(dirN.sub(0.40)), abs(dirN.sub(0.60))));
      const cq = vec2(wKm.x.mul(dirCos).add(wKm.y.mul(dirSin)), wKm.y.mul(dirCos).sub(wKm.x.mul(dirSin)));
      const bend = gnoise2Node(vec2(cq.x.mul(3.0), float(0.3))).sub(0.5).mul(2.5);
      const ridge = zeroLine(vec2(cq.y.mul(38.0).add(bend), float(0.5)));
      const far = smoothstep(300.0, 3000.0, depth);
      const seen = float(1.0).sub(smoothstep(1500.0, 5000.0, depth));
      const swath = smoothstep(0.42, 0.58, gnoise2Node(wKm.mul(2.9).add(vec2(31.0, 8.0))));
      const lenVal = gnoise2Node(cq.mul(vec2(22.0, 64.0)).add(vec2(2.0, 47.0)));
      const lengths = smoothstep(0.40, 0.58, lenVal).mul(mix(float(0.75), float(1.0), smoothstep(0.30, 0.60, gnoise2Node(wKm.mul(53.0).add(vec2(23.0, 9.0))))));
      const widthVar = gnoise2Node(wKm.mul(47.0).add(vec2(5.0, 71.0))).sub(0.5).mul(0.03);
      const strength = mix(float(0.6), float(1.0), gnoise2Node(wKm.mul(31.0).add(vec2(13.0, 61.0))));
      const crackLine = smoothstep(mix(float(0.945), float(0.84), far).sub(widthVar), mix(float(0.978), float(0.94), far), ridge).mul(swath).mul(lengths).mul(strength).mul(dirEdge);
      const crevZone = smoothstep(0.0005, 0.004, slopeBroad).mul(float(1.0).sub(smoothstep(0.05, 0.16, slopeBroad)));
      const iceLum = dot(colour, vec3(0.299, 0.587, 0.114));
      const crevMask = crackLine.mul(clamp(crevZone.add(ablation.mul(0.55)), 0.0, 1.0)).mul(seen).mul(smoothstep(0.5, 0.9, glacierWeight)).mul(smoothstep(0.16, 0.34, iceLum));
      iceGrain.mulAssign(mix(vec3(1.0), vec3(0.08, 0.24, 0.44), crevMask.mul(mix(float(0.45), float(1.0), smoothstep(100.0, 900.0, depth)))));
      // Directional wind-rippled glacier normal modulation for broad golden low-sun specular ribbons (Vatnajökull look)
      const glacierRipple = vec2(ridge.sub(0.5).mul(0.28).mul(dirCos), ridge.sub(0.5).mul(0.28).mul(dirSin)).mul(glacierWeight).mul(seen);
      matSlope.addAssign(glacierRipple);
      // Meltwater streams (scaled by climate.glacierMelt so winter/March stays frozen while summer shows active runoff)
      const meander = gnoise2Node(vec2(wKm.x.mul(2.2), float(0.7))).sub(0.5).mul(3.0).add(gnoise2Node(vec2(wKm.x.mul(9.0), float(0.2))).sub(0.5).mul(0.7));
      const streamRidge = zeroLine(vec2(wKm.y.mul(9.0).add(meander), float(0.9)));
      const streamLine = smoothstep(mix(float(0.89), float(0.81), far), float(0.96), streamRidge);
      const streamCore = smoothstep(float(0.935), float(0.985), streamRidge);
      const streamPick = smoothstep(0.36, 0.50, gnoise2Node(wKm.mul(vec2(1.4, 13.0)).add(vec2(4.0, 22.0))));
      const streamMask = streamLine.mul(streamPick).mul(smoothstep(0.30, 0.78, ablation)).mul(seen).mul(float(1.0).sub(crevZone)).mul(climateTslUniforms.glacierMelt);
      const cleanIcePhoto = mix(colour, max(colour, vec3(0.28, 0.56, 0.70)), winterIceMask.mul(0.82));
      const glacBase = cleanIcePhoto.mul(mix(vec3(1.02, 1.03, 1.04), glacialIce.mul(1.18), crevasse.mul(0.76))).mul(iceGrain);
      const streamCol = mix(vec3(0.09, 0.48, 0.72), vec3(0.16, 0.72, 0.94), streamCore);
      const glacFinal = mix(glacBase, streamCol, streamMask.mul(0.85));
      colour.assign(mix(colour, glacFinal, glacierWeight));
      const glacGloss = clamp(float(0.58).add(crevasse.mul(0.18)).add(ablation.mul(0.12)).max(streamMask.mul(0.84)), 0.0, 0.88);
      gloss.assign(max(gloss, glacGloss.mul(glacierWeight)));
    });

    // Build C4: out of season the satellite photo's summer greens are dulled to dry grey-brown (snow, painted next, covers them where it lies).
    if (b.uDrab) {
      const drabAmt = float(b.uDrab).mul(float(1.0).sub(glacierWeight)).mul(bareLandVis).toVar();
      If(drabAmt.greaterThan(0.01), () => {
        const lum = dot(colour, vec3(0.299, 0.587, 0.114));
        colour.assign(mix(colour, vec3(lum).mul(vec3(1.04, 0.96, 0.82)), drabAmt.mul(0.72)));
      });
    }

    const iceCrust = float(0.0).toVar();
    // Slope (world x, z) that wind-blown snow adds to the ground, filled in below.
    const snowSlope = vec2(0.0).toVar();
    If(alpineSnow.greaterThan(0.005), () => {
      // Wind-carved snow: long drifts and sastrugi lie along the prevailing north-easterly, much longer than they are wide. The same normal map is
      // read stretched along the wind at three sizes (drift fields about 100 m wide, drifts about 25 m, sastrugi about 2 m), each bent by the
      // large noise so no two fields line up. Read through the mip chain they fade out smoothly with distance. (They replace one sine wave, 39 m long
      // and the same everywhere, that drew even stripes over all flat snow from the air.) `soft` reads a blurrier mip so only rounded drifts remain:
      // with the finest grain kept, stretched 4 to 1 and twice as steep, a low sun turned the whole snowfield into combed fur (Mac round sn2).
      const windA = vec2(0.35, -0.94);
      const windC = vec2(0.94, 0.35);
      const bend = vec2(mSampA.r.sub(0.5), mSampA.g.sub(0.5)).toVar();
      const drift = (alongKm: number, acrossKm: number, ox: number, bendK: number, soft: number): TslVal => {
        const toUv = (v: TslVal): TslVal => vec2(dot(v, windA).div(alongKm), dot(v, windC).div(acrossKm));
        const n = texSampleGrad(b.uGroundNrmTex, toUv(wKm).add(bend.mul(bendK)).add(vec2(ox, ox * 1.7)), toUv(tileDxKm).mul(soft), toUv(tileDyKm).mul(soft)).rg.mul(2.0).sub(1.0);
        // The slope across the wind keeps its full size; along the wind the same height is spread over a longer distance.
        return windA.mul(n.x.mul(acrossKm / alongKm)).add(windC.mul(n.y));
      };
      const windPack = smoothstep(0.32, 0.68, mesoW.mul(0.6).add(macroA.mul(0.4))).toVar();
      snowSlope.addAssign(drift(3.4, 1.7, 0.13, 0.12, 3.0).mul(0.055));
      If(depth.lessThan(14000.0), () => {
        snowSlope.addAssign(drift(0.83, 0.38, 0.41, 0.3, 2.5).mul(mix(0.012, 0.055, windPack)).mul(float(1.0).sub(smoothstep(7000.0, 14000.0, depth))));
      });
      If(depth.lessThan(1500.0), () => {
        snowSlope.addAssign(drift(0.071, 0.029, 0.77, 0.6, 1.5).mul(mix(0.015, 0.07, windPack)).mul(float(1.0).sub(smoothstep(500.0, 1500.0, depth))));
      });

      // Build C4: close up, the real snow layer gives surface grain and fine normal slope.
      const snowGrain = vec3(1.0).toVar();
      if (b.uMatTex && b.uMatOn && uvBaseMatA && ddxMatA && ddyMatA) {
        const matTex = b.uMatTex;
        const snowMat = float(b.uMatOn).mul(float(1.0).sub(smoothstep(700.0 * R, 2200.0 * R, depth))).toVar();
        If(snowMat.greaterThan(0.01), () => {
          const uvS = uvBaseMatA.add(b.uNoiseOff[5]!);
          const snowSlot = int(mix(float(SNOW_LAYER), float(VARIANT_SLOT_BY_BASE[SNOW_LAYER]!), patchPick));
          const sA = texArrayGrad(matTex, uvS, snowSlot, ddxMatA, ddyMatA);
          const sN = texArrayGrad(matTex, uvS, int(mix(float(SNOW_LAYER), float(VARIANT_SLOT_BY_BASE[SNOW_LAYER]!), patchPick).add(float(MATERIAL_SLOT_COUNT))), ddxMatA, ddyMatA);
          const sAvg = texArrayLevel(matTex, vec2(0.5), snowSlot, b.uMatAvgMip ?? float(9.0));
          const ratio = clamp(pow(sA.rgb, vec3(2.2)).div(max(pow(sAvg.rgb, vec3(2.2)), vec3(0.01))), vec3(0.75), vec3(1.25));
          snowGrain.assign(mix(vec3(1.0), ratio, snowMat.mul(0.5)));
          const sxy = sN.rg.mul(2.0).sub(1.0);
          snowSlope.addAssign(vec2(sxy.x, sxy.y.negate()).mul(snowMat).mul(0.18));
        });
      }
      snowSlope.mulAssign(alpineSnow.mul(clamp(b.uDetail, 0.0, 1.0)).mul(float(1.0).sub(cliff.mul(0.7))));
      // Glazed wind crust: old packed snow that the wind has polished.
      iceCrust.assign(
        smoothstep(0.44, 0.78, macroB.mul(0.54).add(gb.r.mul(0.46)))
          .mul(float(1.0).sub(cliff))
          .mul(alpineSnow)
          .mul(climateTslUniforms.winterCrust),
      );
      // Natural crisp matte snow (cool only in shadows/troughs, never blue-grey plastic)
      const packTone = clamp(windPack.mul(0.55).add(gb.b.sub(0.5).mul(0.5).mul(mid)).add(float(1.0).sub(nBroad.b).mul(1.2).mul(mid)), 0.0, 1.0);
      const snowCol = mix(vec3(0.86, 0.89, 0.925), vec3(0.75, 0.795, 0.845), packTone).mul(snowGrain);
      colour.assign(mix(colour, snowCol, alpineSnow));
      bump.assign(mix(bump, float(0.16).mul(b.uDetail), alpineSnow.mul(0.72)));
      const snowGloss = mix(float(0.07), float(0.22), iceCrust);
      gloss.assign(mix(gloss, snowGloss, alpineSnow.mul(0.88)));
    });

    // Mid-altitude geological fracture/scree normal & slope-aligned anisotropic erosion rills (0 extra samplers!)
    const nonSnowSlope = clamp(rockWeight.add(steep.mul(0.70)), 0.0, 1.0)
      .mul(float(1.0).sub(clamp(snowMask, 0.0, 1.0)))
      .toVar();
    const midRockVis = smoothstep(80.0, 350.0, depth)
      .mul(float(1.0).sub(smoothstep(2800.0 * R, 9500.0 * R, depth)))
      .mul(nonSnowSlope)
      .toVar();
    const fracSlope = vec2(0.0).toVar();
    If(midRockVis.greaterThan(0.01), () => {
      const wM = wKm.mul(1000.0);
      const q1 = wM.div(260.0);
      const rotQ2 = (v: TslVal): TslVal => vec2(v.x.mul(0.7986).sub(v.y.mul(0.6018)), v.x.mul(0.6018).add(v.y.mul(0.7986))).div(610.0);
      const q2 = rotQ2(wM);
      const nr1 = texSampleGrad(b.uGroundNrmTex, q1, tileDx.div(260.0), tileDy.div(260.0)).toVar();
      const nr2 = texSampleGrad(b.uGroundNrmTex, q2, rotQ2(tileDx), rotQ2(tileDy)).toVar();
      const s1 = nr1.rg.mul(2.0).sub(1.0);
      const s2r = nr2.rg.mul(2.0).sub(1.0);
      const s2 = vec2(s2r.x.mul(0.7986).add(s2r.y.mul(0.6018)), s2r.x.mul(-0.6018).add(s2r.y.mul(0.7986)));
      fracSlope.assign(s1.mul(0.62).add(s2.mul(0.38)).mul(desert ? 0.4 : 1.35).mul(midRockVis));
      const f0 = nr1.b.mul(0.62).add(nr2.b.mul(0.38));
      colour.mulAssign(mix(float(1.0), mix(float(0.84), float(1.14), f0), midRockVis.mul(0.45)));
    });

    // Slope-aligned anisotropic downhill rain rills & scree chutes + stepped basalt bench micro-normals + concave talus toning
    const mtnPerturbW = vec3(0.0).toVar();
    const rillVis = smoothstep(0.07, 0.24, slopeBroad)
      .mul(float(1.0).sub(smoothstep(3200.0 * R, 9500.0 * R, depth)))
      .mul(float(1.0).sub(clamp(max(glacierWeight, alpineSnow.mul(0.75)), 0.0, 1.0)))
      .toVar();
    If(rillVis.greaterThan(0.01), () => {
      const wM = wKm.mul(1000.0);
      const rillLod = clamp(smoothstep(120.0, 3200.0, depth).mul(3.5), 0.0, 4.0);
      const downSlope = normalize(vec2(N.x, N.z).add(vec2(1e-4, 0.0)));
      const acrossSlope = vec2(downSlope.y.negate(), downSlope.x);
      const along = dot(wM, downSlope);
      const across = dot(wM, acrossSlope);
      const warpR = texSampleLod(b.uNoiseTex, vec2(along.div(450.0), across.div(450.0)), rillLod).r.sub(0.5).mul(14.0);
      const rUv = vec2(along.div(260.0), across.add(warpR).div(68.0));
      const rNrm = texSampleLod(b.uGroundNrmTex, rUv, rillLod);
      const rSlope = rNrm.rg.mul(2.0).sub(1.0);
      const dAc = rSlope.y.mul(desert ? 0.6 : 1.25).mul(rillVis);
      const dAl = rSlope.x.mul(0.45).mul(rillVis);
      // Horizontal flood-basalt trap bench normal ledge tilt on steep cliffs
      const strataTilt = float(0.5).sub(bedWall).mul(0.95).mul(bedK).mul(max(cliff, steep.mul(0.6))).mul(rillVis);
      const pXZ = acrossSlope.mul(dAc).add(downSlope.mul(dAl));
      mtnPerturbW.assign(vec3(pXZ.x, strataTilt, pXZ.y));
      // Incise dark micro-rills & concave hydraulic scree/talus cones on mid-altitude slope toes
      const r0 = texSampleLod(b.uNoiseTex, rUv.mul(1.15), rillLod).b;
      const gullyDark = smoothstep(0.52, 0.92, r0).mul(rillVis);
      const talusConcave = smoothstep(0.15, 0.72, erosion).mul(smoothstep(90.0, 260.0, worldY)).mul(rillVis);
      colour.mulAssign(float(1.0).sub(gullyDark.mul(0.24)).sub(talusConcave.mul(0.22)));
    });

    // World-aligned tangent frame on terrain normal N with mid-altitude static damping + hex-tiled micro-normals.
    const T = normalize(vec3(N.y, N.x.negate(), 0.0)).toVar();
    const B = T.cross(N).toVar();
    const bareK = float(1.0).sub(alpineSnow).toVar();
    const midStaticDamp = float(1.0).sub(smoothstep(350.0, 2200.0, depth).mul(0.55));
    const nSlope = nMid.rg.mul(2.0).sub(1.0).mul(near.mul(1.08)).mul(bareK).mul(midStaticDamp)
      .add(nSub.rg.mul(2.0).sub(1.0).mul(micro.mul(0.64)).mul(bareK))
      .add(nBroad.rg.mul(2.0).sub(1.0).mul(mid.mul(0.58).add(steep.mul(0.48))))
      .add(matSlope.mul(1.45).mul(midStaticDamp))
      .add(fracSlope)
      .toVar();
    const nWeight = clamp(bump.mul(0.82).mul(mix(0.25, 1.35, clamp(b.uRelief, 0.0, 1.5))), 0.0, 1.75).toVar();
    const Nb = normalize(N.add(T.mul(nSlope.x).add(B.mul(nSlope.y)).mul(nWeight)).add(mtnPerturbW.mul(0.75)).add(vec3(snowSlope.x.sub(humpSlope.x), 0.0, snowSlope.y.sub(humpSlope.y)))).toVar();

    // Live rain wetness + organic non-repeating puddles (uses pre-hoisted snowMask)
    colour.mulAssign(float(1.0).add(reliefHigh.mul(mix(0.85, 0.22, snowMask))));
    const rainWet = clamp(wxTslUniforms.light.w, 0.0, 1.0).mul(mix(1.0, 0.14, snowMask)).toVar();
    const flatMask = smoothstep(0.88, 0.99, N.y).toVar();
    const puddleField = nBroad.a.mul(0.55).add(nMid.a.mul(0.25)).add(mesoW.mul(0.20)).toVar();
    const puddle = smoothstep(0.62, 0.84, puddleField)
      .mul(rainWet)
      .mul(flatMask)
      .mul(float(1.0).sub(smoothstep(280.0, 2600.0, depth)))
      .mul(float(1.0).sub(snowMask.mul(0.92)))
      .toVar();
    const totalWet = clamp(max(max(rainWet.mul(0.78), coastalWet.mul(float(1.0).sub(snowMask.mul(0.8)))), puddle), 0.0, 1.0).toVar();

    // Porosity-aware wetness darkening: porous volcanic ground (rock, black sand, moss, wetland) darkens nonlinearly as pores fill.
    const porosity = clamp(
      rockWeight.mul(0.95).add(mossWeight.mul(0.85)).add(wetWeight.mul(0.90)).add(grassWeight.mul(0.65)).mul(float(1.0).sub(snowMask.mul(0.92))),
      0.0,
      1.0,
    ).toVar();
    const wetDark = pow(max(colour, vec3(0.001)), vec3(float(1.0).add(totalWet.mul(porosity).mul(0.42))));
    colour.assign(mix(colour, wetDark, totalWet.mul(0.82)).mul(mix(float(1.0), float(0.76), rainWet.mul(0.48).add(puddle.mul(0.44)).add(coastalWet.mul(0.24)))));
    if (GROUND_DEBUG === 'layer') {
      const dbg = vec3(0.0).toVar();
      MATERIAL_LAYERS.forEach((name, k) => {
        const c = DEBUG_LAYER_COLOURS[name];
        dbg.addAssign(vec3(c[0], c[1], c[2]).mul(step(k - 0.5, dbgLayer)).mul(step(dbgLayer, k + 0.5)));
      });
      colour.assign(mix(vec3(1.0, 0.0, 1.0).mul(0.5), dbg.mul(0.5), smoothstep(0.3, 0.6, dbgAmt)));
    }
    if (GROUND_DEBUG === 'weights') {
      // red: rock/bare, green: grass and fields, blue: wetland (the land-cover weights before the layers are chosen)
      colour.assign(vec3(rockWeight, grassWeight, wetWeight).mul(0.5));
    }
    if (GROUND_DEBUG === 'photo') {
      colour.assign(photoClean.mul(0.5));
    }
    // Ground urban aerial photography: damp blown-out white Sentinel-2 roof blobs and add realistic Nordic suburban lawns, dark asphalt driveways, and weathered concrete pads.
    // It fades out with the snow and with the built-up share: cut off at a fixed 85% snow it darkened thin snow almost to black right beside untouched
    // white, a hard stair-stepped edge round every airfield and town in winter.
    // A desert town is pale roofs, yards of gravel and grey streets: the photo is right as it is.
    const roofAmt = desert ? float(0.0).toVar() : float(1.0).sub(smoothstep(0.0, 0.7, snowMask)).mul(smoothstep(0.05, 0.25, builtWeight)).toVar();
    if (!desert) If(roofAmt.greaterThan(0.0), () => {
      const wM = wKm.mul(1000.0);
      const lumBuilt = dot(colour, vec3(0.299, 0.587, 0.114));
      const excess = smoothstep(0.085, 0.26, lumBuilt);
      const damped = mix(colour, colour.mul(float(0.068).div(max(lumBuilt, float(0.068)))), excess.mul(0.88).mul(roofAmt));
      const lotNoise = gnoise2Node(wM.div(24.0));
      const yardNoise = gnoise2Node(wM.div(10.0).add(vec2(7.3, 19.1)));
      const paveGrain = mix(0.82, 1.18, gb.g.mul(0.65).add(ga.r.mul(0.35)));
      const urbanSurface = mix(
        mix(vec3(0.036, 0.039, 0.043), vec3(0.072, 0.074, 0.076), smoothstep(0.42, 0.78, yardNoise)),
        vec3(0.038, 0.052, 0.024),
        smoothstep(0.46, 0.74, lotNoise),
      ).mul(paveGrain);
      const urbanMix = builtWeight.mul(roofAmt);
      colour.assign(mix(damped, urbanSurface, urbanMix.mul(0.76)));
      gloss.assign(mix(gloss, float(0.14), urbanMix.mul(0.75)));
    });

    // Compress blown-out low-altitude Sentinel-2 highlights (white roofs, aprons, parking lots) outside snow/glacier zones
    const lowNonSnow = desert ? float(0.0).toVar() : float(1.0).sub(smoothstep(180.0, 320.0, worldY)).mul(float(1.0).sub(snowMask)).toVar();
    const lowLum = dot(colour, vec3(0.299, 0.587, 0.114)).toVar();
    const hiCompress = smoothstep(0.075, 0.24, lowLum).mul(lowNonSnow).mul(0.92).toVar();
    const targetLowLum = float(0.076).add(max(lowLum.sub(0.076), float(0.0)).mul(0.14));
    colour.assign(mix(colour, colour.mul(targetLowLum.div(max(lowLum, float(0.076)))).mul(vec3(0.97, 0.98, 1.00)), hiCompress));

    // Volcanic contrast-preserving calibration with soft highlight shoulder so concrete/roofs never clip to snow-white
    const rawBoost = pow(max(colour, vec3(0.001)), vec3(mix(1.13, 1.0, snowMask))).mul(mix(1.75, 1.08, snowMask));
    const shouldered = rawBoost.div(rawBoost.mul(0.82).add(1.0)).mul(1.24);
    const calibratedAlbedo = clamp(mix(shouldered, rawBoost, snowMask), vec3(0.0), vec3(0.95)).toVar();
    const normalW = normalize(mix(Nb, N, puddle.mul(0.88))).toVar();

    // Snow running over the ground in a strong dry wind: a white veil in streaks over bare ground next to the snow, a smoother, slightly greyer one over snow.
    If(snowDriftUniforms.amount.greaterThan(0.01), () => {
      const loose = max(snowMask, smoothstep(-160.0, 40.0, worldY.sub(b.uSnowline ?? float(715.0))).mul(0.8));
      const veil = snowDriftNode(wKm, depth, mSampA.r).mul(loose).mul(float(1.0).sub(glacierWeight.mul(0.3))).toVar();
      calibratedAlbedo.assign(mix(calibratedAlbedo, vec3(0.80, 0.82, 0.85), veil.mul(mix(0.70, 0.55, snowMask))));
      normalW.assign(normalize(mix(normalW, N, veil.mul(0.7))));
    });

    // Preserve snow & glacial ice gloss (bare ground matGloss must never wipe out icy specular highlights)
    gloss.assign(mix(gloss, matGloss, matGlossAmt.mul(0.85).mul(bareLandVis)));
    const effGloss = clamp(max(gloss, totalWet.mul(0.74).add(puddle.mul(0.24))), 0.0, 0.96).toVar();
    // In-shader Toksvig distance roughness widening prevents micro-faceted ridges and slopes from sparkling/aliasing at range.
    const rawRough = float(1.0).sub(effGloss).mul(mix(1.0, 0.16, puddle));
    const toksvigDist = smoothstep(180.0, 2600.0, depth).mul(float(1.0).sub(snowMask.mul(0.7))).mul(float(1.0).sub(puddle));
    const slopeVar = clamp(dot(nSlope, nSlope).mul(0.13), 0.0, 0.26).mul(toksvigDist);
    const roughness = clamp(sqrt(rawRough.mul(rawRough).add(slopeVar)), 0.06, 0.96).toVar();
    const specWeight = clamp(
      float(0.04).add(effGloss.mul(0.68)).add(puddle.mul(0.50)).add(snowMask.mul(0.06)).add(iceCrust.mul(0.08)),
      0.0,
      1.0,
    ).toVar();

    // Near-field directional micro-self-shadowing (< 65 m, 0 extra samplers): steep bumps & snow sastrugi tilted away from low sun self-occlude
    const nearShadowFade = float(1.0).sub(smoothstep(18.0, 65.0, depth)).mul(smoothstep(0.02, 0.25, atmoUniforms.sunDir.y)).toVar();
    If(nearShadowFade.greaterThan(0.01), () => {
      const sunXZ = normalize(vec2(atmoUniforms.sunDir.x, atmoUniforms.sunDir.z).add(vec2(1e-5, 0.0)));
      const backSlope = dot(vec2(normalW.x, normalW.z), sunXZ.negate());
      const sunBias = float(1.0).sub(smoothstep(0.08, 0.55, atmoUniforms.sunDir.y));
      const bumpOcc = smoothstep(0.06, 0.42, backSlope.mul(float(1.0).add(sunBias.mul(1.2))));
      reliefSun.mulAssign(float(1.0).sub(bumpOcc.mul(0.45).mul(nearShadowFade)));
    });

    // Build G3: how much of the pixel mirrors the sky (standing water, wet film), for wetReflection.ts. Wind-polished snow and glacier ice are frosted: their sheen
    // is in the roughness above, and only a trace of a true mirror image is left.
    const iceMirror = clamp(glacierWeight.mul(0.07), 0.0, 0.08).mul(float(1.0).sub(smoothstep(800.0, 6500.0, depth)));
    const wetMirror = clamp(
      puddle.add(rainWet.mul(flatMask).mul(0.1).mul(float(1.0).sub(smoothstep(280.0, 2600.0, depth)))).max(iceMirror),
      0.0,
      1.0,
    ).toVar();
    return GroundDetailStruct(calibratedAlbedo, normalW, roughness, specWeight, snowMask, wetMirror, reliefSun);
  });

  return (photo, tile, depth, coastalWet, worldY) => {
    const res = (evalGroundDetail(photo, tile, depth, coastalWet, worldY) as unknown as ReturnType<typeof vec4>).toVar();
    const fields = res as unknown as { get(k: string): TslVal };
    return {
      albedo: fields.get('albedo'),
      normalW: fields.get('normalW'),
      roughness: fields.get('roughness'),
      specWeight: fields.get('specWeight'),
      snowMask: fields.get('snowMask'),
      wetMirror: fields.get('wetMirror'),
      reliefSun: fields.get('reliefSun'),
    };
  };
}

