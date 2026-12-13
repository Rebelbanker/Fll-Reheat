import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three';
import {
  clamp, dFdx, dFdy, dot, float, floor, Fn, fract, If, max, mix, mod, normalize, pow, sin, smoothstep, struct, texture, vec2, vec3, vec4,
} from 'three/tsl';
import { LC_CELLS } from '../world/landcover';
import { atmoUniforms } from './tsl/atmosphereNodes';
import { gfbm3Node, gnoise2Node, hash22Node, ridged2Node, texSampleGrad, texSampleLod, type TslVal } from './tsl/noiseNodes';
import { wxTslUniforms } from './tsl/weatherNodes';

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

const GroundDetailStruct = struct(
  {
    albedo: 'vec3',
    normalW: 'vec3',
    roughness: 'float',
    specWeight: 'float',
    snowMask: 'float',
    wetMirror: 'float',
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

  const accumClass = (
    raw: TslVal,
    wt: TslVal,
    wGrass: ReturnType<typeof float>,
    wMoss: ReturnType<typeof float>,
    wRock: ReturnType<typeof float>,
    wSnow: ReturnType<typeof float>,
    wWet: ReturnType<typeof float>,
    wField: ReturnType<typeof float>,
    wBuilt: ReturnType<typeof float>,
  ) => {
    const cls = mod(floor(raw.mul(255.0).add(0.5)), 16.0).toVar();
    If(cls.greaterThan(0.5).and(cls.lessThan(1.5)), () => {
      wGrass.addAssign(wt);
    })
      .ElseIf(cls.lessThan(2.5), () => {
        wMoss.addAssign(wt);
      })
      .ElseIf(cls.lessThan(3.5), () => {
        wRock.addAssign(wt);
      })
      .ElseIf(cls.lessThan(4.5), () => {
        wSnow.addAssign(wt);
      })
      .ElseIf(cls.lessThan(5.5), () => {
        wWet.addAssign(wt);
      })
      .ElseIf(cls.lessThan(7.5), () => {
        wGrass.addAssign(wt.mul(0.9));
      })
      .ElseIf(cls.lessThan(8.5), () => {
        wField.addAssign(wt);
      })
      .ElseIf(cls.lessThan(9.5), () => {
        wBuilt.addAssign(wt);
      });
  };

  const evalGroundDetail = Fn(
    ([photo, tile, depth, coastalWet, worldY]: [TslVal, TslVal, TslVal, TslVal, TslVal]) => {
      const N = normalize(b.vNrm).toVar();
    const slope = float(1.0).sub(N.y).toVar();
    const steep = smoothstep(0.07, 0.30, slope).toVar();
    const cliff = smoothstep(0.18, 0.44, slope).toVar();

    const near = float(1.0).sub(smoothstep(220.0, 1800.0, depth)).toVar();
    const mid = float(1.0).sub(smoothstep(1400.0, 9500.0, depth)).toVar();
    const micro = float(1.0).sub(smoothstep(26.0, 240.0, depth)).toVar();

    // Screen-space UV derivatives evaluated in uniform control flow for WGSL safety.
    const uvBaseFine = scaleTileUv(tile, 0).toVar();
    const uvBaseMeso = scaleTileUv(tile, 2).toVar();
    const uvBaseMicro = scaleTileUv(tile, 4).toVar();
    const ddxFine = dFdx(uvBaseFine).toVar();
    const ddyFine = dFdy(uvBaseFine).toVar();
    const ddxMeso = dFdx(uvBaseMeso).toVar();
    const ddyMeso = dFdy(uvBaseMeso).toVar();
    const ddxMicro = dFdx(uvBaseMicro).toVar();
    const ddyMicro = dFdy(uvBaseMicro).toVar();

    const wKm = b.uTileOriginKm.add(tile.mul(0.001)).toVar();
    const macroA = gfbm3Node(wKm.mul(0.62)).toVar();
    const macroB = gfbm3Node(wKm.mul(2.45).add(vec2(macroA.mul(0.9), macroA.mul(-0.7)))).toVar();
    const macroR = ridged2Node(wKm.mul(4.8).add(vec2(3.1, 11.4))).toVar();
    const mesoW = gnoise2Node(wKm.mul(18.5).add(vec2(macroB.mul(1.4), macroA.mul(1.1)))).toVar();

    const uvMeso = uvBaseMeso.add(b.uNoiseOff[2]!).add(vec2(macroB.sub(0.5), macroA.sub(0.5)).mul(0.45)).toVar();
    const gb = texHexNode(b.uNoiseTex, uvMeso, ddxMeso, ddyMeso).toVar();
    const ga = vec4(0.5).toVar();
    const nMid = vec4(0.5, 0.5, 0.88, 0.5).toVar();
    If(near.greaterThan(0.005).and(b.uDetail.greaterThan(0.0)), () => {
      const uvFine = uvBaseFine.add(b.uNoiseOff[0]!).add(gb.rg.sub(0.5).mul(0.22)).toVar();
      ga.assign(texHexNode(b.uNoiseTex, uvFine, ddxFine, ddyFine));
      nMid.assign(texHexNode(b.uGroundNrmTex, uvFine.mul(0.78).add(vec2(0.19, 0.37)), ddxFine.mul(0.78), ddyFine.mul(0.78)));
    });
    const nBroad = texHexNode(b.uGroundNrmTex, uvMeso.mul(0.85), ddxMeso.mul(0.85), ddyMeso.mul(0.85)).toVar();
    const nSub = vec4(0.5, 0.5, 0.88, 0.5).toVar();
    If(micro.greaterThan(0.005).and(b.uDetail.greaterThan(0.0)), () => {
      const uvSub = uvBaseMicro.add(b.uNoiseOff[4]!).add(ga.rg.sub(0.5).mul(0.16));
      nSub.assign(texSampleGrad(b.uGroundNrmTex, uvSub, ddxMicro, ddyMicro));
    });

    const wGrass = float(0.0).toVar();
    const wMoss = float(0.0).toVar();
    const wRock = float(0.0).toVar();
    const wSnow = float(0.0).toVar();
    const wWet = float(0.0).toVar();
    const wField = float(0.0).toVar();
    const wBuilt = float(0.0).toVar();

    If(b.uHasLand.greaterThan(0.5), () => {
      const lcWarp = vec2(mesoW.sub(0.5), macroR.sub(0.5)).mul(26.0).add(gb.rg.sub(0.5).mul(10.0));
      const q = tile.add(lcWarp).add(tileM / 2).div(cellM).sub(0.5);
      const c0 = floor(q);
      const frRaw = q.sub(c0);
      const fr = frRaw.mul(frRaw).mul(float(3.0).sub(frRaw.mul(2.0)));
      const invN = 1.0 / LC_CELLS;
      const uv00 = clamp(c0, 0.0, LC_CELLS - 1).add(0.5).mul(invN);
      const uv10 = clamp(c0.add(vec2(1.0, 0.0)), 0.0, LC_CELLS - 1).add(0.5).mul(invN);
      const uv01 = clamp(c0.add(vec2(0.0, 1.0)), 0.0, LC_CELLS - 1).add(0.5).mul(invN);
      const uv11 = clamp(c0.add(vec2(1.0, 1.0)), 0.0, LC_CELLS - 1).add(0.5).mul(invN);
      accumClass(texSampleLod(b.uLandTex, uv00, float(0.0)).r, float(1.0).sub(fr.x).mul(float(1.0).sub(fr.y)), wGrass, wMoss, wRock, wSnow, wWet, wField, wBuilt);
      accumClass(texSampleLod(b.uLandTex, uv10, float(0.0)).r, fr.x.mul(float(1.0).sub(fr.y)), wGrass, wMoss, wRock, wSnow, wWet, wField, wBuilt);
      accumClass(texSampleLod(b.uLandTex, uv01, float(0.0)).r, float(1.0).sub(fr.x).mul(fr.y), wGrass, wMoss, wRock, wSnow, wWet, wField, wBuilt);
      accumClass(texSampleLod(b.uLandTex, uv11, float(0.0)).r, fr.x.mul(fr.y), wGrass, wMoss, wRock, wSnow, wWet, wField, wBuilt);
    }).Else(() => {
      const hi = smoothstep(140.0, 460.0, worldY.add(macroA.sub(0.5).mul(140.0)));
      const glacier = smoothstep(760.0, 1080.0, worldY.add(macroA.sub(0.5).mul(160.0))).mul(float(1.0).sub(steep));
      const lowland = float(1.0).sub(hi);
      wSnow.assign(glacier);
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
    const glacierWeight = wSnow.div(wSum).toVar();
    const builtWeight = wBuilt.div(wSum).toVar();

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
        .add(wetWeight.mul(0.56))
        .add(builtWeight.mul(0.22)),
      0.04,
      0.72,
    ).toVar();

    const macroTone = macroA.sub(0.5).mul(0.30).add(macroB.sub(0.5).mul(0.26)).add(mesoW.sub(0.5).mul(0.26)).toVar();
    const vegGrain = ga.r.sub(0.5).mul(1.15)
      .add(float(0.5).sub(ga.a).mul(1.35))
      .add(ga.g.sub(0.5).mul(0.55))
      .mul(near)
      .add(gb.r.sub(0.5).mul(0.72).mul(mid))
      .toVar();
    const rockGrain = ga.g.sub(0.5).mul(1.45)
      .add(float(0.5).sub(ga.a).mul(1.15))
      .sub(smoothstep(0.55, 0.94, gb.b).mul(0.62))
      .mul(near)
      .add(gb.g.sub(0.5).mul(0.85).add(float(0.5).sub(gb.a).mul(0.45)).mul(mid))
      .toVar();
    const detailVal = float(mix(vegGrain, rockGrain, rockWeight).add(macroTone.mul(float(0.45).add(mid.mul(0.55))))).toVar();
    detailVal.addAssign(nSub.b.sub(0.84).mul(1.25).mul(micro).mul(float(1.0).sub(glacierWeight.mul(0.75))));

    If(fieldWeight.greaterThan(0.05).and(near.greaterThan(0.01)), () => {
      const fieldAngle = floor(macroA.mul(6.0)).mul(0.52);
      const fDir = vec2(fieldAngle.cos(), fieldAngle.sin());
      const furrow = sin(dot(tile, fDir).mul(0.55).add(gb.r.sub(0.5).mul(1.2))).mul(0.5);
      detailVal.addAssign(furrow.mul(0.16).mul(fieldWeight).mul(near));
    });

    const vegTint = mix(vec3(1.08, 0.99, 0.83), vec3(0.88, 1.05, 0.85), clamp(macroB.mul(0.8).add(gb.r.sub(0.5).mul(0.6)).add(0.1), 0.0, 1.0)).toVar();
    const mossTint = mix(vec3(1.06, 1.07, 0.72), vec3(0.82, 1.03, 0.76), clamp(ga.a.mul(0.7).add(mesoW.mul(0.4)), 0.0, 1.0)).toVar();
    const detClamp = clamp(b.uDetail, 0.0, 1.0).toVar();
    const biomeTint = mix(vec3(1.0), vegTint, grassWeight.mul(0.68).mul(detClamp)).toVar();
    biomeTint.assign(mix(biomeTint, mossTint, mossWeight.mul(0.82).mul(detClamp)));

    const cavBlend = mix(nBroad.b, mix(nMid.b, nSub.b, micro.mul(0.52)), near.mul(0.82)).toVar();
    const cavity = mix(float(1.0), cavBlend, clamp(mid.mul(0.36).add(near.mul(0.56)).add(steep.mul(0.48)).mul(b.uDetail), 0.0, 0.94)).toVar();
    // Subtle macro root/soil contact-AO under living grass/moss zones so 3D plants anchor seamlessly to ground
    const rootContactAo = mix(
      float(1.0),
      float(0.82).add(cavity.mul(0.18)),
      clamp(grassWeight.add(mossWeight.mul(0.85)), 0.0, 1.0).mul(near.mul(0.55).add(mid.mul(0.25))).mul(detClamp),
    ).toVar();
    const colour = photo.mul(biomeTint).mul(clamp(float(1.0).add(detailVal.mul(amp).mul(0.60)), 0.42, 1.62)).mul(cavity).mul(rootContactAo).toVar();

    If(near.greaterThan(0.005).and(b.uDetail.greaterThan(0.0)), () => {
      const crest = smoothstep(0.56, 0.90, float(1.0).sub(ga.a).mul(0.65).add(ga.g.mul(0.35))).mul(smoothstep(0.76, 0.98, cavity));
      const grainLift = vec3(0.036, 0.042, 0.022).mul(mossWeight)
        .add(vec3(0.028, 0.028, 0.030).mul(rockWeight))
        .add(vec3(0.030, 0.027, 0.017).mul(grassWeight));
      colour.addAssign(grainLift.mul(crest.mul(near).mul(detClamp).mul(float(1.0).sub(glacierWeight))));
    });

    If(steep.greaterThan(0.02).or(rockWeight.greaterThan(0.25)), () => {
      const strataWarp = macroB.sub(0.5).mul(24.0).add(macroR.sub(0.5).mul(10.0)).add(gb.r.sub(0.5).mul(3.5)).toVar();
      const strataBroad = sin(worldY.add(strataWarp).mul(0.14)).mul(0.5).add(0.5).toVar();
      const strataFine = sin(worldY.add(strataWarp.mul(0.45)).mul(0.68).add(gb.g.mul(2.2))).mul(0.5).add(0.5).toVar();
      const strataBand = strataBroad.mul(0.60).add(strataFine.mul(0.40)).toVar();
      const photoLum = clamp(dot(colour, vec3(0.299, 0.587, 0.114)), 0.08, 0.65).toVar();
      const basaltBase = mix(vec3(0.095, 0.10, 0.112), vec3(0.28, 0.27, 0.25), strataBand)
        .mul(float(0.72).add(photoLum.mul(0.95)))
        .mul(mix(0.72, 1.20, clamp(ga.g.mul(0.65).add(gb.g.mul(0.35)), 0.0, 1.0)))
        .mul(cavity)
        .toVar();
      colour.assign(mix(colour, basaltBase, cliff.mul(0.78).mul(detClamp)));
      const rockCrevice = smoothstep(0.92, 0.50, cavity).toVar();
      colour.mulAssign(mix(float(1.0), float(0.84).add(strataBand.mul(0.26)), steep.mul(0.58).mul(float(0.35).add(mid.mul(0.65)))));
      colour.assign(mix(colour, colour.mul(vec3(0.66, 0.70, 0.76)), rockCrevice.mul(max(rockWeight, steep)).mul(0.56)));
    });

    If(glacierWeight.greaterThan(0.02), () => {
      const crevasse = clamp(
        smoothstep(0.92, 0.58, cavity).mul(0.65).add(steep.mul(0.55)).add(smoothstep(0.62, 0.94, gb.b).mul(0.38)),
        0.0,
        1.0,
      );
      const glacialIce = vec3(0.56, 0.82, 0.98);
      colour.assign(mix(colour, colour.mul(mix(vec3(1.02, 1.02, 1.0), glacialIce.mul(1.08), crevasse.mul(0.72))), glacierWeight));
      gloss.assign(max(gloss, float(0.52).add(crevasse.mul(0.22)).mul(glacierWeight)));
    });

    // Aperiodic alpine snow & mountain frost
    const northBias = clamp(N.z.mul(-115.0), -75.0, 95.0).toVar();
    const gullyDrift = macroR.sub(0.5).mul(145.0).toVar();
    const snowElev = worldY
      .add(northBias)
      .add(macroA.sub(0.5).mul(260.0))
      .add(macroB.sub(0.5).mul(125.0))
      .add(gullyDrift)
      .add(mesoW.sub(0.5).mul(42.0))
      .toVar();
    const cliffShed = float(1.0).sub(smoothstep(0.14, 0.38, slope.sub(macroR.sub(0.5).mul(0.08)))).toVar();
    const alpineBase = smoothstep(540.0, 890.0, snowElev).mul(cliffShed).mul(float(1.0).sub(glacierWeight)).toVar();
    const alpineSnow = smoothstep(0.14, 0.84, alpineBase.add(gb.r.sub(0.5).mul(0.16).mul(alpineBase)).add(ga.r.sub(0.5).mul(0.10).mul(near).mul(alpineBase))).toVar();
    If(alpineSnow.greaterThan(0.005), () => {
      const sastrugi = gb.b.sub(0.5).mul(0.14).mul(mid).add(ga.b.sub(0.5).mul(0.10).mul(near));
      const snowCol = mix(vec3(0.76, 0.83, 0.92), vec3(0.93, 0.95, 0.97), clamp(cavity.mul(0.75).add(0.25).add(sastrugi), 0.0, 1.0));
      colour.assign(mix(colour, snowCol, alpineSnow.mul(0.86)));
      bump.assign(mix(bump, float(0.22).mul(b.uDetail), alpineSnow.mul(0.72)));
      gloss.assign(mix(gloss, float(0.46), alpineSnow.mul(0.78)));
    });

    // World-aligned tangent frame on terrain normal N with hex-tiled analytic micro-normals.
    const T = normalize(vec3(N.y, N.x.negate(), 0.0)).toVar();
    const B = T.cross(N).toVar();
    const nSlope = nMid.rg.mul(2.0).sub(1.0).mul(near.mul(1.08))
      .add(nSub.rg.mul(2.0).sub(1.0).mul(micro.mul(0.64)))
      .add(nBroad.rg.mul(2.0).sub(1.0).mul(mid.mul(0.54).add(steep.mul(0.44))))
      .toVar();
    const nWeight = clamp(bump.mul(0.78).mul(mix(0.25, 1.35, clamp(b.uRelief, 0.0, 1.5))), 0.0, 1.55).toVar();
    const Nb = normalize(N.add(T.mul(nSlope.x).add(B.mul(nSlope.y)).mul(nWeight))).toVar();

    // Live rain wetness + organic non-repeating puddles
    const snowMask = clamp(max(glacierWeight, alpineSnow), 0.0, 1.0).toVar();
    const rainWet = clamp(wxTslUniforms.light.w, 0.0, 1.0).mul(mix(1.0, 0.14, snowMask)).toVar();
    const flatMask = smoothstep(0.88, 0.99, N.y).toVar();
    const puddleField = nBroad.a.mul(0.55).add(nMid.a.mul(0.25)).add(mesoW.mul(0.20)).toVar();
    const puddle = smoothstep(0.55, 0.79, puddleField)
      .mul(rainWet)
      .mul(flatMask)
      .mul(float(1.0).sub(smoothstep(280.0, 2600.0, depth)))
      .mul(float(1.0).sub(snowMask.mul(0.92)))
      .toVar();
    const totalWet = clamp(max(max(rainWet.mul(0.78), coastalWet.mul(float(1.0).sub(snowMask.mul(0.8)))), puddle), 0.0, 1.0).toVar();

    colour.mulAssign(mix(float(1.0), float(0.74), rainWet.mul(0.52).add(puddle.mul(0.48)).add(coastalWet.mul(0.28))));
    // Subtle sun-lit calibration gain for PBR / PI energy conservation on satellite terrain photos
    const calibratedAlbedo = clamp(colour.mul(mix(2.25, 1.06, snowMask)), vec3(0.0), vec3(0.95)).toVar();
    const normalW = normalize(mix(Nb, N, puddle.mul(0.88))).toVar();

    const effGloss = clamp(max(gloss, totalWet.mul(0.74).add(puddle.mul(0.24))), 0.0, 0.96).toVar();
    const roughness = clamp(float(1.0).sub(effGloss).mul(mix(1.0, 0.25, puddle)), 0.08, 0.95).toVar();
    const specWeight = clamp(float(0.22).add(effGloss.mul(0.55)).add(puddle.mul(0.45)).add(snowMask.mul(0.18)), 0.0, 1.0).toVar();

    // Build G3: how much of the pixel mirrors the sky (standing water, and a faint sheen on flat wet ground), for wetReflection.ts.
    const wetMirror = clamp(puddle.add(rainWet.mul(flatMask).mul(0.1).mul(float(1.0).sub(smoothstep(280.0, 2600.0, depth)))), 0.0, 1.0).toVar();
    return GroundDetailStruct(calibratedAlbedo, normalW, roughness, specWeight, snowMask, wetMirror);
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
    };
  };
}

