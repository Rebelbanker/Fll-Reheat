import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three';
import { LC_CELLS } from '../world/landcover';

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

const f = (n: number): string => n.toFixed(6);

/**
 * GLSL: `vec3 sf2Ground(vec3 colour, vec2 tile, vec3 rel, float depth, float groundSun, float coastalWet, float worldY)`
 * Returns tiling-free, biome-stratified, hex-tiled PBR-lit Icelandic terrain colour.
 * Requires ocean.glsl (`uOcSunDir`, `uOcSunTint`, `ocSky`, `uWxLight`), uniform `uTileOriginKm`, and varying `vNrm`.
 */
export function groundDetailGlsl(tileM: number): string {
  const rot = DETAIL_SCALES.map(
    (s) => `mat2(${f(Math.cos(s.angle))}, ${f(Math.sin(s.angle))}, ${f(-Math.sin(s.angle))}, ${f(Math.cos(s.angle))}) / ${f(s.metres)}`,
  );
  const cellM = tileM / LC_CELLS;
  return /* glsl */ `
uniform sampler2D uNoise;
uniform sampler2D uGroundNrm;
uniform sampler2D uLand;
uniform float uHasLand;
uniform vec2 uNoiseOff[5];
uniform vec2 uTileOriginKm;
uniform float uRelief;
uniform float uDetail;
varying vec3 vNrm;

const mat2 SF2_ROT_A  = ${rot[0]};
const mat2 SF2_ROT_A2 = ${rot[1]};
const mat2 SF2_ROT_B  = ${rot[2]};
const mat2 SF2_ROT_C  = ${rot[3]};
const mat2 SF2_ROT_M  = ${rot[4]};

// Hash without sin() precision decay across large coordinates (Dave Hoskins style).
vec2 sf2Hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Aperiodic 2D gradient noise in continuous world space (returns 0..1, infinite period -> zero repetition at any altitude).
float sf2GNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 fr = p - i;
  vec2 u = fr * fr * fr * (fr * (fr * 6.0 - 15.0) + 10.0);
  vec2 g00 = sf2Hash22(i) * 2.0 - 1.0;
  vec2 g10 = sf2Hash22(i + vec2(1.0, 0.0)) * 2.0 - 1.0;
  vec2 g01 = sf2Hash22(i + vec2(0.0, 1.0)) * 2.0 - 1.0;
  vec2 g11 = sf2Hash22(i + vec2(1.0, 1.0)) * 2.0 - 1.0;
  float n00 = dot(g00, fr);
  float n10 = dot(g10, fr - vec2(1.0, 0.0));
  float n01 = dot(g01, fr - vec2(0.0, 1.0));
  float n11 = dot(g11, fr - vec2(1.0, 1.0));
  float nx0 = mix(n00, n10, u.x);
  float nx1 = mix(n01, n11, u.x);
  return clamp(0.5 + 0.62 * mix(nx0, nx1, u.y), 0.0, 1.0);
}

float sf2Fbm3(vec2 p) {
  const mat2 m = mat2(0.80, -0.60, 0.60, 0.80);
  float v = 0.0;
  float a = 0.52;
  v += a * sf2GNoise(p); p = m * p * 2.04 + vec2(13.7, 7.3); a *= 0.5;
  v += a * sf2GNoise(p); p = m * p * 2.03 + vec2(5.1, 19.4); a *= 0.5;
  v += a * sf2GNoise(p);
  return v / 0.91;
}

float sf2Ridged2(vec2 p) {
  const mat2 m = mat2(0.80, -0.60, 0.60, 0.80);
  float r1 = 1.0 - abs(sf2GNoise(p) * 2.0 - 1.0);
  float r2 = 1.0 - abs(sf2GNoise(m * p * 2.13 + vec2(9.2, 4.7)) * 2.0 - 1.0);
  return r1 * r1 * 0.65 + r2 * r2 * 0.35;
}

// Fast 3-tap simplex/hex-grid stochastic sampler: destroys ALL tile periodicity while keeping hardware mipmaps & anisotropy.
vec4 sf2TexHex(sampler2D tex, vec2 uv) {
  vec2 ddx = dFdx(uv);
  vec2 ddy = dFdy(uv);
  // Irrational scale (~0.71) decouples the hex blend lattice from the texture repeat period.
  const mat2 skew = mat2(0.71, 0.0, -0.4099187, 0.8198374);
  vec2 st = skew * uv;
  vec2 i0 = floor(st);
  vec2 fr = fract(st);
  vec2 i1;
  vec2 i2 = i0 + vec2(1.0, 1.0);
  vec3 w;
  if (fr.x > fr.y) {
    i1 = i0 + vec2(1.0, 0.0);
    w = vec3(1.0 - fr.x, fr.x - fr.y, fr.y);
  } else {
    i1 = i0 + vec2(0.0, 1.0);
    w = vec3(1.0 - fr.y, fr.y - fr.x, fr.x);
  }
  // Sharpened weights preserve micro-contrast across blend zones instead of blurring to flat grey.
  w = pow(max(w, vec3(0.0001)), vec3(2.4));
  w /= (w.x + w.y + w.z);
  vec2 o0 = sf2Hash22(i0);
  vec2 o1 = sf2Hash22(i1);
  vec2 o2 = sf2Hash22(i2);
  vec4 s0 = textureGrad(tex, uv + o0, ddx, ddy);
  vec4 s1 = textureGrad(tex, uv + o1, ddx, ddy);
  vec4 s2 = textureGrad(tex, uv + o2, ddx, ddy);
  return s0 * w.x + s1 * w.y + s2 * w.z;
}

// Softly accumulate biome weights from one 20 m ESA WorldCover cell.
void sf2AccumClass(
  float raw, float wt,
  inout float wGrass, inout float wMoss, inout float wRock,
  inout float wSnow, inout float wWet, inout float wField, inout float wBuilt
) {
  float cls = mod(floor(raw * 255.0 + 0.5), 16.0);
  if (cls > 0.5 && cls < 1.5) wGrass += wt;        // 1 grass
  else if (cls < 2.5) wMoss += wt;                 // 2 moss / lava heath
  else if (cls < 3.5) wRock += wt;                 // 3 bare volcanic rock / sandur
  else if (cls < 4.5) wSnow += wt;                 // 4 glacier / permanent snow
  else if (cls < 5.5) wWet += wt;                  // 5 wetland / bog
  else if (cls < 7.5) wGrass += wt * 0.9;          // 6 shrub, 7 forest floor
  else if (cls < 8.5) wField += wt;                // 8 agricultural field
  else if (cls < 9.5) wBuilt += wt;                // 9 built-up
}

vec3 sf2Ground(vec3 colour, vec2 tile, vec3 rel, float depth, float groundSun, float coastalWet, float worldY) {
  vec3 N = normalize(vNrm);
  vec3 L = normalize(uOcSunDir);
  vec3 V = normalize(-rel);
  float flatLight = max(L.y, 0.08);
  float slope = 1.0 - N.y;
  float steep = smoothstep(0.07, 0.30, slope);
  float cliff = smoothstep(0.18, 0.44, slope);

  float near = 1.0 - smoothstep(220.0, 1800.0, depth);
  float mid = 1.0 - smoothstep(1400.0, 9500.0, depth);
  float micro = 1.0 - smoothstep(26.0, 240.0, depth);

  // Continuous world coordinates in km (seam-free across all 12.8 km tile borders, infinite non-repeating period).
  vec2 wKm = uTileOriginKm + tile * 0.001;
  float macroA = sf2Fbm3(wKm * 0.62);                                    // ~1.6 km regional climate / moisture / snowline undulation
  float macroB = sf2Fbm3(wKm * 2.45 + vec2(macroA * 0.9, -macroA * 0.7)); // ~410 m geological lobe / outcrop shape
  float macroR = sf2Ridged2(wKm * 4.8 + vec2(3.1, 11.4));                // ~210 m natural ridges, gullies & wind-drifts
  float mesoW  = sf2GNoise(wKm * 18.5 + vec2(macroB * 1.4, macroA * 1.1)); // ~54 m non-repeating meso patch variation

  // Hex-tiled detail samples (zero visible grid at any altitude).
  vec2 uvMeso = SF2_ROT_B * tile + uNoiseOff[2] + vec2(macroB - 0.5, macroA - 0.5) * 0.45;
  vec4 gb = sf2TexHex(uNoise, uvMeso);
  vec4 ga = vec4(0.5);
  vec4 nMid = vec4(0.5, 0.5, 0.88, 0.5);
  if (near > 0.005 && uDetail > 0.0) {
    vec2 uvFine = SF2_ROT_A * tile + uNoiseOff[0] + (gb.rg - 0.5) * 0.22;
    ga = sf2TexHex(uNoise, uvFine);
    nMid = sf2TexHex(uGroundNrm, uvFine * 0.78 + vec2(0.19, 0.37));
  }
  vec4 nBroad = sf2TexHex(uGroundNrm, uvMeso * 0.85);
  vec4 nSub = vec4(0.5, 0.5, 0.88, 0.5);
  if (micro > 0.005 && uDetail > 0.0) {
    nSub = texture2D(uGroundNrm, SF2_ROT_M * tile + uNoiseOff[4] + (ga.rg - 0.5) * 0.16);
  }

  // Biome weights: softly blended 4-tap ESA WorldCover when resident, or plausible procedural Icelandic biomes when absent.
  float wGrass = 0.0;
  float wMoss = 0.0;
  float wRock = 0.0;
  float wSnow = 0.0;
  float wWet = 0.0;
  float wField = 0.0;
  float wBuilt = 0.0;

  if (uHasLand > 0.5) {
    // Organic aperiodic jitter breaks 20 m landcover stair-stepping into natural ragged boundaries.
    vec2 lcWarp = vec2(mesoW - 0.5, macroR - 0.5) * 26.0 + (gb.rg - 0.5) * 10.0;
    vec2 q = (tile + lcWarp + ${f(tileM / 2)}) / ${f(cellM)} - 0.5;
    vec2 c0 = floor(q);
    vec2 fr = q - c0;
    fr = fr * fr * (3.0 - 2.0 * fr);
    vec2 invN = vec2(1.0 / ${f(LC_CELLS)});
    vec2 uv00 = (clamp(c0, 0.0, ${f(LC_CELLS - 1)}) + 0.5) * invN;
    vec2 uv10 = (clamp(c0 + vec2(1.0, 0.0), 0.0, ${f(LC_CELLS - 1)}) + 0.5) * invN;
    vec2 uv01 = (clamp(c0 + vec2(0.0, 1.0), 0.0, ${f(LC_CELLS - 1)}) + 0.5) * invN;
    vec2 uv11 = (clamp(c0 + vec2(1.0, 1.0), 0.0, ${f(LC_CELLS - 1)}) + 0.5) * invN;
    sf2AccumClass(texture2D(uLand, uv00).r, (1.0 - fr.x) * (1.0 - fr.y), wGrass, wMoss, wRock, wSnow, wWet, wField, wBuilt);
    sf2AccumClass(texture2D(uLand, uv10).r, fr.x * (1.0 - fr.y), wGrass, wMoss, wRock, wSnow, wWet, wField, wBuilt);
    sf2AccumClass(texture2D(uLand, uv01).r, (1.0 - fr.x) * fr.y, wGrass, wMoss, wRock, wSnow, wWet, wField, wBuilt);
    sf2AccumClass(texture2D(uLand, uv11).r, fr.x * fr.y, wGrass, wMoss, wRock, wSnow, wWet, wField, wBuilt);
  } else {
    // Plausible procedural Icelandic landcover inferred from elevation, slope, aspect, and aperiodic biome noise.
    float hi = smoothstep(140.0, 460.0, worldY + (macroA - 0.5) * 140.0);
    float glacier = smoothstep(760.0, 1080.0, worldY + (macroA - 0.5) * 160.0) * (1.0 - steep);
    float lowland = 1.0 - hi;
    wSnow = glacier;
    wRock = clamp(hi * 0.85 + steep * 0.90, 0.0, 1.0) * (1.0 - glacier);
    wMoss = lowland * smoothstep(0.32, 0.68, macroB) * (1.0 - steep * 0.8);
    wGrass = lowland * (1.0 - smoothstep(0.38, 0.72, macroB)) * (1.0 - steep * 0.85);
    wWet = (1.0 - smoothstep(8.0, 75.0, worldY)) * smoothstep(0.95, 0.995, N.y) * smoothstep(0.55, 0.80, macroA);
  }

  float wSum = max(wGrass + wMoss + wRock + wSnow + wWet + wField + wBuilt, 0.001);
  // Steep terrain progressively exposes bedrock regardless of top-down landcover class.
  float rockWeight = clamp(max(wRock / wSum, steep * 1.05), 0.0, 1.0);
  float mossWeight = (wMoss / wSum) * (1.0 - steep * 0.85);
  float grassWeight = ((wGrass + wField) / wSum) * (1.0 - steep * 0.90);
  float fieldWeight = (wField / wSum) * (1.0 - steep);
  float wetWeight = (wWet / wSum) * (1.0 - steep);
  float glacierWeight = wSnow / wSum;
  float builtWeight = wBuilt / wSum;

  // Per-biome detail amplitude, bumpiness, and base gloss.
  float amp = (grassWeight * 1.05 + mossWeight * 1.38 + rockWeight * 1.48 + glacierWeight * 0.30 + wetWeight * 0.82 + builtWeight * 0.28) * uDetail;
  float bump = (grassWeight * 0.68 + mossWeight * 1.12 + rockWeight * 1.42 + glacierWeight * 0.26 + wetWeight * 0.34 + builtWeight * 0.18) * uDetail;
  float gloss = clamp(grassWeight * 0.06 + mossWeight * 0.09 + rockWeight * 0.19 + glacierWeight * 0.52 + wetWeight * 0.56 + builtWeight * 0.22, 0.04, 0.72);

  // Combine aperiodic macro tonal breakup + hex-tiled meso/fine/micro texture detail.
  float macroTone = (macroA - 0.5) * 0.30 + (macroB - 0.5) * 0.26 + (mesoW - 0.5) * 0.26;
  float vegGrain = ((ga.r - 0.5) * 1.15 + (0.5 - ga.a) * 1.35 + (ga.g - 0.5) * 0.55) * near + (gb.r - 0.5) * 0.72 * mid;
  float rockGrain = ((ga.g - 0.5) * 1.45 + (0.5 - ga.a) * 1.15 - smoothstep(0.55, 0.94, gb.b) * 0.62) * near + ((gb.g - 0.5) * 0.85 + (0.5 - gb.a) * 0.45) * mid;
  float detailVal = mix(vegGrain, rockGrain, rockWeight) + macroTone * (0.45 + 0.55 * mid);
  // Crisp sub-metre ground rush below 240 m AGL
  detailVal += (nSub.b - 0.84) * 1.25 * micro * (1.0 - glacierWeight * 0.75);

  // Subtle agricultural field mowing/plough rows on lowland pastures (cls == 8)
  if (fieldWeight > 0.05 && near > 0.01) {
    float fieldAngle = floor(macroA * 6.0) * 0.52;
    vec2 fDir = vec2(cos(fieldAngle), sin(fieldAngle));
    float furrow = sin(dot(tile, fDir) * 0.55 + (gb.r - 0.5) * 1.2) * 0.5;
    detailVal += furrow * 0.16 * fieldWeight * near;
  }

  // Naturalistic Icelandic biome colour modulation (breaks up flat uniform satellite patches).
  vec3 vegTint = mix(vec3(1.08, 0.99, 0.83), vec3(0.88, 1.05, 0.85), clamp(macroB * 0.8 + (gb.r - 0.5) * 0.6 + 0.1, 0.0, 1.0));
  vec3 mossTint = mix(vec3(1.06, 1.07, 0.72), vec3(0.82, 1.03, 0.76), clamp(ga.a * 0.7 + mesoW * 0.4, 0.0, 1.0));
  vec3 biomeTint = vec3(1.0);
  biomeTint = mix(biomeTint, vegTint, grassWeight * 0.68 * clamp(uDetail, 0.0, 1.0));
  biomeTint = mix(biomeTint, mossTint, mossWeight * 0.82 * clamp(uDetail, 0.0, 1.0));

  // Cavity AO deepens volcanic fractures, lava cushions, and scree pockets
  float cavity = mix(1.0, mix(nBroad.b, mix(nMid.b, nSub.b, micro * 0.52), near * 0.82), clamp((0.36 * mid + 0.56 * near + 0.48 * steep) * uDetail, 0.0, 0.94));
  colour *= biomeTint * clamp(1.0 + detailVal * amp * 0.60, 0.42, 1.62) * cavity;

  // Tactile close-range volcanic lichen / scree mineral grain lift so dark basalt & moss plains stay razor sharp at low AGL!
  if (near > 0.005 && uDetail > 0.0) {
    float crest = smoothstep(0.56, 0.90, (1.0 - ga.a) * 0.65 + ga.g * 0.35) * smoothstep(0.76, 0.98, cavity);
    vec3 mossLichen = vec3(0.036, 0.042, 0.022) * mossWeight;
    vec3 rockGrit   = vec3(0.028, 0.028, 0.030) * rockWeight;
    vec3 grassDry   = vec3(0.030, 0.027, 0.017) * grassWeight;
    colour += (mossLichen + rockGrit + grassDry) * (crest * near * clamp(uDetail, 0.0, 1.0) * (1.0 - glacierWeight));
  }

  // Anti-stretch triplanar-style Icelandic flood-basalt cliffs on steep slopes & fjords:
  // Top-down satellite pixels smear badly on near-vertical cliffs; blend in crisp world-Y stratified basalt rock!
  if (steep > 0.02 || rockWeight > 0.25) {
    float strataWarp = (macroB - 0.5) * 24.0 + (macroR - 0.5) * 10.0 + (gb.r - 0.5) * 3.5;
    float strataBroad = sin((worldY + strataWarp) * 0.14) * 0.5 + 0.5;
    float strataFine = sin((worldY + strataWarp * 0.45) * 0.68 + gb.g * 2.2) * 0.5 + 0.5;
    float strataBand = strataBroad * 0.62 + strataFine * 0.38;
    // Preserve local mountain brightness from satellite photo while replacing stretched texture with dark volcanic basalt
    float photoLum = clamp(dot(colour, vec3(0.299, 0.587, 0.114)), 0.08, 0.65);
    vec3 basaltBase = mix(vec3(0.11, 0.115, 0.125), vec3(0.27, 0.26, 0.245), strataBand) * (0.72 + photoLum * 0.95);
    basaltBase *= mix(0.76, 1.16, clamp(ga.g * 0.65 + gb.g * 0.35, 0.0, 1.0)) * cavity;
    float cliffReplace = cliff * 0.72 * clamp(uDetail, 0.0, 1.0);
    colour = mix(colour, basaltBase, cliffReplace);
    // Gentle strata & lava-fissure darkening on moderate rocky slopes
    float rockCrevice = smoothstep(0.90, 0.54, cavity);
    colour *= mix(1.0, 0.88 + strataBand * 0.22, steep * 0.52 * (0.35 + 0.65 * mid));
    colour = mix(colour, colour * vec3(0.70, 0.73, 0.78), rockCrevice * rockWeight * 0.52);
  }

  // Glacial cyan-blue ice crevasses on real icecaps (Vatnajokull / Langjokull / Hofsjokull, cls == 4).
  if (glacierWeight > 0.02) {
    float crevasse = clamp(smoothstep(0.92, 0.58, cavity) * 0.65 + steep * 0.55 + smoothstep(0.62, 0.94, gb.b) * 0.38, 0.0, 1.0);
    vec3 glacialIce = vec3(0.56, 0.82, 0.98);
    colour = mix(colour, colour * mix(vec3(1.02, 1.02, 1.0), glacialIce * 1.08, crevasse * 0.72), glacierWeight);
    gloss = max(gloss, (0.52 + crevasse * 0.22) * glacierWeight);
  }

  // 100% APERIODIC alpine snow & mountain frost (May 1986 Iceland):
  // Zero periodic texture tiling! Snowline undulates organically over kilometres via world-space gradient fBM & ridged gullies,
  // hugs north-facing slopes (-N.z) & sheltered shelves, and sheds cleanly off steep dark basalt crags.
  float northBias = clamp(-N.z * 115.0, -75.0, 95.0);
  float gullyDrift = (macroR - 0.5) * 145.0;
  float snowElev = worldY + northBias + (macroA - 0.5) * 260.0 + (macroB - 0.5) * 125.0 + gullyDrift + (mesoW - 0.5) * 42.0;
  float cliffShed = 1.0 - smoothstep(0.14, 0.38, slope - (macroR - 0.5) * 0.08);
  float alpineSnow = smoothstep(540.0, 890.0, snowElev) * cliffShed * (1.0 - glacierWeight);
  // Soft feathered snow-patch margin modulated by hex-tiled fine detail (zero grid!)
  alpineSnow = smoothstep(0.14, 0.84, alpineSnow + (gb.r - 0.5) * 0.16 * alpineSnow + (ga.r - 0.5) * 0.10 * near * alpineSnow);
  if (alpineSnow > 0.005) {
    // Wind-carved snow sastrugi & subtle cool sky-shadowed hollows
    float sastrugi = (gb.b - 0.5) * 0.14 * mid + (ga.b - 0.5) * 0.10 * near;
    vec3 snowShade = vec3(0.76, 0.83, 0.92);
    vec3 snowSun   = vec3(0.93, 0.95, 0.97);
    vec3 snowCol = mix(snowShade, snowSun, clamp(cavity * 0.75 + 0.25 + sastrugi, 0.0, 1.0));
    colour = mix(colour, snowCol, alpineSnow * 0.86);
    bump = mix(bump, 0.22 * uDetail, alpineSnow * 0.72);
    gloss = mix(gloss, 0.46, alpineSnow * 0.78);
  }

  // World-aligned tangent frame on terrain normal N with hex-tiled analytic micro-normals (no blocky dFdx/dFdy!).
  vec3 T = normalize(vec3(N.y, -N.x, 0.0));
  vec3 B = cross(N, T);
  vec2 nSlope = (nMid.rg * 2.0 - 1.0) * (near * 1.08)
              + (nSub.rg * 2.0 - 1.0) * (micro * 0.64)
              + (nBroad.rg * 2.0 - 1.0) * (mid * 0.54 + steep * 0.44);
  float nWeight = clamp(bump * 0.78, 0.0, 1.48);
  vec3 Nb = normalize(N + (T * nSlope.x + B * nSlope.y) * nWeight);

  // Live weather wetness (uWxLight.w) + coastal/lake rims + organic non-repeating flat rain puddles.
  float snowMask = clamp(max(glacierWeight, alpineSnow), 0.0, 1.0);
  float rainWet = clamp(uWxLight.w, 0.0, 1.0) * mix(1.0, 0.14, snowMask);
  float flatMask = smoothstep(0.88, 0.99, N.y);
  float puddleField = nBroad.a * 0.55 + nMid.a * 0.25 + mesoW * 0.20;
  float puddleMask = smoothstep(0.55, 0.79, puddleField);
  float puddle = puddleMask * rainWet * flatMask * (1.0 - smoothstep(280.0, 2600.0, depth)) * (1.0 - snowMask * 0.92);
  float totalWet = clamp(max(max(rainWet * 0.78, coastalWet * (1.0 - snowMask * 0.8)), puddle), 0.0, 1.0);

  // Wet ground physically darkens via internal water-film scattering and flattens normal inside puddles.
  colour *= mix(1.0, 0.74, rainWet * 0.52 + puddle * 0.48 + coastalWet * 0.28);
  Nb = normalize(mix(Nb, N, puddle * 0.88));

  // Physically grounded relief lighting: sun diffuse + cool North Atlantic sky hemisphere fill on shaded mountain slopes.
  float lit = max(dot(Nb, L), 0.0);
  float sunWeight = mix(0.28, 1.0, groundSun);
  float directDelta = (lit - flatLight) * 1.28 * sunWeight;
  float shade = clamp(1.0 + uRelief * directDelta, 0.38, 1.52);
  // Shadowed north/lee mountain faces pick up subtle cool sky bounce instead of dull muddy grey.
  float shadowSide = clamp((flatLight - lit) * 1.6, 0.0, 1.0) * uRelief;
  vec3 hemiBounce = mix(vec3(1.0), vec3(0.86, 0.93, 1.05), shadowSide * (0.45 + 0.35 * snowMask));
  vec3 outCol = colour * shade * hemiBounce;

  // Schlick Fresnel sky reflection + directional sun specular glint (glaciers, snow sparkle, wet basalt, wetlands, puddles).
  float effGloss = clamp(max(gloss, totalWet * 0.74 + puddle * 0.24), 0.0, 0.96);
  float NdotV = max(dot(Nb, V), 0.001);
  float f0 = mix(0.02, 0.045, totalWet);
  float fresnel = f0 + (1.0 - f0) * pow(1.0 - NdotV, 5.0);
  float reflFade = 1.0 - smoothstep(9000.0, 32000.0, depth);
  vec3 R = reflect(-V, Nb);
  vec3 envCol = ocSky(vec3(R.x, max(R.y, 0.02), R.z));
  float skyReflStrength = fresnel * effGloss * (0.26 + 0.64 * totalWet + 0.46 * puddle + snowMask * 0.26) * reflFade;
  outCol = mix(outCol, envCol, clamp(skyReflStrength, 0.0, 0.70));

  vec3 H = normalize(L + V);
  float NdotH = max(dot(Nb, H), 0.0);
  float specPow = mix(16.0, 155.0, effGloss * effGloss);
  float spec = pow(NdotH, specPow) * (0.05 + 0.40 * effGloss * effGloss + 0.56 * puddle) * max(groundSun, 0.08) * reflFade;
  outCol += uOcSunTint * (spec * uOcSunPower * 0.34);

  return outCol;
}
`;
}
