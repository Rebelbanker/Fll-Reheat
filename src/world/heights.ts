import type { HeightField } from '../sim';
import { inflate } from './blobs';
import { WorldGrid, type WorldIndex } from './grid';

/**
 * Unpack a height file: zlib, then each 16-bit value is stored as the difference from its left neighbour (wrapping at 65536),
 * so a running sum along each row gives the heights back. Returns metres.
 */
export async function decodeHeights(bytes: Uint8Array, rows: number, cols: number, index: WorldIndex): Promise<Float32Array> {
  const raw = await inflate(bytes);
  if (raw.byteLength !== rows * cols * 2) {
    throw new Error(`A height file is the wrong size: expected ${rows * cols * 2} bytes, got ${raw.byteLength}.`);
  }
  const d = new Uint16Array(raw.buffer, raw.byteOffset, rows * cols);
  const out = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    let acc = 0;
    const base = r * cols;
    for (let c = 0; c < cols; c++) {
      acc = (acc + d[base + c]!) & 0xffff;
      out[base + c] = acc * index.hStep - index.hOffset;
    }
  }
  return out;
}

/**
 * The ground height of the whole country. A coarse grid (256 m posts) is always loaded, so the height is known everywhere.
 * Fine tiles (64 m posts) are loaded around the aircraft by the streamer and take over wherever they exist. The sim only sees
 * `heightAt`, so it never needs to know which kind it is reading.
 */
export class TiledHeights implements HeightField {
  private tiles = new Map<number, Float32Array>();
  /** Corrected posts by tile: place in the tile's list, height, ... */
  private levels = new Map<number, number[]>();
  /** The ground outside the map, for a map that is not an island. */
  beyond: ((x: number, y: number) => number) | null = null;
  private coarseCols: number;
  private coarseRows: number;

  constructor(readonly grid: WorldGrid, private coarse: Float32Array) {
    this.coarseCols = grid.nx * grid.index.coarseCells + 1;
    this.coarseRows = grid.ny * grid.index.coarseCells + 1;
    if (coarse.length !== this.coarseCols * this.coarseRows) {
      throw new Error(`The coarse height grid is the wrong size: expected ${this.coarseCols * this.coarseRows} values, got ${coarse.length}.`);
    }
  }

  /** True when a fine tile is loaded, or the tile is open sea (nothing to load). */
  has(tx: number, ty: number): boolean {
    return !this.grid.hasLand(tx, ty) || this.tiles.has(this.grid.key(tx, ty));
  }

  /** Puts posts at other heights than the map's, now and whenever their tile is loaded: `posts` holds steps east and south of the north-west corner, metres. */
  level(posts: readonly number[]): void {
    const cells = this.grid.posts - 1;
    for (let k = 0; k < posts.length; k += 3) {
      const [i, j, h] = [posts[k]!, posts[k + 1]!, posts[k + 2]!];
      // A post on a tile's edge is in the next tile too.
      for (let tx = Math.ceil(i / cells) - 1; tx <= i / cells; tx++) {
        for (let ty = Math.ceil(j / cells) - 1; ty <= j / cells; ty++) {
          if (!this.grid.inGrid(tx, ty)) continue;
          const key = this.grid.key(tx, ty);
          const at = (j - ty * cells) * this.grid.posts + i - tx * cells;
          const list = this.levels.get(key);
          if (list) list.push(at, h);
          else this.levels.set(key, [at, h]);
          const tile = this.tiles.get(key);
          if (tile) tile[at] = h;
        }
      }
    }
  }

  set(tx: number, ty: number, data: Float32Array): void {
    const levels = this.levels.get(this.grid.key(tx, ty));
    if (levels) for (let k = 0; k < levels.length; k += 2) data[levels[k]!] = levels[k + 1]!;
    this.tiles.set(this.grid.key(tx, ty), data);
  }

  drop(tx: number, ty: number): void {
    this.tiles.delete(this.grid.key(tx, ty));
  }

  get loadedCount(): number {
    return this.tiles.size;
  }

  heightAt(x: number, y: number): number {
    const g = this.grid;
    const tx = g.tileX(x);
    const ty = g.tileY(y);
    if (!g.inGrid(tx, ty)) return this.beyond?.(x, y) ?? 0;
    const t = this.tiles.get(g.key(tx, ty));
    if (!t) return this.coarseAt(x, y);
    const n = g.posts;
    const c = (x - g.west(tx)) / g.postM;
    const r = (g.north(ty) - y) / g.postM;
    const c0 = Math.max(0, Math.min(Math.floor(c), n - 2));
    const r0 = Math.max(0, Math.min(Math.floor(r), n - 2));
    const fc = Math.max(0, Math.min(c - c0, 1));
    const fr = Math.max(0, Math.min(r - r0, 1));
    const i = r0 * n + c0;
    const top = t[i]! + (t[i + 1]! - t[i]!) * fc;
    const bottom = t[i + n]! + (t[i + n + 1]! - t[i + n]!) * fc;
    return top + (bottom - top) * fr;
  }

  /** Height from a fine tile if one is loaded here, otherwise null (line of sight then uses its own country-wide grid). */
  fineAt(x: number, y: number): number | null {
    const g = this.grid;
    const tx = g.tileX(x);
    const ty = g.tileY(y);
    if (!g.inGrid(tx, ty) || !this.tiles.has(g.key(tx, ty))) return null;
    return this.heightAt(x, y);
  }

  /** The coarse grid itself (256 m posts, row 0 at the north edge) and its size. */
  get coarseGrid(): { data: Float32Array; cols: number; rows: number } {
    return { data: this.coarse, cols: this.coarseCols, rows: this.coarseRows };
  }

  /** Height from the coarse grid only. */
  coarseAt(x: number, y: number): number {
    const g = this.grid;
    const step = g.index.coarseM;
    const cols = this.coarseCols;
    const rows = this.coarseRows;
    const c = Math.max(0, Math.min((x - g.x0) / step, cols - 1.0001));
    const r = Math.max(0, Math.min((g.y1 - y) / step, rows - 1.0001));
    const c0 = Math.floor(c);
    const r0 = Math.floor(r);
    const fc = c - c0;
    const fr = r - r0;
    const i = r0 * cols + c0;
    const d = this.coarse;
    const top = d[i]! + (d[i + 1]! - d[i]!) * fc;
    const bottom = d[i + cols]! + (d[i + cols + 1]! - d[i + cols]!) * fc;
    return top + (bottom - top) * fr;
  }
}
