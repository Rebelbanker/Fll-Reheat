import { DETAIL_POSTS, DETAIL_STEP_M, FINE_POSTS, FINE_STEP_M } from './detail';
import { WorldGrid } from './grid';
import { TERRAIN_STEP_M } from './lod';
import { SHORE_KEEP_M, SHORE_MAX_SEA_M, type ShoreField } from './shore';

/** Minimum elevation range (m) for a tile to qualify for adaptive 20 m / 40 m mountain sub-tile meshes. */
export const MOUNTAIN_RELIEF_THRESHOLD_M = 35;

/** Ground at or below this height counts as water. */
export const WET_LEVEL = 0.05;

export interface TileMeshData {
  /** Three.js axes (x east, y up, z south), relative to the centre of the tile, so numbers stay small and precise. */
  positions: Float32Array;
  uvs: Float32Array;
  /** 1 on water vertices, 0 on land: the shader blends water vertices to the sea colour. */
  sea: Float32Array;
  /** Surface normal of the ground at each vertex, three axes (x east, y up, z south), 4 signed bytes each (x, y, z, 0), 127 = 1.0. */
  normals: Int8Array;
  indices: Uint16Array;
  /**
   * Distance-blend (geomorph) offsets of a mountain patch: how far each post must move up or down to lie on the next coarser patch
   * (twice the spacing), so the vertex shader can slide a patch into its coarser shape before it is swapped and no pop shows.
   * Absent (all zero) on the whole-tile meshes.
   */
  morph?: Float32Array;
}

/**
 * The geomorph offsets for a regular n x n grid of posts (plus its skirt copies): posts on the coarser (every second) grid stay put,
 * the others move onto the straight line or triangle diagonal between their coarser neighbours. A patch cell is cut along whichever
 * diagonal has the smaller height difference (see buildMountainSubTileMesh), so a post in the middle of a coarse cell lies on that one. `n - 1` must be even. Water posts stay.
 * Kept free of imports: the same code runs in the mesh worker (TILE_MESH_WORKER_SRC copies it).
 */
export function patchMorphOffsets(positions: Float32Array, wet: Uint8Array, n: number, perimeter: readonly number[]): Float32Array {
  const mainCount = n * n;
  const out = new Float32Array(mainCount + perimeter.length);
  const hAt = (r: number, c: number) => positions[(r * n + c) * 3 + 1]!;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (wet[i]) continue;
      const oddC = c & 1;
      const oddR = r & 1;
      if (!oddC && !oddR) continue;
      let target: number;
      if (oddC && !oddR) target = 0.5 * (hAt(r, c - 1) + hAt(r, c + 1));
      else if (!oddC && oddR) target = 0.5 * (hAt(r - 1, c) + hAt(r + 1, c));
      else {
        const nw = hAt(r - 1, c - 1), ne = hAt(r - 1, c + 1), sw = hAt(r + 1, c - 1), se = hAt(r + 1, c + 1);
        target = Math.abs(nw - se) < Math.abs(ne - sw) ? 0.5 * (nw + se) : 0.5 * (ne + sw);
      }
      out[i] = target - hAt(r, c);
    }
  }
  for (let k = 0; k < perimeter.length; k++) out[mainCount + k] = out[perimeter[k]!]!;
  return out;
}

/**
 * The land mesh of one tile at one level of detail. Level k uses every 2^k-th height post.
 * - Open water gets no triangles: the flat sea sheet underneath shows through (same rule as the old single-tile terrain).
 * - With a shoreline map (`shore`), land or sea is decided from the map at each post (so the mesh follows the real coast as closely as
 *   its spacing allows) and open-water triangles within SHORE_KEEP_M of land are kept, so the pixel shader has a surface to draw the
 *   exact water's edge, the surf and the shallows on. Without it (a tile with no sea, or an older world folder) height decides.
 * - A skirt hangs down around the tile's edge, so where two neighbouring tiles use different levels, no gap shows between them.
 * - UVs cover the photo's interior only, inset by its border pixels so neighbouring tiles blend without a seam.
 */
export function buildTileMesh(
  grid: WorldGrid, tx: number, ty: number, level: number, height: (x: number, y: number) => number, shore: ShoreField | null = null,
): TileMeshData {
  const stride = TERRAIN_STEP_M[level]! / grid.postM;
  const cells = (grid.posts - 1) / stride;
  const n = cells + 1;
  const stepM = grid.tileM / cells;
  const west = grid.west(tx);
  const north = grid.north(ty);
  const cx = grid.centreX(tx);
  const cy = grid.centreY(ty);
  const { imgPx, imgBorder } = grid.index;
  const photo = imgPx + 2 * imgBorder;

  const mainCount = n * n;
  const perimeter: number[] = [];
  for (let c = 0; c < n; c++) perimeter.push(c); // north edge, west to east
  for (let r = 1; r < n; r++) perimeter.push(r * n + n - 1); // east edge, north to south
  for (let c = n - 2; c >= 0; c--) perimeter.push((n - 1) * n + c); // south edge, east to west
  for (let r = n - 2; r >= 1; r--) perimeter.push(r * n); // west edge, south to north
  const total = mainCount + perimeter.length;

  const positions = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const sea = new Float32Array(total);
  const wet = new Uint8Array(total);
  const sdv = shore ? new Float32Array(total) : null;
  const normals = new Int8Array(total * 4);

  for (let r = 0; r < n; r++) {
    const y = north - r * stepM;
    for (let c = 0; c < n; c++) {
      const x = west + c * stepM;
      const i = r * n + c;
      const h = height(x, y);
      let isWet: boolean;
      if (shore) {
        const d = shore.distanceAt(c * stepM, r * stepM);
        sdv![i] = d;
        isWet = d > 0;
      } else {
        isWet = h <= WET_LEVEL;
      }
      wet[i] = isWet ? 1 : 0;
      sea[i] = isWet ? 1 : 0;
      positions[i * 3] = x - cx;
      positions[i * 3 + 1] = isWet ? 0 : Math.max(h, 0);
      positions[i * 3 + 2] = -(y - cy);
      uvs[i * 2] = (imgBorder + (imgPx * (x - west)) / grid.tileM) / photo;
      uvs[i * 2 + 1] = 1 - (imgBorder + (imgPx * (north - y)) / grid.tileM) / photo;
    }
  }

  // Ground normals from height differences one post either side (over the tile edge too, so neighbouring tiles agree on the edge).
  const ground = (x: number, y: number) => Math.max(height(x, y), 0);
  const put = (i: number, nx: number, ny: number, nz: number) => {
    const len = Math.hypot(nx, ny, nz) || 1;
    normals[i * 4] = Math.round((nx / len) * 127);
    normals[i * 4 + 1] = Math.round((ny / len) * 127);
    normals[i * 4 + 2] = Math.round((nz / len) * 127);
  };
  for (let r = 0; r < n; r++) {
    const y = north - r * stepM;
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (wet[i]) {
        put(i, 0, 1, 0);
        continue;
      }
      const x = west + c * stepM;
      const hw = c > 0 && !wet[i - 1] ? positions[(i - 1) * 3 + 1]! : ground(x - stepM, y);
      const he = c < n - 1 && !wet[i + 1] ? positions[(i + 1) * 3 + 1]! : ground(x + stepM, y);
      const hn = r > 0 && !wet[i - n] ? positions[(i - n) * 3 + 1]! : ground(x, y + stepM);
      const hs = r < n - 1 && !wet[i + n] ? positions[(i + n) * 3 + 1]! : ground(x, y - stepM);
      // Slope east and north; the normal leans away from rising ground. Three axes: z is south, so north is -z.
      put(i, -(he - hw) / (2 * stepM), 1, (hn - hs) / (2 * stepM));
    }
  }

  const depth = 10 + 0.45 * stepM;
  for (let k = 0; k < perimeter.length; k++) {
    const from = perimeter[k]!;
    const to = mainCount + k;
    positions[to * 3] = positions[from * 3]!;
    positions[to * 3 + 1] = (wet[from] ? 0 : positions[from * 3 + 1]!) - (wet[from] ? 1 : depth);
    positions[to * 3 + 2] = positions[from * 3 + 2]!;
    uvs[to * 2] = uvs[from * 2]!;
    uvs[to * 2 + 1] = uvs[from * 2 + 1]!;
    sea[to] = sea[from]!;
    wet[to] = wet[from]!;
    normals.copyWithin(to * 4, from * 4, from * 4 + 4);
    if (sdv) sdv[to] = sdv[from]!;
  }

  // A typed array filled in place: a sharp tile has 80,000 triangles, and growing a plain array to hold them costs a visible hitch.
  const index = new Uint16Array(cells * cells * 6 + perimeter.length * 6);
  let used = 0;
  // The map stops counting at SHORE_MAX_SEA_M offshore, so the cut-off must sit below that or no water triangle would ever be dropped.
  const keepNear = Math.min(SHORE_KEEP_M + 1.5 * stepM, SHORE_MAX_SEA_M - 5);
  const tri = (p: number, q: number, s: number) => {
    if (wet[p] && wet[q] && wet[s]) {
      // Open water: the sea sheet shows through. Near a coast the triangle stays, to carry the shore effects.
      if (!sdv || (sdv[p]! > keepNear && sdv[q]! > keepNear && sdv[s]! > keepNear)) return;
    }
    index[used++] = p;
    index[used++] = q;
    index[used++] = s;
  };
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      const b = a + 1;
      const d = a + n;
      const e = d + 1;
      // Counter-clockwise seen from above (rows run north to south, so north is -z in three).
      tri(a, d, b);
      tri(b, d, e);
    }
  }
  // Skirt: the perimeter runs clockwise seen from above, so (P, Q, P') and (Q, Q', P') face outwards.
  for (let k = 0; k < perimeter.length; k++) {
    const k2 = (k + 1) % perimeter.length;
    const p = perimeter[k]!;
    const q = perimeter[k2]!;
    if (wet[p] && wet[q]) continue;
    const pLow = mainCount + k;
    const qLow = mainCount + k2;
    tri(p, q, pLow);
    tri(q, qLow, pLow);
  }

  return { positions, uvs, sea, normals, indices: index.slice(0, used) };
}

/**
 * Height of the sharpest (level 0) terrain mesh at a point, in metres, given the ground height function the mesh was built from.
 * The mesh is flat triangles between height posts, so between posts it differs a little from the smooth ground height; things that
 * must sit exactly on the drawn surface (road ribbons, trees) use this. Each cell is cut along the diagonal from its north-east
 * post to its south-west post, the same way buildTileMesh cuts it. Water posts count as 0, as in the mesh.
 */
export function meshHeightAt(grid: WorldGrid, height: (x: number, y: number) => number, x: number, y: number): number {
  const post = grid.postM;
  const i = Math.floor((x - grid.x0) / post);
  const j = Math.floor((grid.y1 - y) / post);
  const west = grid.x0 + i * post;
  const north = grid.y1 - j * post;
  const fx = (x - west) / post; // east of the cell's north-west post, 0..1
  const fy = (north - y) / post; // south of it, 0..1
  const at = (px: number, py: number) => Math.max(height(px, py), 0);
  const nw = at(west, north);
  if (fx + fy <= 1) {
    return nw + (at(west + post, north) - nw) * fx + (at(west, north - post) - nw) * fy;
  }
  const se = at(west + post, north - post);
  return se + (at(west, north - post) - se) * (1 - fx) + (at(west + post, north) - se) * (1 - fy);
}

/** The height grid a mountain patch is cut from: the 20 m detail tile (default) or the 10 m near pack. */
export interface SourceGrid {
  posts: number;
  stepM: number;
}
export const DETAIL_GRID: SourceGrid = { posts: DETAIL_POSTS, stepM: DETAIL_STEP_M };
export const FINE_GRID: SourceGrid = { posts: FINE_POSTS, stepM: FINE_STEP_M };

const smooth01 = (a: number, b: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * The heights a close-up patch is drawn at, post by post: the fine heights on slopes, easing into the simulation's own 64 m ground on flat lowlands, along
 * coasts and at the tile's rim. Everything that must stand on the drawn ground asks this too.
 */
export function finePostBlend(
  grid: WorldGrid,
  tx: number,
  ty: number,
  h20: Float32Array,
  baseHeight: (x: number, y: number) => number,
  shore: ShoreField | null,
  src: SourceGrid,
): (gi: number, gj: number) => { h: number; sd: number; isWet: boolean } {
  const DETAIL_POSTS = src.posts;
  const DETAIL_STEP_M = src.stepM;
  const west = grid.west(tx);
  const north = grid.north(ty);
  const tileM = grid.tileM;
  const last = DETAIL_POSTS - 1;
  const localSlope20 = (gi: number, gj: number): number => {
    const iw = gi > 0 ? gi - 1 : gi;
    const ie = gi < last ? gi + 1 : gi;
    const jn = gj > 0 ? gj - 1 : gj;
    const js = gj < last ? gj + 1 : gj;
    const dx = (h20[gj * DETAIL_POSTS + ie]! - h20[gj * DETAIL_POSTS + iw]!) / ((ie - iw) * DETAIL_STEP_M);
    const dz = (h20[js * DETAIL_POSTS + gi]! - h20[jn * DETAIL_POSTS + gi]!) / ((js - jn) * DETAIL_STEP_M);
    return Math.hypot(dx, dz);
  };
  return (gi, gj) => {
    const localX = gi * DETAIL_STEP_M;
    const localY = gj * DETAIL_STEP_M;
    const x = west + localX;
    const y = north - localY;
    const hBase = Math.max(baseHeight(x, y), 0);
    const sd = shore ? shore.distanceAt(localX, localY) : -1000;
    const isWet = shore ? sd > 0 : baseHeight(x, y) <= WET_LEVEL;
    if (isWet) return { h: 0, sd, isWet: true };
    const hRaw = Math.max(h20[gj * DETAIL_POSTS + gi]!, 0);
    const edgeDistM = Math.min(localX, tileM - localX, localY, tileM - localY);
    const rimFade = smooth01(0, 128, edgeDistM);
    // Use peak slope within +/-1 post (20 m) so razor ridge apex posts retain full sharp elevation
    let maxS = localSlope20(gi, gj);
    if (gi > 0) maxS = Math.max(maxS, localSlope20(gi - 1, gj));
    if (gi < last) maxS = Math.max(maxS, localSlope20(gi + 1, gj));
    if (gj > 0) maxS = Math.max(maxS, localSlope20(gi, gj - 1));
    if (gj < last) maxS = Math.max(maxS, localSlope20(gi, gj + 1));
    const slopeFade = smooth01(0.06, 0.22, maxS);
    const altFade = smooth01(10, 28, hBase);
    const shoreFade = shore ? smooth01(4, 28, -sd) : 1;
    const k = rimFade * slopeFade * altFade * shoreFade;
    return { h: hBase + (hRaw - hBase) * k, sd, isWet: false };
  };
}

/**
 * Adaptive high-resolution mountain sub-tile mesh: one of `subGrid` x `subGrid` patches of the tile, sampling every `stride20`-th 20 m post
 * (the distance-based patches use `subGrid` = 4, i.e. 3.2 km patches, at 20, 40 or 80 m; `subGrid` = 2 with `stride20` = 2 is the older 40 m quadrant).
 * Blends smoothly from exact 64 m sim heights along flat lowlands, coasts, and outer tile rims into real 20 m IslandsDEM peaks and gullies
 * so mountains gain 4x finer 3D silhouettes with zero tile-border cracks or floating runways/buildings.
 */
export function buildMountainSubTileMesh(
  grid: WorldGrid,
  tx: number,
  ty: number,
  h20: Float32Array,
  subGrid: 2 | 4 | 8,
  qx: number,
  qy: number,
  stride20: 1 | 2 | 4,
  baseHeight: (x: number, y: number) => number,
  shore: ShoreField | null = null,
  src: SourceGrid = DETAIL_GRID,
): TileMeshData {
  const DETAIL_POSTS = src.posts;
  const DETAIL_STEP_M = src.stepM;
  const expected = DETAIL_POSTS * DETAIL_POSTS;
  if (h20.length !== expected) {
    throw new Error(`Mountain sub-tile detail array size mismatch: expected ${expected}, got ${h20.length}`);
  }
  const detailCells = DETAIL_POSTS - 1; // 640 (20 m) or 1280 (10 m)
  const cells = detailCells / (subGrid * stride20); // at most 160: 161^2 + 640 = 26,561 < 65,535 Uint16 limit
  const n = cells + 1;
  const stepM = DETAIL_STEP_M * stride20;
  const gStep = detailCells / subGrid;
  const i0 = qx * gStep;
  const j0 = qy * gStep;

  const west = grid.west(tx);
  const north = grid.north(ty);
  const cx = grid.centreX(tx);
  const cy = grid.centreY(ty);
  const tileM = grid.tileM;
  const { imgPx, imgBorder } = grid.index;
  const photo = imgPx + 2 * imgBorder;

  const mainCount = n * n;
  const perimeter: number[] = [];
  for (let c = 0; c < n; c++) perimeter.push(c);
  for (let r = 1; r < n; r++) perimeter.push(r * n + n - 1);
  for (let c = n - 2; c >= 0; c--) perimeter.push((n - 1) * n + c);
  for (let r = n - 2; r >= 1; r--) perimeter.push(r * n);
  const total = mainCount + perimeter.length;

  const positions = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const sea = new Float32Array(total);
  const wet = new Uint8Array(total);
  const sdv = shore ? new Float32Array(total) : null;
  const normals = new Int8Array(total * 4);

  const last = DETAIL_POSTS - 1;
  const blendedHeightAt = finePostBlend(grid, tx, ty, h20, baseHeight, shore, src);

  for (let r = 0; r < n; r++) {
    const gj = j0 + r * stride20;
    const localY = gj * DETAIL_STEP_M;
    const y = north - localY;
    for (let c = 0; c < n; c++) {
      const gi = i0 + c * stride20;
      const localX = gi * DETAIL_STEP_M;
      const x = west + localX;
      const i = r * n + c;
      const sample = blendedHeightAt(gi, gj);
      if (sdv) sdv[i] = sample.sd;
      wet[i] = sample.isWet ? 1 : 0;
      sea[i] = sample.isWet ? 1 : 0;
      positions[i * 3] = x - cx;
      positions[i * 3 + 1] = sample.h;
      positions[i * 3 + 2] = -(y - cy);
      uvs[i * 2] = (imgBorder + (imgPx * localX) / tileM) / photo;
      uvs[i * 2 + 1] = 1 - (imgBorder + (imgPx * localY) / tileM) / photo;
    }
  }

  const put = (i: number, nx: number, ny: number, nz: number) => {
    const len = Math.hypot(nx, ny, nz) || 1;
    normals[i * 4] = Math.round((nx / len) * 127);
    normals[i * 4 + 1] = Math.round((ny / len) * 127);
    normals[i * 4 + 2] = Math.round((nz / len) * 127);
  };
  for (let r = 0; r < n; r++) {
    const gj = j0 + r * stride20;
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (wet[i]) {
        put(i, 0, 1, 0);
        continue;
      }
      const gi = i0 + c * stride20;
      const hw = c > 0 && !wet[i - 1] ? positions[(i - 1) * 3 + 1]! : blendedHeightAt(Math.max(0, gi - stride20), gj).h;
      const he = c < n - 1 && !wet[i + 1] ? positions[(i + 1) * 3 + 1]! : blendedHeightAt(Math.min(last, gi + stride20), gj).h;
      const hn = r > 0 && !wet[i - n] ? positions[(i - n) * 3 + 1]! : blendedHeightAt(gi, Math.max(0, gj - stride20)).h;
      const hs = r < n - 1 && !wet[i + n] ? positions[(i + n) * 3 + 1]! : blendedHeightAt(gi, Math.min(last, gj + stride20)).h;
      put(i, -(he - hw) / (2 * stepM), 1, (hn - hs) / (2 * stepM));
    }
  }

  const depth = 10 + 0.45 * stepM;
  for (let k = 0; k < perimeter.length; k++) {
    const from = perimeter[k]!;
    const to = mainCount + k;
    positions[to * 3] = positions[from * 3]!;
    positions[to * 3 + 1] = (wet[from] ? 0 : positions[from * 3 + 1]!) - (wet[from] ? 1 : depth);
    positions[to * 3 + 2] = positions[from * 3 + 2]!;
    uvs[to * 2] = uvs[from * 2]!;
    uvs[to * 2 + 1] = uvs[from * 2 + 1]!;
    sea[to] = sea[from]!;
    wet[to] = wet[from]!;
    normals.copyWithin(to * 4, from * 4, from * 4 + 4);
    if (sdv) sdv[to] = sdv[from]!;
  }

  const index = new Uint16Array(cells * cells * 6 + perimeter.length * 6);
  let used = 0;
  const keepNear = Math.min(SHORE_KEEP_M + 1.5 * stepM, SHORE_MAX_SEA_M - 5);
  const tri = (p: number, q: number, s: number) => {
    if (wet[p] && wet[q] && wet[s]) {
      if (!sdv || (sdv[p]! > keepNear && sdv[q]! > keepNear && sdv[s]! > keepNear)) return;
    }
    index[used++] = p;
    index[used++] = q;
    index[used++] = s;
  };
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      const b = a + 1;
      const d = a + n;
      const e = d + 1;
      // Cut along the diagonal that follows the slope (the one with the smaller drop). One fixed diagonal turned every cliff and
      // gully running the other way into a row of saw teeth.
      if (Math.abs(positions[a * 3 + 1]! - positions[e * 3 + 1]!) < Math.abs(positions[b * 3 + 1]! - positions[d * 3 + 1]!)) {
        tri(a, d, e);
        tri(a, e, b);
      } else {
        tri(a, d, b);
        tri(b, d, e);
      }
    }
  }
  for (let k = 0; k < perimeter.length; k++) {
    const k2 = (k + 1) % perimeter.length;
    const p = perimeter[k]!;
    const q = perimeter[k2]!;
    if (wet[p] && wet[q]) continue;
    tri(p, q, mainCount + k);
    tri(q, mainCount + k2, mainCount + k);
  }
  return { positions, uvs, sea, normals, indices: index.slice(0, used), morph: patchMorphOffsets(positions, wet, n, perimeter) };
}
