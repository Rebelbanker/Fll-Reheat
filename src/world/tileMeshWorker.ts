import { DETAIL_POSTS, DETAIL_STEP_M } from './detail';
import type { WorldGrid } from './grid';
import { TERRAIN_STEP_M } from './lod';
import { SHORE_KEEP_M, SHORE_MAX_SEA_M, SHORE_OFFSET, SHORE_POSTS, SHORE_POST_M, type ShoreField } from './shore';
import { DETAIL_GRID, WET_LEVEL, buildMountainSubTileMesh, buildTileMesh, patchMorphOffsets, type SourceGrid, type TileMeshData } from './tileMesh';

/**
 * Samples `(n + 2) × (n + 2)` ground heights for a regular terrain tile (`r, c ∈ [-1..n]`)
 * so border normal finite differences in a Web Worker match `buildTileMesh` to the exact post.
 */
export function sampleTileHeightGrid(
  grid: WorldGrid,
  tx: number,
  ty: number,
  level: number,
  height: (x: number, y: number) => number,
): Float32Array {
  const stride = TERRAIN_STEP_M[level]! / grid.postM;
  const cells = (grid.posts - 1) / stride;
  const n = cells + 1;
  const stepM = grid.tileM / cells;
  const west = grid.west(tx);
  const north = grid.north(ty);
  const rowW = n + 2;
  const out = new Float32Array(rowW * rowW);
  for (let r = -1; r <= n; r++) {
    const y = north - r * stepM;
    const base = (r + 1) * rowW;
    for (let c = -1; c <= n; c++) {
      out[base + c + 1] = height(west + c * stepM, y);
    }
  }
  return out;
}

/**
 * Samples the `(n + 2) × (n + 2)` base `sim.groundHeight` grid and compact `h20` slice for a
 * mountain sub-tile quadrant (`subGrid` = 2 or 4, `stride20` = 1 or 2) with exact boundary halo.
 */
export function sampleSubTileInputs(
  grid: WorldGrid,
  tx: number,
  ty: number,
  h20: Float32Array,
  subGrid: 2 | 4 | 8,
  qx: number,
  qy: number,
  stride20: 1 | 2 | 4,
  baseHeight: (x: number, y: number) => number,
  src: SourceGrid = DETAIL_GRID,
): {
  baseH: Float32Array;
  h20Slice: Float32Array;
  giMin: number;
  gjMin: number;
  sliceW: number;
} {
  const DETAIL_POSTS = src.posts;
  const DETAIL_STEP_M = src.stepM;
  const detailCells = DETAIL_POSTS - 1;
  const cells = detailCells / (subGrid * stride20);
  const n = cells + 1;
  const gStep = detailCells / subGrid;
  const i0 = qx * gStep;
  const j0 = qy * gStep;
  const last = DETAIL_POSTS - 1;
  const west = grid.west(tx);
  const north = grid.north(ty);
  const rowW = n + 2;
  const baseH = new Float32Array(rowW * rowW);

  for (let r = -1; r <= n; r++) {
    const rawGj = j0 + r * stride20;
    const gj = Math.max(0, Math.min(last, rawGj));
    const y = north - gj * DETAIL_STEP_M;
    const base = (r + 1) * rowW;
    for (let c = -1; c <= n; c++) {
      const rawGi = i0 + c * stride20;
      const gi = Math.max(0, Math.min(last, rawGi));
      const x = west + gi * DETAIL_STEP_M;
      baseH[base + c + 1] = baseHeight(x, y);
    }
  }

  // Slope kernel at any sampled post accesses +/-2 posts around [i0 - stride20 .. i0 + (n-1)*stride20 + stride20].
  const giMin = Math.max(0, i0 - stride20 - 2);
  const giMax = Math.min(last, i0 + (n - 1) * stride20 + stride20 + 2);
  const gjMin = Math.max(0, j0 - stride20 - 2);
  const gjMax = Math.min(last, j0 + (n - 1) * stride20 + stride20 + 2);
  const sliceW = giMax - giMin + 1;
  const sliceH = gjMax - gjMin + 1;
  const h20Slice = new Float32Array(sliceW * sliceH);
  for (let row = 0; row < sliceH; row++) {
    const srcOff = (gjMin + row) * DETAIL_POSTS + giMin;
    h20Slice.set(h20.subarray(srcOff, srcOff + sliceW), row * sliceW);
  }

  return { baseH, h20Slice, giMin, gjMin, sliceW };
}

// The worker gets the geomorph helper's own code (plain arithmetic, no imports), so the two can never drift apart.
const PATCH_MORPH_SRC = patchMorphOffsets.toString();

export const TILE_MESH_WORKER_SRC = `
const DETAIL_POSTS_20 = ${DETAIL_POSTS};
const DETAIL_STEP_M_20 = ${DETAIL_STEP_M};
const SHORE_POSTS = ${SHORE_POSTS};
const SHORE_POST_M = ${SHORE_POST_M};
const SHORE_OFFSET = ${SHORE_OFFSET};
const SHORE_KEEP_M = ${SHORE_KEEP_M};
const SHORE_MAX_SEA_M = ${SHORE_MAX_SEA_M};
const WET_LEVEL = ${WET_LEVEL};

function shoreDistAt(b, xFromWest, yFromNorth) {
  const last = SHORE_POSTS - 1;
  const fx = Math.min(Math.max(xFromWest / SHORE_POST_M, 0), last);
  const fy = Math.min(Math.max(yFromNorth / SHORE_POST_M, 0), last);
  const c0 = Math.min(Math.floor(fx), last - 1);
  const r0 = Math.min(Math.floor(fy), last - 1);
  const tx = fx - c0;
  const ty = fy - r0;
  const i = r0 * SHORE_POSTS + c0;
  const top = b[i] * (1 - tx) + b[i + 1] * tx;
  const bottom = b[i + SHORE_POSTS] * (1 - tx) + b[i + SHORE_POSTS + 1] * tx;
  return top * (1 - ty) + bottom * ty - SHORE_OFFSET;
}

function smooth01(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function buildTile(d) {
  const { n, stepM, tileM, west, north, cx, cy, imgPx, imgBorder, heights, shoreBytes } = d;
  const cells = n - 1;
  const photo = imgPx + 2 * imgBorder;
  const rowW = n + 2;
  const mainCount = n * n;
  const perimeter = [];
  for (let c = 0; c < n; c++) perimeter.push(c);
  for (let r = 1; r < n; r++) perimeter.push(r * n + n - 1);
  for (let c = n - 2; c >= 0; c--) perimeter.push((n - 1) * n + c);
  for (let r = n - 2; r >= 1; r--) perimeter.push(r * n);
  const total = mainCount + perimeter.length;

  const positions = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const sea = new Float32Array(total);
  const wet = new Uint8Array(total);
  const sdv = shoreBytes ? new Float32Array(total) : null;
  const normals = new Int8Array(total * 4);

  const hAt = (r, c) => heights[(r + 1) * rowW + (c + 1)];
  for (let r = 0; r < n; r++) {
    const y = north - r * stepM;
    for (let c = 0; c < n; c++) {
      const x = west + c * stepM;
      const i = r * n + c;
      const h = hAt(r, c);
      let isWet;
      if (shoreBytes) {
        const dist = shoreDistAt(shoreBytes, c * stepM, r * stepM);
        sdv[i] = dist;
        isWet = dist > 0;
      } else {
        isWet = h <= WET_LEVEL;
      }
      wet[i] = isWet ? 1 : 0;
      sea[i] = isWet ? 1 : 0;
      positions[i * 3] = x - cx;
      positions[i * 3 + 1] = isWet ? 0 : Math.max(h, 0);
      positions[i * 3 + 2] = -(y - cy);
      uvs[i * 2] = (imgBorder + (imgPx * (x - west)) / tileM) / photo;
      uvs[i * 2 + 1] = 1 - (imgBorder + (imgPx * (north - y)) / tileM) / photo;
    }
  }

  const ground = (r, c) => Math.max(hAt(r, c), 0);
  const put = (i, nx, ny, nz) => {
    const len = Math.hypot(nx, ny, nz) || 1;
    normals[i * 4] = Math.round((nx / len) * 127);
    normals[i * 4 + 1] = Math.round((ny / len) * 127);
    normals[i * 4 + 2] = Math.round((nz / len) * 127);
  };
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (wet[i]) { put(i, 0, 1, 0); continue; }
      const hw = c > 0 && !wet[i - 1] ? positions[(i - 1) * 3 + 1] : ground(r, c - 1);
      const he = c < n - 1 && !wet[i + 1] ? positions[(i + 1) * 3 + 1] : ground(r, c + 1);
      const hn = r > 0 && !wet[i - n] ? positions[(i - n) * 3 + 1] : ground(r - 1, c);
      const hs = r < n - 1 && !wet[i + n] ? positions[(i + n) * 3 + 1] : ground(r + 1, c);
      put(i, -(he - hw) / (2 * stepM), 1, (hn - hs) / (2 * stepM));
    }
  }

  const depth = 10 + 0.45 * stepM;
  for (let k = 0; k < perimeter.length; k++) {
    const from = perimeter[k];
    const to = mainCount + k;
    positions[to * 3] = positions[from * 3];
    positions[to * 3 + 1] = (wet[from] ? 0 : positions[from * 3 + 1]) - (wet[from] ? 1 : depth);
    positions[to * 3 + 2] = positions[from * 3 + 2];
    uvs[to * 2] = uvs[from * 2];
    uvs[to * 2 + 1] = uvs[from * 2 + 1];
    sea[to] = sea[from];
    wet[to] = wet[from];
    normals.copyWithin(to * 4, from * 4, from * 4 + 4);
    if (sdv) sdv[to] = sdv[from];
  }

  const index = new Uint16Array(cells * cells * 6 + perimeter.length * 6);
  let used = 0;
  const keepNear = Math.min(SHORE_KEEP_M + 1.5 * stepM, SHORE_MAX_SEA_M - 5);
  const tri = (p, q, s) => {
    if (wet[p] && wet[q] && wet[s]) {
      if (!sdv || (sdv[p] > keepNear && sdv[q] > keepNear && sdv[s] > keepNear)) return;
    }
    index[used++] = p;
    index[used++] = q;
    index[used++] = s;
  };
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      const b = a + 1;
      const d2 = a + n;
      const e = d2 + 1;
      tri(a, d2, b);
      tri(b, d2, e);
    }
  }
  for (let k = 0; k < perimeter.length; k++) {
    const k2 = (k + 1) % perimeter.length;
    const p = perimeter[k];
    const q = perimeter[k2];
    if (wet[p] && wet[q]) continue;
    const pLow = mainCount + k;
    const qLow = mainCount + k2;
    tri(p, q, pLow);
    tri(q, qLow, pLow);
  }
  return { positions, uvs, sea, normals, indices: index.slice(0, used) };
}

function buildSub(d) {
  const { subGrid, qx, qy, stride20, tileM, west, north, cx, cy, imgPx, imgBorder, baseH, h20Slice, giMin, gjMin, sliceW, shoreBytes } = d;
  const DETAIL_POSTS = d.srcPosts || DETAIL_POSTS_20;
  const DETAIL_STEP_M = d.srcStepM || DETAIL_STEP_M_20;
  const detailCells = DETAIL_POSTS - 1;
  const cells = detailCells / (subGrid * stride20);
  const n = cells + 1;
  const stepM = DETAIL_STEP_M * stride20;
  const gStep = detailCells / subGrid;
  const i0 = qx * gStep;
  const j0 = qy * gStep;
  const photo = imgPx + 2 * imgBorder;
  const rowW = n + 2;

  const mainCount = n * n;
  const perimeter = [];
  for (let c = 0; c < n; c++) perimeter.push(c);
  for (let r = 1; r < n; r++) perimeter.push(r * n + n - 1);
  for (let c = n - 2; c >= 0; c--) perimeter.push((n - 1) * n + c);
  for (let r = n - 2; r >= 1; r--) perimeter.push(r * n);
  const total = mainCount + perimeter.length;

  const positions = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const sea = new Float32Array(total);
  const wet = new Uint8Array(total);
  const sdv = shoreBytes ? new Float32Array(total) : null;
  const normals = new Int8Array(total * 4);

  const last = DETAIL_POSTS - 1;
  const h20At = (gi, gj) => h20Slice[(gj - gjMin) * sliceW + (gi - giMin)];
  const localSlope20 = (gi, gj) => {
    const iw = gi > 0 ? gi - 1 : gi;
    const ie = gi < last ? gi + 1 : gi;
    const jn = gj > 0 ? gj - 1 : gj;
    const js = gj < last ? gj + 1 : gj;
    const dx = (h20At(ie, gj) - h20At(iw, gj)) / ((ie - iw) * DETAIL_STEP_M);
    const dz = (h20At(gi, js) - h20At(gi, jn)) / ((js - jn) * DETAIL_STEP_M);
    return Math.hypot(dx, dz);
  };
  const blendedHeightAt = (rIdx, cIdx, gi, gj) => {
    const localX = gi * DETAIL_STEP_M;
    const localY = gj * DETAIL_STEP_M;
    const baseRaw = baseH[(rIdx + 1) * rowW + (cIdx + 1)];
    const hBase = Math.max(baseRaw, 0);
    const sd = shoreBytes ? shoreDistAt(shoreBytes, localX, localY) : -1000;
    const isWet = shoreBytes ? sd > 0 : baseRaw <= WET_LEVEL;
    if (isWet) return { h: 0, sd, isWet: true };
    const hRaw = Math.max(h20At(gi, gj), 0);
    const edgeDistM = Math.min(localX, tileM - localX, localY, tileM - localY);
    const rimFade = smooth01(0, 128, edgeDistM);
    let maxS = localSlope20(gi, gj);
    if (gi > 0) maxS = Math.max(maxS, localSlope20(gi - 1, gj));
    if (gi < last) maxS = Math.max(maxS, localSlope20(gi + 1, gj));
    if (gj > 0) maxS = Math.max(maxS, localSlope20(gi, gj - 1));
    if (gj < last) maxS = Math.max(maxS, localSlope20(gi, gj + 1));
    const slopeFade = smooth01(0.06, 0.22, maxS);
    const altFade = smooth01(10, 28, hBase);
    const shoreFade = shoreBytes ? smooth01(4, 28, -sd) : 1;
    const k = rimFade * slopeFade * altFade * shoreFade;
    return { h: hBase + (hRaw - hBase) * k, sd, isWet: false };
  };

  for (let r = 0; r < n; r++) {
    const gj = j0 + r * stride20;
    const localY = gj * DETAIL_STEP_M;
    const y = north - localY;
    for (let c = 0; c < n; c++) {
      const gi = i0 + c * stride20;
      const localX = gi * DETAIL_STEP_M;
      const x = west + localX;
      const i = r * n + c;
      const sample = blendedHeightAt(r, c, gi, gj);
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

  const put = (i, nx, ny, nz) => {
    const len = Math.hypot(nx, ny, nz) || 1;
    normals[i * 4] = Math.round((nx / len) * 127);
    normals[i * 4 + 1] = Math.round((ny / len) * 127);
    normals[i * 4 + 2] = Math.round((nz / len) * 127);
  };
  for (let r = 0; r < n; r++) {
    const gj = j0 + r * stride20;
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      if (wet[i]) { put(i, 0, 1, 0); continue; }
      const gi = i0 + c * stride20;
      const hw = c > 0 && !wet[i - 1] ? positions[(i - 1) * 3 + 1] : blendedHeightAt(r, c - 1, Math.max(0, gi - stride20), gj).h;
      const he = c < n - 1 && !wet[i + 1] ? positions[(i + 1) * 3 + 1] : blendedHeightAt(r, c + 1, Math.min(last, gi + stride20), gj).h;
      const hn = r > 0 && !wet[i - n] ? positions[(i - n) * 3 + 1] : blendedHeightAt(r - 1, c, gi, Math.max(0, gj - stride20)).h;
      const hs = r < n - 1 && !wet[i + n] ? positions[(i + n) * 3 + 1] : blendedHeightAt(r + 1, c, gi, Math.min(last, gj + stride20)).h;
      put(i, -(he - hw) / (2 * stepM), 1, (hn - hs) / (2 * stepM));
    }
  }

  const depth = 10 + 0.45 * stepM;
  for (let k = 0; k < perimeter.length; k++) {
    const from = perimeter[k];
    const to = mainCount + k;
    positions[to * 3] = positions[from * 3];
    positions[to * 3 + 1] = (wet[from] ? 0 : positions[from * 3 + 1]) - (wet[from] ? 1 : depth);
    positions[to * 3 + 2] = positions[from * 3 + 2];
    uvs[to * 2] = uvs[from * 2];
    uvs[to * 2 + 1] = uvs[from * 2 + 1];
    sea[to] = sea[from];
    wet[to] = wet[from];
    normals.copyWithin(to * 4, from * 4, from * 4 + 4);
    if (sdv) sdv[to] = sdv[from];
  }

  const index = new Uint16Array(cells * cells * 6 + perimeter.length * 6);
  let used = 0;
  const keepNear = Math.min(SHORE_KEEP_M + 1.5 * stepM, SHORE_MAX_SEA_M - 5);
  const tri = (p, q, s) => {
    if (wet[p] && wet[q] && wet[s]) {
      if (!sdv || (sdv[p] > keepNear && sdv[q] > keepNear && sdv[s] > keepNear)) return;
    }
    index[used++] = p;
    index[used++] = q;
    index[used++] = s;
  };
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      const b = a + 1;
      const d2 = a + n;
      const e = d2 + 1;
      // Cut along the diagonal that follows the slope, as buildMountainSubTileMesh does.
      if (Math.abs(positions[a * 3 + 1] - positions[e * 3 + 1]) < Math.abs(positions[b * 3 + 1] - positions[d2 * 3 + 1])) {
        tri(a, d2, e);
        tri(a, e, b);
      } else {
        tri(a, d2, b);
        tri(b, d2, e);
      }
    }
  }
  for (let k = 0; k < perimeter.length; k++) {
    const k2 = (k + 1) % perimeter.length;
    const p = perimeter[k];
    const q = perimeter[k2];
    if (wet[p] && wet[q]) continue;
    tri(p, q, mainCount + k);
    tri(q, mainCount + k2, mainCount + k);
  }
  return { positions, uvs, sea, normals, indices: index.slice(0, used), morph: patchMorphOffsets(positions, wet, n, perimeter) };
}

const patchMorphOffsets = ${PATCH_MORPH_SRC};

self.onmessage = (e) => {
  const msg = e.data;
  try {
    const out = msg.kind === 'tile' ? buildTile(msg) : buildSub(msg);
    const transfer = [out.positions.buffer, out.uvs.buffer, out.sea.buffer, out.normals.buffer, out.indices.buffer];
    if (out.morph) transfer.push(out.morph.buffer);
    self.postMessage({ id: msg.id, ...out }, transfer);
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err) });
  }
};
`;

let worker: Worker | null = null;
let workerFailed = false;
let nextId = 1;
const pending = new Map<number, { res: (v: TileMeshData) => void; rej: (e: unknown) => void }>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined' || typeof Blob === 'undefined') return null;
  if (worker) return worker;
  try {
    const url = URL.createObjectURL(new Blob([TILE_MESH_WORKER_SRC], { type: 'application/javascript' }));
    worker = new Worker(url);
    URL.revokeObjectURL(url);
    worker.onmessage = (
      e: MessageEvent<{
        id: number;
        positions?: Float32Array;
        uvs?: Float32Array;
        sea?: Float32Array;
        normals?: Int8Array;
        indices?: Uint16Array;
        morph?: Float32Array;
        error?: string;
      }>,
    ) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error || !e.data.positions || !e.data.uvs || !e.data.sea || !e.data.normals || !e.data.indices) {
        p.rej(new Error(e.data.error ?? 'Tile mesh worker failed'));
      } else {
        p.res({
          positions: e.data.positions,
          uvs: e.data.uvs,
          sea: e.data.sea,
          normals: e.data.normals,
          indices: e.data.indices,
          ...(e.data.morph ? { morph: e.data.morph } : {}),
        });
      }
    };
    worker.onerror = () => {
      workerFailed = true;
      worker = null;
      for (const [, p] of pending) p.rej(new Error('Tile mesh worker crashed'));
      pending.clear();
    };
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

/** Build a terrain LOD tile mesh in the inline Web Worker when supported, or synchronously in Node/test environments. */
export async function buildTileMeshAsync(
  grid: WorldGrid,
  tx: number,
  ty: number,
  level: number,
  height: (x: number, y: number) => number,
  shore: ShoreField | null = null,
): Promise<TileMeshData> {
  const w = getWorker();
  if (w) {
    const stride = TERRAIN_STEP_M[level]! / grid.postM;
    const cells = (grid.posts - 1) / stride;
    const n = cells + 1;
    const heights = sampleTileHeightGrid(grid, tx, ty, level, height);
    const shoreCopy = shore ? shore.bytes.slice() : null;
    const transfer: Transferable[] = [heights.buffer];
    if (shoreCopy) transfer.push(shoreCopy.buffer);
    const id = nextId++;
    return new Promise<TileMeshData>((res, rej) => {
      pending.set(id, { res, rej });
      w.postMessage(
        {
          id,
          kind: 'tile',
          n,
          stepM: grid.tileM / cells,
          tileM: grid.tileM,
          west: grid.west(tx),
          north: grid.north(ty),
          cx: grid.centreX(tx),
          cy: grid.centreY(ty),
          imgPx: grid.index.imgPx,
          imgBorder: grid.index.imgBorder,
          heights,
          shoreBytes: shoreCopy,
        },
        transfer,
      );
    });
  }
  return buildTileMesh(grid, tx, ty, level, height, shore);
}

/** Build a 20 m / 40 m mountain quadrant sub-mesh in the inline Web Worker when supported, or synchronously in Node/test environments. */
export async function buildMountainSubTileMeshAsync(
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
): Promise<TileMeshData> {
  const expected = src.posts * src.posts;
  if (h20.length !== expected) {
    throw new Error(`Mountain sub-tile detail array size mismatch: expected ${expected}, got ${h20.length}`);
  }
  const w = getWorker();
  if (w) {
    const { baseH, h20Slice, giMin, gjMin, sliceW } = sampleSubTileInputs(grid, tx, ty, h20, subGrid, qx, qy, stride20, baseHeight, src);
    const shoreCopy = shore ? shore.bytes.slice() : null;
    const transfer: Transferable[] = [baseH.buffer, h20Slice.buffer];
    if (shoreCopy) transfer.push(shoreCopy.buffer);
    const id = nextId++;
    return new Promise<TileMeshData>((res, rej) => {
      pending.set(id, { res, rej });
      w.postMessage(
        {
          id,
          kind: 'sub',
          subGrid,
          qx,
          qy,
          stride20,
          srcPosts: src.posts,
          srcStepM: src.stepM,
          tileM: grid.tileM,
          west: grid.west(tx),
          north: grid.north(ty),
          cx: grid.centreX(tx),
          cy: grid.centreY(ty),
          imgPx: grid.index.imgPx,
          imgBorder: grid.index.imgBorder,
          baseH,
          h20Slice,
          giMin,
          gjMin,
          sliceW,
          shoreBytes: shoreCopy,
        },
        transfer,
      );
    });
  }
  return buildMountainSubTileMesh(grid, tx, ty, h20, subGrid, qx, qy, stride20, baseHeight, shore, src);
}
