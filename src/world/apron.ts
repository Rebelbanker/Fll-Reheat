import { inflate, type BlobSource } from './blobs';

// The land round the edge of a map that is cut out of a continent: coarse real heights and one picture (tools/world/nevada_surround.py), so that the
// horizon is hills and not open sea. An island map has none.

export interface Apron {
  /** West and north edge, metres. */
  x0: number;
  y1: number;
  postM: number;
  nx: number;
  ny: number;
  heights: Float32Array;
  /** WebP of the whole of it, map included. */
  image: Uint8Array;
}

/** apron.js: u32 length, JSON header, then whole numbers of `step` metres, each the change from its left neighbour. */
export async function loadApron(source: BlobSource): Promise<Apron | null> {
  const [packed, image] = await Promise.all([source.fetchBlob('apron.js'), source.fetchBlob('apron_i.js')]);
  if (!packed || !image) return null;
  const bytes = await inflate(packed);
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length))) as Omit<Apron, 'heights' | 'image'> & { step: number };
  const steps = new Int16Array(bytes.slice(4 + length).buffer);
  const heights = new Float32Array(head.nx * head.ny);
  for (let r = 0, i = 0; r < head.ny; r++) {
    for (let c = 0, run = 0; c < head.nx; c++, i++) {
      run += steps[i]!;
      heights[i] = run * head.step;
    }
  }
  return { x0: head.x0, y1: head.y1, postM: head.postM, nx: head.nx, ny: head.ny, heights, image };
}

/** The height at a point; past the edge, that of the edge. */
export function apronHeight(a: Apron, x: number, y: number): number {
  const c = Math.max(0, Math.min((x - a.x0) / a.postM, a.nx - 1.0001));
  const r = Math.max(0, Math.min((a.y1 - y) / a.postM, a.ny - 1.0001));
  const [c0, r0] = [Math.floor(c), Math.floor(r)];
  const i = r0 * a.nx + c0;
  const [fc, h] = [c - c0, a.heights];
  const top = h[i]! + (h[i + 1]! - h[i]!) * fc;
  const low = h[i + a.nx]! + (h[i + a.nx + 1]! - h[i + a.nx]!) * fc;
  return top + (low - top) * (r - r0);
}

/** How far the land goes on past the last real height, level, to where the haze hides it. */
const SKIRT_M = 400_000;
/** The lines of the mesh: as close as the heights along the map's edge, then further and further apart. */
function lines(from: number, to: number, end0: number, end1: number, stepM: number): number[] {
  const out: number[] = [];
  const n = Math.round((to - from) / stepM);
  for (let i = 0; i <= n; i++) out.push(from + ((to - from) * i) / n);
  for (const [start, end, sign] of [[from, end0, -1], [to, end1, 1]] as const) {
    for (let p = start, s = stepM; ; s = Math.min(s * 1.06, 6000)) {
      p += sign * s;
      if (sign * (end - p) < s / 2) break;
      out.push(p);
    }
    out.push(end, end + sign * SKIRT_M);
  }
  return out.sort((a, b) => a - b);
}

export interface ApronMesh {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  index: Uint32Array;
}

/**
 * The mesh of the land round a map (x east, y up, z south), with a hole where the map is. `map` is the map's own ground, which the inner edge meets;
 * the rim of the hole hangs a little under it.
 */
export function buildApronMesh(a: Apron, hole: { west: number; east: number; south: number; north: number }, map: (x: number, y: number) => number): ApronMesh {
  const east = a.x0 + (a.nx - 1) * a.postM;
  const south = a.y1 - (a.ny - 1) * a.postM;
  const xs = lines(hole.west, hole.east, a.x0, east, a.postM);
  const ys = lines(hole.south, hole.north, south, a.y1, a.postM);
  const inside = (x: number, y: number): boolean => x > hole.west + 1 && x < hole.east - 1 && y > hole.south + 1 && y < hole.north - 1;
  const onMap = (x: number, y: number): boolean => x >= hole.west - 1 && x <= hole.east + 1 && y >= hole.south - 1 && y <= hole.north + 1;
  const id = new Int32Array(xs.length * ys.length).fill(-1);
  const p: number[] = [];
  const n: number[] = [];
  const t: number[] = [];
  const idx: number[] = [];
  const post = (i: number, j: number): number => {
    const k = j * xs.length + i;
    if (id[k]! >= 0) return id[k]!;
    const [x, y] = [xs[i]!, ys[j]!];
    const edge = onMap(x, y);
    const h = edge ? Math.min(map(Math.min(Math.max(x, hole.west + 2), hole.east - 2), Math.min(Math.max(y, hole.south + 2), hole.north - 2)), apronHeight(a, x, y)) - 12 : apronHeight(a, x, y);
    const d = a.postM;
    const dx = (apronHeight(a, x + d, y) - apronHeight(a, x - d, y)) / (2 * d);
    const dy = (apronHeight(a, x, y + d) - apronHeight(a, x, y - d)) / (2 * d);
    const l = Math.hypot(dx, 1, dy);
    p.push(x, h, -y);
    n.push(-dx / l, 1 / l, dy / l);
    t.push((x - a.x0) / (east - a.x0), (y - south) / (a.y1 - south));
    return (id[k] = p.length / 3 - 1);
  };
  for (let j = 0; j < ys.length - 1; j++) {
    for (let i = 0; i < xs.length - 1; i++) {
      if (inside((xs[i]! + xs[i + 1]!) / 2, (ys[j]! + ys[j + 1]!) / 2)) continue;
      const [sw, se, nw, ne] = [post(i, j), post(i + 1, j), post(i, j + 1), post(i + 1, j + 1)];
      idx.push(nw, sw, ne, ne, sw, se);
    }
  }
  return { positions: Float32Array.from(p), normals: Float32Array.from(n), uvs: Float32Array.from(t), index: Uint32Array.from(idx) };
}
