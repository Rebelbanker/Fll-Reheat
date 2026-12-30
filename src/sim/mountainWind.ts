import { clamp, lerp, smoothstep } from './vec';

// What mountains do to the wind: shelter behind them, rough air along the edge of that shelter, rising air on the windward slope and
// sinking air on the lee slope, and more wind on exposed tops.
//
// It is worked out from a handful of ground heights upwind of the place asked about. The ground is kept as four small maps, each half as
// fine as the one before, and the farther upwind a height is read, the coarser the map: broad mountains shelter far, thin ones only close by.
// Nothing is stored between calls and nothing depends on time, so the answer is the same whoever asks and never jumps.
//
// What is left out: wind that turns to follow a valley, and the standing waves high above a range.

/** Country-wide heights, row 0 at the north edge. */
export interface HeightGrid {
  data: ArrayLike<number>;
  cols: number;
  rows: number;
  /** Distance between posts, and the place of the north-west post, metres east and north. */
  stepM: number;
  westM: number;
  northM: number;
}

export interface MountainEffect {
  /** What the steady wind is multiplied by. */
  factor: number;
  /** Rising (+) or sinking (-) air, m/s. */
  up: number;
  /** Extra gusts, m/s RMS. */
  gustMs: number;
}

interface Level {
  h: Float32Array;
  cols: number;
  rows: number;
  cellM: number;
}

/** Where the ground upwind is read: distance in metres, and which map. */
const UPWIND: ReadonlyArray<readonly [number, number]> = [
  [1000, 0], [2000, 0], [3000, 0], [4200, 0], [6000, 1], [8000, 1], [10_500, 1], [14_000, 2], [18_000, 2],
];
/** The top of the shelter comes down one metre in this many behind a ridge. */
const WAKE_SLOPE = 14;
/** Share of the wind taken away deep in the shelter. */
const MAX_SHELTER = 0.72;
/** A map cell of the quick look says how high the ground gets within reach of it. */
const REACH_CELL_M = 8192;
const REACH_M = 20_000;

export class MountainWind {
  private readonly levels: Level[] = [];
  private readonly reach: Level;
  private readonly west: number;
  private readonly north: number;

  constructor(g: HeightGrid) {
    this.west = g.westM - g.stepM / 2;
    this.north = g.northM + g.stepM / 2;
    // Cells of about 1 km: mostly the mean of the ground, partly its highest point, since it is the crest that throws the shelter.
    const per = Math.max(1, Math.round(1024 / g.stepM));
    const cols = Math.ceil(g.cols / per);
    const rows = Math.ceil(g.rows / per);
    const h = new Float32Array(cols * rows);
    const top = new Float32Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let sum = 0;
        let n = 0;
        let max = 0;
        for (let j = r * per; j < Math.min((r + 1) * per, g.rows); j++) {
          for (let i = c * per; i < Math.min((c + 1) * per, g.cols); i++) {
            const v = Math.max(0, g.data[j * g.cols + i]!);
            sum += v;
            n++;
            if (v > max) max = v;
          }
        }
        h[r * cols + c] = 0.6 * (sum / n) + 0.4 * max;
        top[r * cols + c] = max;
      }
    }
    this.levels.push({ h, cols, rows, cellM: per * g.stepM });
    for (let k = 0; k < 3; k++) this.levels.push(halve(this.levels[k]!));

    const side = REACH_CELL_M / (per * g.stepM);
    const rc = Math.ceil(cols / side);
    const rr = Math.ceil(rows / side);
    const far = Math.ceil(REACH_M / (per * g.stepM));
    const reach = new Float32Array(rc * rr);
    for (let r = 0; r < rr; r++) {
      for (let c = 0; c < rc; c++) {
        let max = 0;
        for (let j = Math.max(0, Math.floor(r * side) - far); j < Math.min(rows, (r + 1) * side + far); j++) {
          for (let i = Math.max(0, Math.floor(c * side) - far); i < Math.min(cols, (c + 1) * side + far); i++) max = Math.max(max, top[j * cols + i]!);
        }
        reach[r * rc + c] = max;
      }
    }
    this.reach = { h: reach, cols: rc, rows: rr, cellM: REACH_CELL_M };
  }

  /** The highest ground that can matter to a place, metres. */
  private highestNear(x: number, y: number): number {
    const m = this.reach;
    const c = Math.floor((x - this.west) / m.cellM);
    const r = Math.floor((this.north - y) / m.cellM);
    return c < 0 || r < 0 || c >= m.cols || r >= m.rows ? 0 : m.h[r * m.cols + c]!;
  }

  private read(level: number, x: number, y: number): number {
    const m = this.levels[level]!;
    const c = (x - this.west) / m.cellM - 0.5;
    const r = (this.north - y) / m.cellM - 0.5;
    if (c < 0 || r < 0 || c >= m.cols - 1 || r >= m.rows - 1) return 0;
    const c0 = Math.floor(c);
    const r0 = Math.floor(r);
    const i = r0 * m.cols + c0;
    const top = lerp(m.h[i]!, m.h[i + 1]!, c - c0);
    return lerp(top, lerp(m.h[i + m.cols]!, m.h[i + m.cols + 1]!, c - c0), r - r0);
  }

  /** What the mountains do at a place, in a steady wind of `east`, `north` m/s there. Null where they do nothing (open sea, flat land, high up). */
  at(x: number, y: number, z: number, east: number, north: number): MountainEffect | null {
    const speed = Math.hypot(east, north);
    const highest = this.highestNear(x, y);
    // The effect has faded out completely at this height, so leaving early makes no step.
    if (speed < 0.5 || highest < 60 || z > highest * 1.3 + 2000) return null;
    const ue = east / speed;
    const un = north / speed;
    const here = this.read(0, x, y);
    let shelter = 0;
    let before = here;
    for (let i = 0; i < UPWIND.length; i++) {
      const [s, level] = UPWIND[i]!;
      const h = this.read(level, x - ue * s, y - un * s);
      if (i === 0) before = h;
      const rise = h - here;
      if (rise < 50) continue;
      const above = (h - s / WAKE_SLOPE - Math.max(z, here)) / rise;
      shelter = Math.max(shelter, smoothstep(-0.25, 0.8, above) * smoothstep(50, 350, rise));
    }
    const over = Math.max(0, z - here);
    const fade = 1 - smoothstep(0, 2000, over);
    // A top that stands clear of the ground around it squeezes the wind that goes over it.
    const crest = here > 60 ? smoothstep(60, 450, here - this.read(3, x, y)) * Math.exp(-over / 350) * fade : 0;
    const factor = (1 - MAX_SHELTER * shelter) * (1 + 0.3 * crest);
    // Air that follows the slope rises or sinks with it; higher up it does so less and less.
    const ahead = this.read(0, x + ue * 1000, y + un * 1000);
    const slope = ((ahead - before) / 2000) * smoothstep(60, 200, Math.max(here, before, ahead));
    return {
      factor,
      up: clamp(speed * factor * slope * Math.exp(-over / 700) * fade, -8, 8),
      gustMs: speed * (0.32 * shelter * (1 - shelter) + 0.03 * shelter),
    };
  }
}

/** The same map with cells twice as large. */
function halve(m: Level): Level {
  const cols = Math.ceil(m.cols / 2);
  const rows = Math.ceil(m.rows / 2);
  const h = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const r1 = Math.min(2 * r + 1, m.rows - 1);
      const c1 = Math.min(2 * c + 1, m.cols - 1);
      h[r * cols + c] = (m.h[2 * r * m.cols + 2 * c]! + m.h[2 * r * m.cols + c1]! + m.h[r1 * m.cols + 2 * c]! + m.h[r1 * m.cols + c1]!) / 4;
    }
  }
  return { h, cols, rows, cellM: m.cellM * 2 };
}
