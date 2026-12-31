import { clamp, smoothstep } from './vec';

// The cloud field: where clouds are and how thick, as plain maths with no graphics. Three places need the same answer and must agree:
// the sky shader that draws the clouds, the terrain and sea shaders that darken the ground in a cloud's shadow, and the simulation
// (rain, haze when you fly through cloud, a bumpier ride in heaped cloud). So there is one noise picture (made here, uploaded to the
// graphics card as a texture, and read on the CPU by the functions below) and the same few formulas on both sides. The GLSL copy of
// the formulas is in src/render/cloudShader.ts; tests/weather.test.ts and tools/check-clouds.mjs hold the two together.
//
// A cloud layer is a slab of sky between two heights. Over each spot of ground (a "column") the noise decides how much of the slab is
// filled: nothing, a low thin sheet, or all the way up to the top. Heaped cloud (cumulus) has domed tops and a flat base; layer cloud
// (stratus) is a flat sheet of even thickness; cirrus is a thin, stretched veil far above.

export const CLOUD_TEX_SIZE = 256;
/** The most cloud layers at once: low, middle, high. The shaders are written for exactly this many. */
export const CLOUD_LAYERS = 3;
/** Extinction coefficient (per metre) of the solid middle of a cloud with density 1. Light is mostly gone after about 100 m of it. */
export const CLOUD_SIGMA = 0.012;

export interface CloudLayer {
  /** Height of the flat underside, metres above sea level. */
  baseM: number;
  /** Height of the slab, metres. */
  thicknessM: number;
  /** Share of the sky this layer covers, 0 (none) to 1 (solid). */
  cover: number;
  /** 0: smooth layer cloud (stratus). 1: heaped cloud (cumulus). */
  puff: number;
  /** Metres that one repeat of the noise picture covers. The biggest cloud shapes are about a quarter of this. */
  cellM: number;
  /** 0..1: how thick and dark the cloud is (rain cloud is near 1, thin high cloud near 0.05). */
  density: number;
  /** 0..1: cirrus-style stretching of the pattern along the wind. */
  streak: number;
  /** 0..1: how much of this layer's cloud gives rain (the thickest columns of it). */
  precip: number;
  /** Direction (radians, maths convention, east = 0) the streaks lie along. Set from the wind at the layer's height. */
  alignRad: number;
}

export const emptyLayer = (): CloudLayer => ({
  baseM: 1000, thicknessM: 500, cover: 0, puff: 0.5, cellM: 20000, density: 0.5, streak: 0, precip: 0, alignRad: 0,
});

// ---- The noise picture ----

const hash = (x: number, y: number, seed: number): number => {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Seamlessly tileable value noise with `px` cells across and `py` cells down. */
function value(u: number, v: number, px: number, py: number, seed: number): number {
  const x = u * px;
  const y = v * py;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const at = (i: number, j: number) => hash(((i % px) + px) % px, ((j % py) + py) % py, seed);
  const a = at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx;
  const b = at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx;
  return a * (1 - sy) + b * sy;
}

function fbm(u: number, v: number, px: number, py: number, seed: number, octaves: number, gain: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * value(u, v, px << o, py << o, seed + o * 13);
    norm += amp;
    amp *= gain;
  }
  return sum / norm;
}

/** Distances to the nearest and second nearest of a tile of `p` x `p` scattered points (one point per square), in squares. */
function scattered(u: number, v: number, p: number, seed: number): [number, number] {
  const x = u * p;
  const y = v * p;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  let d1 = 9;
  let d2 = 9;
  for (let j = -2; j <= 2; j++) {
    for (let i = -2; i <= 2; i++) {
      const wx = (((cx + i) % p) + p) % p;
      const wy = (((cy + j) % p) + p) % p;
      const dx = cx + i + 0.1 + 0.8 * hash(wx, wy, seed) - x;
      const dy = cy + j + 0.1 + 0.8 * hash(wx, wy, seed + 5) - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
  }
  return [d1, d2];
}

/**
 * The cloud noise: a seamless 256 x 256 picture with four channels, each moved to an even spread of values (so a threshold of 0.7 means
 * "the highest 30 % of the picture", whatever the shape of the noise). R: smooth soft patches (layer cloud). G: round heaps of different
 * sizes (cumulus). B: long streaks along x (cirrus, and the cloud streets that cumulus lines up in; the shader turns them to lie along the
 * wind). A: the walls of open cells, the honeycomb that cold air makes over a warmer sea (cloud in the walls, clear in the middle).
 * Deterministic: the same bytes every run.
 */
export function makeCloudNoise(): Uint8Array {
  const n = CLOUD_TEX_SIZE;
  const raw = [0, 1, 2, 3].map(() => new Float32Array(n * n));
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const v = j / n;
      const k = j * n + i;
      raw[0]![k] = fbm(u, v, 4, 4, 11, 5, 0.52);
      // Heaps: round lumps of two sizes, bent a little so they are not circles, with a slow swell that makes some big and some small.
      const bu = u + 0.05 * (fbm(u, v, 9, 9, 43, 3, 0.5) - 0.5);
      const bv = v + 0.05 * (fbm(u, v, 9, 9, 59, 3, 0.5) - 0.5);
      raw[1]![k] = 0.6 * (1 - scattered(bu, bv, 7, 41)[0]) + 0.22 * (1 - scattered(bu, bv, 17, 47)[0]) + 0.55 * fbm(u, v, 5, 5, 71, 3, 0.5);
      // Streaks: few cells along x, many across.
      raw[2]![k] = fbm(u, v, 2, 24, 97, 5, 0.55);
      // Cell walls: highest where two cells meet, wavy, and broken along their length by slower noise.
      const cu = u + 0.13 * (fbm(u, v, 6, 6, 137, 4, 0.5) - 0.5);
      const cv = v + 0.13 * (fbm(u, v, 6, 6, 149, 4, 0.5) - 0.5);
      const [d1, d2] = scattered(cu, cv, 5, 131);
      raw[3]![k] = -Math.min(d2 - d1, 0.7) + 0.55 * fbm(u, v, 7, 7, 151, 3, 0.5);
    }
  }
  const out = new Uint8Array(n * n * 4);
  for (let c = 0; c < 4; c++) {
    // Rank-normalise: the value written is the share of the picture that is darker than this spot.
    const order = Array.from(raw[c]!.keys()).sort((a, b) => raw[c]![a]! - raw[c]![b]!);
    for (let r = 0; r < order.length; r++) out[order[r]! * 4 + c] = Math.round((r / (order.length - 1)) * 255);
  }
  return out;
}

/** One channel of the picture at (u, v), where 1 is the full picture; bilinear and wrapping, like the graphics card's own texture reads. */
export function cloudNoiseSample(data: Uint8Array, u: number, v: number, channel: number): number {
  const n = CLOUD_TEX_SIZE;
  const x = (u - Math.floor(u)) * n - 0.5;
  const y = (v - Math.floor(v)) * n - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const at = (i: number, j: number) => data[((((j % n) + n) % n) * n + (((i % n) + n) % n)) * 4 + channel]! / 255;
  const a = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const b = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  return a * (1 - fy) + b * fy;
}

// ---- The formulas (mirrored in GLSL in src/render/cloudShader.ts: change both together) ----

/** One repeat of the picture that arranges heaped cloud (streets, open cells) covers this many times `cellM`. */
export const ORG_SCALE = 5;
/** The larger share when the arrangement and the single heaps are added: open cells take this much of the sum, streets (looser) take one minus it. */
export const ORG_SHARE = 0.6;

/** How strongly heaped cloud is arranged at all (0 for layer cloud, which has no streets or cells). */
export const organised = (puff: number): number => smoothstep(0.45, 0.7, puff);
/** Showery cumulus stands in open cells (1); dry cumulus stands in streets along the wind (0). */
export const openCells = (precip: number): number => smoothstep(0.1, 0.4, precip);

/** Puts `share * a + (1 - share) * b` back to an even spread when `a` and `b` are each evenly spread (`share` at least 0.5). */
export function evenSpread(x: number, share: number): number {
  const q = 1 - share;
  if (x < q) return (x * x) / (2 * share * q);
  if (x <= share) return (x - q / 2) / share;
  return 1 - ((1 - x) * (1 - x)) / (2 * share * q);
}

/** The noise value that decides cloud at a spot. `x`, `y` are metres east and north in the layer's own drifting frame. */
export function layerNoise(layer: CloudLayer, data: Uint8Array, x: number, y: number): number {
  const c = Math.cos(layer.alignRad);
  const s = Math.sin(layer.alignRad);
  // Along-streak and across-streak distances; the pattern is stretched along the streaks by 1 to 6 times.
  const along = (c * x + s * y) / (1 + 5 * layer.streak);
  const across = -s * x + c * y;
  const u = along / layer.cellM;
  const v = across / layer.cellM;
  const smooth = cloudNoiseSample(data, u, v, 0);
  const lumpy = cloudNoiseSample(data, u, v, 1);
  const streaky = cloudNoiseSample(data, u, v, 2);
  let base = smooth + (lumpy - smooth) * layer.puff;
  const org = organised(layer.puff);
  if (org > 0) {
    const ou = (c * x + s * y) / (layer.cellM * ORG_SCALE);
    const ov = across / (layer.cellM * ORG_SCALE);
    const streets = cloudNoiseSample(data, ou, ov, 2);
    const cells = cloudNoiseSample(data, ou, ov, 3);
    const k = openCells(layer.precip);
    const w = 1 - ORG_SHARE + (2 * ORG_SHARE - 1) * k;
    const mixed = evenSpread(w * (streets + (cells - streets) * k) + (1 - w) * base, ORG_SHARE);
    base += (mixed - base) * org;
  }
  return base + (streaky - base) * layer.streak;
}

/** The noise value above which a layer starts to have cloud: the picture is evenly spread, so the share of sky covered is close to `cover`. */
export function cloudThreshold(cover: number): number {
  return 0.89 - cover - 0.8 * Math.max(cover - 0.85, 0);
}

/** How much of the slab is filled over a column, 0..1, from the layer's noise there. */
export function cloudThickness(layer: CloudLayer, noise: number): number {
  const t = cloudThreshold(layer.cover);
  // The last factor fades a layer out as its cover goes to nothing, so a layer set to "no cloud" has none (not even the odd wisp at the very top of the noise).
  // Layer cloud fills up quickly and is then even; heaped cloud goes on growing to the very peak of the noise, so its tops differ in height
  // (until the cover is nearly solid).
  const width = 0.45 + (Math.max(1 - t, 0.45) - 0.45) * layer.puff * (1 - smoothstep(0.7, 1, layer.cover));
  return smoothstep(t, t + width, noise) * smoothstep(0, 0.05, layer.cover);
}

/** The height of the cloud top in the column as a share of the slab (0..1). */
export function cloudTop(layer: CloudLayer, th: number): number {
  const layerLike = Math.min(1, th * 3);
  // Heaped cloud has a domed top: it climbs steeply at its edges and flattens off at the crown, instead of ending in a point.
  const dome = 1 - (1 - th) * (1 - th);
  return layerLike + (dome - layerLike) * layer.puff;
}

/** Size (metres) of the lumps in a layer: about three times as wide as the layer is deep, as in real cloud, so a thin sheet has small ones. The same formula is in cloudShader.ts. */
export function lumpSpacingM(cellM: number, thicknessM: number): number {
  return Math.min(Math.max(Math.min(cellM * 0.28, thicknessM * 3.2), 1500), 5800);
}

/** Cloud density (0..1) at a height inside the slab (`y01` 0 at the base, 1 at the top) over a column of thickness `th`. */
export function cloudDensity(layer: CloudLayer, th: number, y01: number): number {
  const top = cloudTop(layer, th);
  return smoothstep(0, 0.25, th) * smoothstep(0, 0.1, y01) * (1 - smoothstep(top * 0.8, Math.max(top, 1e-4), y01));
}

/** Optical depth straight up through a column (how much it dims the sky or the sun overhead; about 1 loses two thirds of the light). */
export function cloudOpticalDepth(layer: CloudLayer, th: number): number {
  return CLOUD_SIGMA * layer.density * layer.thicknessM * smoothstep(0, 0.25, th) * Math.max(cloudTop(layer, th) * 0.85 - 0.04, 0);
}

/** A layer's column at a world position, given where the layer's pattern has drifted to. Returns thickness (0..1). */
export function layerColumn(layer: CloudLayer, data: Uint8Array, eastM: number, northM: number, driftEastM: number, driftNorthM: number): number {
  return cloudThickness(layer, layerNoise(layer, data, eastM - driftEastM, northM - driftNorthM));
}

/** Height range (metres) a column of the layer fills, or null if it has no cloud. */
export function columnSpan(layer: CloudLayer, th: number): { baseM: number; topM: number } | null {
  if (th <= 0.001) return null;
  return { baseM: layer.baseM, topM: layer.baseM + layer.thicknessM * cloudTop(layer, th) };
}

/** Share of direct sunlight left after passing through the column at an angle. `sunUp` is the sine of the sun's elevation. */
export function columnSunTransmission(layer: CloudLayer, th: number, sunUp: number): number {
  return Math.exp(-cloudOpticalDepth(layer, th) / clamp(sunUp, 0.15, 1));
}

/** Metres over the ground between two looks along a low sunray inside a layer, and the most looks a layer gets. */
const SHADOW_STEP_M = 700;
export const SHADOW_MAX_LOOKS = 16;
const SHADOW_MAX_REACH_M = SHADOW_STEP_M * SHADOW_MAX_LOOKS;

/**
 * How far over the ground a sunray travels inside a layer, metres. It is what makes a cloud's shadow long at dawn and dusk: without it the shadow is
 * the cloud seen from above, whatever the hour. Held to 0 with the sun above 17 degrees, where the stretch is no more than a cloud's own width.
 */
export function shadowReachM(thicknessM: number, sunUp: number): number {
  const up = clamp(sunUp, 0.05, 1);
  return Math.min((thicknessM * Math.sqrt(1 - up * up)) / up, SHADOW_MAX_REACH_M) * (1 - smoothstep(0.12, 0.3, up));
}

/** Number of places, evenly along that reach, whose shade is averaged. */
export const shadowLooks = (reachM: number): number => clamp(Math.ceil(reachM / SHADOW_STEP_M), 1, SHADOW_MAX_LOOKS);
