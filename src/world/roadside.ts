import { GROUND } from './landcover';
import { ROAD, ROAD_WIDTH_M, type RoadLine } from './roads';

// Where fences, power lines and road marker posts stand: pure rules, no graphics, so they can be tested directly.
//
// Along the roads: sheep fences in farm country, wooden power lines beside some of the through roads, and the yellow marker posts that show the edge of
// the road in snow. In cultivated land also straight fences that divide it into fields. Everything follows from the place itself, so it is the same
// on every flight.

export const ROADSIDE_CELL_M = 400;

export const POST = { fence: 0, marker: 1, pole: 2, lamp: 3, car: 4 } as const;
export type PostKind = (typeof POST)[keyof typeof POST];

/** Metres between posts. */
export const FENCE_STEP_M = 5;
export const MARKER_STEP_M = 50;
export const POLE_STEP_M = 62;
export const LAMP_STEP_M = 38;
/** One place to park. */
export const CAR_STEP_M = 6.5;

/** Heights in metres above the ground: fence post, marker post, power pole, street lamp; the last is a parked car. */
export const POST_HEIGHT_M = [1.15, 1.05, 9.2, 7.4, 1.4] as const;

/** One row of posts, already spaced: x0, y0, x1, y1, ... in metres. Fences and power lines are strung with wire from each post to the next. */
export interface PostRow {
  kind: PostKind;
  xy: number[];
}

function hash(a: number, b: number, c: number): number {
  let h = (Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Points every `step` metres along a line, moved `offset` metres to its right (negative = left). */
export function offsetPoints(xy: ArrayLike<number>, step: number, offset: number): number[] {
  const out: number[] = [];
  let next = step / 2;
  let run = 0;
  for (let i = 2; i < xy.length; i += 2) {
    const dx = xy[i]! - xy[i - 2]!;
    const dy = xy[i + 1]! - xy[i - 1]!;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    for (; next <= run + len; next += step) {
      const t = (next - run) / len;
      out.push(xy[i - 2]! + dx * t + (dy / len) * offset, xy[i - 1]! + dy * t - (dx / len) * offset);
    }
    run += len;
  }
  return out;
}

/** The post rows beside one road, in the same metres as the road's points. `seedX`, `seedY` tell roads of different map tiles apart. */
export function rowsAlongRoad(line: RoadLine, seedX: number, seedY: number): PostRow[] {
  const { cls, xy } = line;
  if (xy.length < 4 || cls > ROAD.unclassified) return [];
  const half = (ROAD_WIDTH_M[cls] ?? 5) / 2;
  const sx = Math.round(seedX + xy[0]!);
  const sy = Math.round(seedY + xy[1]!);
  const rows: PostRow[] = [];
  if (cls >= ROAD.secondary) {
    // Streets in towns (postAllowed keeps both out of the country): lamps along the right-hand side, cars parked along both.
    rows.push({ kind: POST.lamp, xy: offsetPoints(xy, LAMP_STEP_M, half + 0.9) });
    if (cls >= ROAD.residential) {
      for (const side of [-1, 1]) {
        const places = offsetPoints(xy, CAR_STEP_M, side * (half - 0.6));
        const parked: number[] = [];
        for (let i = 0; i < places.length; i += 2) if (hash(sx + i, sy, 61 + side) < 0.2) parked.push(places[i]!, places[i + 1]!);
        rows.push({ kind: POST.car, xy: parked });
      }
    }
    if (cls === ROAD.residential) return rows.filter((r) => r.xy.length > 0);
  }
  for (const side of [-1, 1]) {
    // Fences run for a few hundred metres, then there is a gap.
    const fence = offsetPoints(xy, FENCE_STEP_M, side * (half + 8.5));
    for (let at = 0, k = 0; at < fence.length / 2; k++) {
      const posts = 40 + Math.floor(hash(sx, sy, 17 + k * 3 + side) * 140);
      if (hash(sx, sy, 911 + k * 5 + side) < 0.62) rows.push({ kind: POST.fence, xy: fence.slice(at * 2, (at + posts) * 2) });
      at += posts;
    }
    if (cls <= ROAD.secondary) rows.push({ kind: POST.marker, xy: offsetPoints(xy, MARKER_STEP_M, side * (half + 1.0)) });
  }
  if (cls >= ROAD.primary && hash(sx, sy, 5) < 0.5) rows.push({ kind: POST.pole, xy: offsetPoints(xy, POLE_STEP_M, (hash(sx, sy, 7) < 0.5 ? -1 : 1) * (half + 17)) });
  return rows.filter((r) => r.xy.length >= 4 || (r.xy.length > 0 && r.kind !== POST.fence && r.kind !== POST.pole));
}

/** Metres between field fences, and the size of the squares of land that share one fence direction. */
const FIELD_M = 170;
const FIELD_BLOCK_M = 2400;

/**
 * Straight fences between fields, for one cell of `ROADSIDE_CELL_M`. Every block of land has its own direction. Rows are cut where the land is not
 * farmed, by the caller, with the same rule as for roads.
 */
export function rowsInFields(x0: number, y0: number, groundAt: (x: number, y: number) => number): PostRow[] {
  const mid = groundAt(x0 + ROADSIDE_CELL_M / 2, y0 + ROADSIDE_CELL_M / 2);
  let farmed = mid === GROUND.field ? 1 : 0;
  for (const [u, v] of [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]] as const) if (groundAt(x0 + u * ROADSIDE_CELL_M, y0 + v * ROADSIDE_CELL_M) === GROUND.field) farmed++;
  if (farmed === 0) return [];
  const bx = Math.floor((x0 + ROADSIDE_CELL_M / 2) / FIELD_BLOCK_M);
  const by = Math.floor((y0 + ROADSIDE_CELL_M / 2) / FIELD_BLOCK_M);
  const turn = hash(bx, by, 31) * Math.PI;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const rows: PostRow[] = [];
  const cx = x0 + ROADSIDE_CELL_M / 2;
  const cy = y0 + ROADSIDE_CELL_M / 2;
  const reach = ROADSIDE_CELL_M * 0.72;
  for (const [ax, ay, salt, gap] of [[c, s, 41, FIELD_M], [-s, c, 43, FIELD_M * 1.7]] as const) {
    const across = -cx * ay + cy * ax;
    const along = cx * ax + cy * ay;
    for (let n = Math.ceil((across - reach) / gap); n * gap < across + reach; n++) {
      if (hash(n, bx * 77 + by, salt) < 0.3) continue;
      const xy: number[] = [];
      for (let q = Math.ceil((along - reach) / FENCE_STEP_M); q * FENCE_STEP_M < along + reach; q++) {
        const x = ax * q * FENCE_STEP_M - ay * n * gap;
        const y = ay * q * FENCE_STEP_M + ax * n * gap;
        // The post on the cell's far edge is shared with the next cell, so the wire goes on without a gap.
        if (x >= x0 - FENCE_STEP_M * Math.abs(ax) && x < x0 + ROADSIDE_CELL_M && y >= y0 - FENCE_STEP_M * Math.abs(ay) && y < y0 + ROADSIDE_CELL_M) xy.push(x, y);
      }
      if (xy.length >= 4) rows.push({ kind: POST.fence, xy });
    }
  }
  return rows;
}

/** Whether a post of this kind may stand on ground of this class, height and slope. */
export function postAllowed(kind: PostKind, ground: number, height: number, slope: number, inField: boolean): boolean {
  if (height <= 1.5 || slope > 0.45 || ground === GROUND.water) return false;
  if (inField) return ground === GROUND.field;
  if (kind === POST.marker) return true;
  if (kind === POST.lamp || kind === POST.car) return ground === GROUND.built;
  if (ground === GROUND.built || ground === GROUND.forest) return kind === POST.pole;
  if (kind === POST.pole) return height < 420;
  return height < 260 && ground !== GROUND.snow && ground !== GROUND.bare;
}
