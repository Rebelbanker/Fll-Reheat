import { MaxPyramid, type LosTerrain } from '../sim';
import type { TiledHeights } from './heights';

// Line-of-sight ground for the whole country (claude/WEAPONS-PLAN.md section 3). Near the player, where the fine 64 m tiles are loaded, the
// line is checked against them, the same ground the jet crashes into and the picture shows. Everywhere else it uses `coarsemax.js`: a
// 256 m grid in which each post keeps the HIGHEST ground within 128 m of it (made from the fine tiles by tools/world/build_los_grid.py),
// so a far ridge is never shaved down and a far radar never "sees through" a hill that is really there. Without that file the ordinary
// coarse grid is used and the speed-up blocks get a safety margin, because fine ground can poke above an averaged coarse grid.

/** Safety margin (metres) for the speed-up blocks when only the averaged coarse grid is available. Estimated from the worst gaps seen. */
const COARSE_MARGIN_M = 80;

export class WorldLosTerrain implements LosTerrain {
  readonly pyramid: MaxPyramid;
  readonly postM = 64;
  private readonly upper: Float32Array;
  private readonly step: number;

  constructor(private heights: TiledHeights, coarseMax: Float32Array | null) {
    const g = heights.coarseGrid;
    const grid = heights.grid;
    this.step = grid.index.coarseM;
    this.upper = coarseMax && coarseMax.length === g.data.length ? coarseMax : g.data;
    const margin = this.upper === g.data ? COARSE_MARGIN_M : 0;
    this.pyramid = new MaxPyramid(this.upper, g.cols, g.rows, grid.x0, grid.y1, this.step, margin);
  }

  /** True when the max-preserving grid was supplied. */
  get hasMaxGrid(): boolean {
    return this.upper !== this.heights.coarseGrid.data;
  }

  heightAt(x: number, y: number): number {
    const fine = this.heights.fineAt(x, y);
    if (fine !== null) return fine;
    const { cols, rows } = this.heights.coarseGrid;
    const grid = this.heights.grid;
    const c = Math.max(0, Math.min((x - grid.x0) / this.step, cols - 1.0001));
    const r = Math.max(0, Math.min((grid.y1 - y) / this.step, rows - 1.0001));
    const c0 = Math.floor(c);
    const r0 = Math.floor(r);
    const fc = c - c0;
    const fr = r - r0;
    const i = r0 * cols + c0;
    const d = this.upper;
    const top = d[i]! + (d[i + 1]! - d[i]!) * fc;
    const bottom = d[i + cols]! + (d[i + cols + 1]! - d[i + cols]!) * fc;
    return top + (bottom - top) * fr;
  }
}
