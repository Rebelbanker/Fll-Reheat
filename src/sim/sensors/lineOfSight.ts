import type { Vec3 } from '../vec';

// Is the straight line from A to B blocked by the ground or by the curve of the Earth? Every sensor asks this before it can see anything:
// search and tracking radars, missile seekers, the laser and the pod camera. Plan: claude/WEAPONS-PLAN.md section 3.
//
// The sim's world is a flat map centred on Keflavik, so a straight line on it never dips below the horizon by itself. The check puts the
// Earth's bulge back: between A and B the ground rises by x (d - x) / (2 k R) relative to the straight line, where x is the distance along
// it, d its length, R the Earth's radius and k how much the signal bends round the Earth (radio waves bend a little, light a little less).

export const EARTH_RADIUS_M = 6_371_000;
/** Bending factor for radar (the usual "4/3 Earth"). */
export const K_RADAR = 4 / 3;
/** Bending factor for light, infrared and lasers (estimated). */
export const K_OPTICAL = 7 / 6;
/** Ground at or below this height (metres) where a line is blocked: the block is called the horizon (the Earth's curve), not terrain. */
const SEA_LEVEL_BLOCK_M = 1;

/** Ground heights for line of sight. Sea is height 0. */
export interface LosTerrain {
  heightAt(x: number, y: number): number;
  /** Optional speed-up: a pyramid of the highest ground in square blocks. Must never be lower than `heightAt` inside a block. */
  pyramid?: MaxPyramid | null;
  /** Metres between height posts where it matters most (the walk steps half this). */
  postM?: number;
}

export type LosBlock = 'terrain' | 'horizon' | null;

export interface LosResult {
  clear: boolean;
  /** What blocks it: high ground, or the Earth's curve over low ground or sea. */
  blockedBy: LosBlock;
  /** Distance from A (along the ground) to where it is blocked. */
  blockedAtM: number;
  /** Smallest gap seen between the line and the ground (negative when blocked). A lower bound where blocks were skipped. */
  minClearanceM: number;
  /** Ground looks taken (for the cost budget). */
  samples: number;
}

/**
 * The highest ground in square blocks at several sizes, built from a grid of height posts. Level 0 blocks are one post spacing across
 * (their highest corner post, plus a safety margin when the grid may be lower than the real ground); each level up joins 2 x 2 blocks.
 */
export class MaxPyramid {
  readonly levels: Float32Array[] = [];
  readonly dims: Array<[number, number]> = [];
  private readonly sizes: number[] = [];

  /**
   * @param posts heights, row 0 at the north edge, `cols` per row
   * @param x0 east coordinate of column 0, @param yTop north coordinate of row 0, @param stepM metres between posts
   * @param marginM added to every block (use 0 when the grid is a true upper bound of the ground)
   */
  constructor(posts: Float32Array, readonly cols: number, readonly rows: number, readonly x0: number, readonly yTop: number, readonly stepM: number, readonly marginM = 0) {
    let w = cols - 1;
    let h = rows - 1;
    const base = new Float32Array(w * h);
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        const i = r * cols + c;
        base[r * w + c] = Math.max(posts[i]!, posts[i + 1]!, posts[i + cols]!, posts[i + cols + 1]!, 0) + marginM;
      }
    }
    this.levels.push(base);
    this.dims.push([w, h]);
    while (w > 1 || h > 1) {
      const pw = w;
      const prev = this.levels[this.levels.length - 1]!;
      const nw = Math.ceil(w / 2);
      const nh = Math.ceil(h / 2);
      const next = new Float32Array(nw * nh);
      for (let r = 0; r < nh; r++) {
        for (let c = 0; c < nw; c++) {
          let m = -Infinity;
          for (let dr = 0; dr < 2; dr++) {
            for (let dc = 0; dc < 2; dc++) {
              const cc = c * 2 + dc;
              const rr = r * 2 + dr;
              if (cc < w && rr < h) m = Math.max(m, prev[rr * pw + cc]!);
            }
          }
          next[r * nw + c] = m;
        }
      }
      this.levels.push(next);
      this.dims.push([nw, nh]);
      w = nw;
      h = nh;
    }
    this.sizes = this.levels.map((_, level) => stepM * 2 ** level);
  }

  /** Block size in metres at a level. */
  size(level: number): number {
    return this.sizes[level]!;
  }

  /** The block (column, row) containing a point at a level, or null outside the grid. */
  cell(level: number, x: number, y: number): [number, number] | null {
    const s = this.size(level);
    const c = Math.floor((x - this.x0) / s);
    const r = Math.floor((this.yTop - y) / s);
    const [w, h] = this.dims[level]!;
    if (c < 0 || r < 0 || c >= w || r >= h) return null;
    return [c, r];
  }

  max(level: number, c: number, r: number): number {
    return this.levels[level]![r * this.dims[level]![0] + c]!;
  }
}

export interface LosOptions {
  /** Bending factor (K_RADAR or K_OPTICAL). */
  k?: number;
  /** Metres between ground looks along the line. Default: half the terrain's post spacing, at most 32 m. */
  stepM?: number;
  /** The line must clear the ground by this much to count as clear (metres). */
  marginM?: number;
}

/**
 * Line of sight from A to B (x east, y north, z up, metres). Checks the Earth's curve over the sea first (exactly, not by sampling), then walks
 * the ground in fixed steps, skipping whole blocks the pyramid proves are below the line. The ground looks sit on one fixed lattice along the
 * line, so with or without the pyramid the answer is the same.
 */
export function lineOfSight(t: LosTerrain, a: Vec3, b: Vec3, opts: LosOptions = {}): LosResult {
  const k = opts.k ?? K_RADAR;
  const margin = opts.marginM ?? 0.5;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  const out: LosResult = { clear: true, blockedBy: null, blockedAtM: 0, minClearanceM: Infinity, samples: 0 };
  if (d < 1) return out;
  const kR = 2 * k * EARTH_RADIUS_M;
  const za = a.z;
  const dz = b.z - a.z;
  // Height of the line above the curved ground's datum at distance s along it.
  const zAt = (s: number) => za + (dz * s) / d - (s * (d - s)) / kR;
  // Lowest point of the line (it is a parabola opening upwards): exact check against the sea, which is the lowest the ground can be.
  // The same clearance margin applies as over land.
  const sLow = Math.min(Math.max(d / 2 - (dz * kR) / (2 * d), 0), d);
  if (sLow > 0 && sLow < d && zAt(sLow) < margin) {
    return { clear: false, blockedBy: 'horizon', blockedAtM: sLow, minClearanceM: zAt(sLow), samples: 0 };
  }
  const ux = dx / d;
  const uy = dy / d;
  const step = opts.stepM ?? Math.min(32, (t.postM ?? 64) / 2);
  // Blocked over the sea (or sea-level flats) counts as the Earth's curve; over higher ground it counts as the ground, even where the curve
  // tipped the balance (near a sensor it adds well under a metre).
  const blockKind = (ground: number): LosBlock => (ground <= SEA_LEVEL_BLOCK_M ? 'horizon' : 'terrain');
  const pyr = t.pyramid ?? null;
  const lowestOn = (s0: number, s1: number) => {
    let m = Math.min(zAt(s0), zAt(s1));
    if (sLow > s0 && sLow < s1) m = Math.min(m, zAt(sLow));
    return m;
  };
  let i = 1;
  // The level the walk is on. It starts at the top, goes down a level when a block is not wholly below the line and up one after a skip,
  // so a long line does not try every size again at every step.
  let level = pyr ? Math.min(pyr.levels.length - 1, 12) : -1;
  const top0 = level;
  while (i * step < d) {
    const s = i * step;
    if (pyr) {
      const px = a.x + ux * (s + 1e-6);
      const py = a.y + uy * (s + 1e-6);
      let skipTo = -1;
      for (let L = level; L >= 0; L--) {
        const size = pyr.stepM * (1 << L);
        const c = Math.floor((px - pyr.x0) / size);
        const r = Math.floor((pyr.yTop - py) / size);
        const dim = pyr.dims[L]!;
        // Outside the grid the ground is open sea (height 0, plus the margin).
        const top = c < 0 || r < 0 || c >= dim[0] || r >= dim[1] ? pyr.marginM : pyr.levels[L]![r * dim[0] + c]!;
        level = L;
        // The line itself at this point is already too low for the block: no need to work out where it leaves.
        if (top + margin >= za + (dz * s) / d - (s * (d - s)) / kR) continue;
        // Distance along the line to the block's exit.
        const cx0 = c * size + pyr.x0;
        const cyTop = pyr.yTop - r * size;
        let exit = d;
        if (ux > 1e-12) exit = Math.min(exit, (cx0 + size - a.x) / ux);
        else if (ux < -1e-12) exit = Math.min(exit, (cx0 - a.x) / ux);
        if (uy > 1e-12) exit = Math.min(exit, (cyTop - a.y) / uy);
        else if (uy < -1e-12) exit = Math.min(exit, (cyTop - size - a.y) / uy);
        if (exit <= s) continue;
        const low = lowestOn(s, exit);
        if (top + margin < low) {
          if (low - top < out.minClearanceM) out.minClearanceM = low - top;
          skipTo = exit;
          break;
        }
      }
      if (skipTo > 0) {
        i = Math.max(i + 1, Math.ceil(skipTo / step - 1e-9));
        if (level < top0) level++;
        continue;
      }
    }
    const ground = Math.max(t.heightAt(a.x + ux * s, a.y + uy * s), 0);
    out.samples++;
    const gap = zAt(s) - ground;
    out.minClearanceM = Math.min(out.minClearanceM, gap);
    if (gap < margin) {
      return { clear: false, blockedBy: blockKind(ground), blockedAtM: s, minClearanceM: gap, samples: out.samples };
    }
    i++;
    // The ground is close here: try only the small blocks next.
    if (level < 1) level = 1;
  }
  return out;
}

/** Farthest distance over flat sea at which aerials at heights h1 and h2 (metres) see each other: the radar horizon. */
export function horizonDistanceM(h1: number, h2: number, k = K_RADAR): number {
  const r = k * EARTH_RADIUS_M;
  return Math.sqrt(2 * r * Math.max(h1, 0)) + Math.sqrt(2 * r * Math.max(h2, 0));
}
