// Cinematic Build C2: the 20 m terrain detail layer (world/d/, made by tools/world/build_detail.py).
//
// Each land tile has a second height file with 641 x 641 posts 20 m apart (the 64 m tiles in world/h/ stay as they are: the sim,
// the mesh and everything that sits on the ground keep using those). The renderer turns the 20 m heights into a small texture of
// surface normals and hollowness, so the lighting, slopes, cliffs and snow line follow ridges and gullies far finer than the mesh.
// Nothing here moves a vertex, so the drawn ground and the ground the sim flies over stay the same.

import { decodeHeights } from './heights';
import type { WorldIndex } from './grid';

/** Spacing of the detail posts, metres. */
export const DETAIL_STEP_M = 20;
/** Posts along each side of a detail tile (12.8 km / 20 m, plus the shared far edge). */
export const DETAIL_POSTS = 641;
/** Curvature (metres of height per square metre, the Laplacian) that maps to the end of the 0..255 range. */
export const DETAIL_CURV_RANGE = 0.02;

/** Build C2b: the 10 m near pack (world/d10/, build_detail.py --step 10): spacing and posts per side. Only the near mesh uses it. */
export const FINE_STEP_M = 10;
export const FINE_POSTS = 1281;

/** Unpacks a 10 m height file (world/d10/) to metres, rows north first, columns west first. */
export function decodeFineHeights(bytes: Uint8Array, index: WorldIndex): Promise<Float32Array> {
  return decodeHeights(bytes, FINE_POSTS, FINE_POSTS, index);
}

/** Unpacks a detail height file to metres, rows north first, columns west first. */
export function decodeDetailHeights(bytes: Uint8Array, index: WorldIndex): Promise<Float32Array> {
  return decodeHeights(bytes, DETAIL_POSTS, DETAIL_POSTS, index);
}

/**
 * The texture the terrain shader reads, RGBA bytes, one texel per post, rows north first:
 *   R, G: the surface normal's east (x) and south (z) parts, mapped -1..1 -> 0..255 (the up part is rebuilt in the shader)
 *   B:    hollowness, 128 = flat or an even slope, above = a hollow or gully (water and shade collect), below = a ridge or knoll
 *   A:    255
 * Game axes: x east, y up, z south.
 */
export function detailNormalMap(h: Float32Array, posts = DETAIL_POSTS, stepM = DETAIL_STEP_M): Uint8Array {
  if (h.length !== posts * posts) throw new Error(`A detail height tile is the wrong size: expected ${posts * posts} posts, got ${h.length}.`);
  const out = new Uint8Array(posts * posts * 4);
  const invS2 = 1 / (stepM * stepM);
  const last = posts - 1;
  for (let j = 0; j < posts; j++) {
    const jn = j > 0 ? j - 1 : j;
    const js = j < last ? j + 1 : j;
    const dzScale = 1 / ((js - jn) * stepM);
    for (let i = 0; i < posts; i++) {
      const iw = i > 0 ? i - 1 : i;
      const ie = i < last ? i + 1 : i;
      const c = h[j * posts + i]!;
      const e = h[j * posts + ie]!;
      const w = h[j * posts + iw]!;
      const n = h[jn * posts + i]!;
      const s = h[js * posts + i]!;
      // Height rises to the east by dhdx and to the south by dhdz; the normal leans the other way.
      const dhdx = (e - w) / ((ie - iw) * stepM);
      const dhdz = (s - n) * dzScale;
      const len = Math.hypot(dhdx, 1, dhdz);
      const nx = -dhdx / len;
      const nz = -dhdz / len;
      // Laplacian of the height (at the rim the missing neighbour is the post itself, which is close enough for shading).
      const lap = (e + w + n + s - 4 * c) * invS2;
      const o = (j * posts + i) * 4;
      out[o] = Math.round(Math.min(Math.max(nx * 0.5 + 0.5, 0), 1) * 255);
      out[o + 1] = Math.round(Math.min(Math.max(nz * 0.5 + 0.5, 0), 1) * 255);
      out[o + 2] = Math.round(Math.min(Math.max(128 + (lap / DETAIL_CURV_RANGE) * 127, 0), 255));
      out[o + 3] = 255;
    }
  }
  return out;
}

const _f32View = new Float32Array(1);
const _u32View = new Uint32Array(_f32View.buffer);

/** Convert IEEE-754 float32 into IEEE-754 binary16 uint16 (pure math, safe for Web Workers and Node tests). */
export function floatToHalf(val: number): number {
  _f32View[0] = val;
  const x = _u32View[0]!;
  const sign = (x >>> 16) & 0x8000;
  let mant = x & 0x007fffff;
  const exp = (x >>> 23) & 0xff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x0200 : 0);
  const newExp = exp - 127 + 15;
  if (newExp >= 31) return sign | 0x7c00;
  if (newExp <= 0) {
    if (newExp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - newExp);
    return sign | ((mant + 0x1000) >>> 13);
  }
  return (sign | (newExp << 10)) + ((mant + 0x1000) >>> 13);
}

/**
 * Deterministic geomorphology & D8 steepest-descent hydraulic erosion field (`[-1, +1]` per post):
 *   - Negative values mark exposed convex volcanic ridges / arêtes (snow sheds, basalt ribs expose)
 *   - Positive values mark incised hydraulic gullies, cirques & alluvial scree chutes (shade & snow pool)
 */
export function computeErosionField(h: Float32Array, posts = DETAIL_POSTS, stepM = DETAIL_STEP_M): Float32Array {
  const n = posts * posts;
  if (h.length !== n) throw new Error(`A detail height tile is the wrong size: expected ${n} posts, got ${h.length}.`);
  const out = new Float32Array(n);
  const last = posts - 1;

  // 1. O(N) counting-sort D8 flow accumulation from highest peak down to sea level
  const BINS = 4096;
  const counts = new Int32Array(BINS);
  for (let k = 0; k < n; k++) {
    const b = Math.max(0, Math.min(BINS - 1, Math.floor((h[k]! + 10) * 1.6)));
    counts[b]!++;
  }
  const offsets = new Int32Array(BINS);
  for (let b = 1; b < BINS; b++) offsets[b] = offsets[b - 1]! + counts[b - 1]!;
  const order = new Int32Array(n);
  const cursor = offsets.slice();
  for (let k = 0; k < n; k++) {
    const b = Math.max(0, Math.min(BINS - 1, Math.floor((h[k]! + 10) * 1.6)));
    const idx = cursor[b]!;
    cursor[b] = idx + 1;
    order[idx] = k;
  }

  const flow = new Float32Array(n);
  flow.fill(1);
  const invDiag = 1 / Math.SQRT2;
  for (let idx = n - 1; idx >= 0; idx--) {
    const k = order[idx]!;
    const hc = h[k]!;
    if (hc <= 0.05) continue;
    const j = Math.floor(k / posts);
    const i = k - j * posts;
    let bestK = -1;
    let bestDrop = 0;
    const j0 = j > 0 ? j - 1 : j;
    const j1 = j < last ? j + 1 : j;
    const i0 = i > 0 ? i - 1 : i;
    const i1 = i < last ? i + 1 : i;
    for (let nj = j0; nj <= j1; nj++) {
      for (let ni = i0; ni <= i1; ni++) {
        if (nj === j && ni === i) continue;
        const nk = nj * posts + ni;
        const distScale = nj !== j && ni !== i ? invDiag : 1;
        const drop = (hc - h[nk]!) * distScale;
        if (drop > bestDrop) {
          bestDrop = drop;
          bestK = nk;
        }
      }
    }
    if (bestK >= 0) flow[bestK] = flow[bestK]! + flow[k]!;
  }

  // 2. Fuse multi-scale Laplacian curvature (20 m, 60 m, 140 m) with hydraulic drainage incision & talus toes
  const inv1 = 1 / (stepM * stepM);
  const inv3 = 1 / (3 * stepM * (3 * stepM));
  const inv7 = 1 / (7 * stepM * (7 * stepM));
  for (let j = 0; j < posts; j++) {
    const jn1 = j > 0 ? j - 1 : j;
    const js1 = j < last ? j + 1 : j;
    const jn3 = Math.max(0, j - 3);
    const js3 = Math.min(last, j + 3);
    const jn7 = Math.max(0, j - 7);
    const js7 = Math.min(last, j + 7);
    const dzScale = 1 / ((js1 - jn1) * stepM);
    for (let i = 0; i < posts; i++) {
      const k = j * posts + i;
      const c = h[k]!;
      const iw1 = i > 0 ? i - 1 : i;
      const ie1 = i < last ? i + 1 : i;
      const iw3 = Math.max(0, i - 3);
      const ie3 = Math.min(last, i + 3);
      const iw7 = Math.max(0, i - 7);
      const ie7 = Math.min(last, i + 7);

      const dhdx = (h[j * posts + ie1]! - h[j * posts + iw1]!) / ((ie1 - iw1) * stepM);
      const dhdz = (h[js1 * posts + i]! - h[jn1 * posts + i]!) * dzScale;
      const slope = Math.hypot(dhdx, dhdz);

      const lap1 = (h[j * posts + ie1]! + h[j * posts + iw1]! + h[jn1 * posts + i]! + h[js1 * posts + i]! - 4 * c) * inv1;
      const lap3 = (h[j * posts + ie3]! + h[j * posts + iw3]! + h[jn3 * posts + i]! + h[js3 * posts + i]! - 4 * c) * inv3;
      const lap7 = (h[j * posts + ie7]! + h[j * posts + iw7]! + h[jn7 * posts + i]! + h[js7 * posts + i]! - 4 * c) * inv7;

      const curv = (lap1 * 0.50 + lap3 * 2.2 * 0.32 + lap7 * 4.5 * 0.18) / DETAIL_CURV_RANGE;
      const slopeMask = Math.max(0, Math.min(1, (slope - 0.05) / 0.16));
      const flowNorm = Math.min(1, Math.log1p(Math.max(0, flow[k]! - 1)) / 5.2);
      const gullyIncision = flowNorm * slopeMask * 0.62;
      const talusCone = flowNorm * Math.max(0, Math.min(1, (slope - 0.10) / 0.18)) * (1 - Math.max(0, Math.min(1, (slope - 0.32) / 0.25))) * 0.28;
      const combined = curv * 0.85 + gullyIncision + talusCone;
      out[k] = Math.max(-1, Math.min(1, combined));
    }
  }
  return out;
}

/**
 * Pack real 20 m detail data into `RGBA16F` (`HalfFloatType`, `NearestFilter`, 0 WebGPU samplers):
 *   R: nx (-1..1), G: nz (-1..1), B: erosionIndex (-1 ridge .. +1 hydraulic gully/talus), A: heightM (metres >= 0).
 */
export function buildDetailReliefHalf(h: Float32Array, posts = DETAIL_POSTS, stepM = DETAIL_STEP_M): Uint16Array {
  const n = posts * posts;
  if (h.length !== n) throw new Error(`A detail height tile is the wrong size: expected ${n} posts, got ${h.length}.`);
  const erosion = computeErosionField(h, posts, stepM);
  const out = new Uint16Array(n * 4);
  const last = posts - 1;
  for (let j = 0; j < posts; j++) {
    const jn = j > 0 ? j - 1 : j;
    const js = j < last ? j + 1 : j;
    const dzScale = 1 / ((js - jn) * stepM);
    for (let i = 0; i < posts; i++) {
      const iw = i > 0 ? i - 1 : i;
      const ie = i < last ? i + 1 : i;
      const k = j * posts + i;
      const dhdx = (h[j * posts + ie]! - h[j * posts + iw]!) / ((ie - iw) * stepM);
      const dhdz = (h[js * posts + i]! - h[jn * posts + i]!) * dzScale;
      const len = Math.hypot(dhdx, 1, dhdz);
      const o = k * 4;
      out[o] = floatToHalf(-dhdx / len);
      out[o + 1] = floatToHalf(-dhdz / len);
      out[o + 2] = floatToHalf(erosion[k]!);
      out[o + 3] = floatToHalf(Math.max(0, h[k]!));
    }
  }
  return out;
}
