import type { RunwaySurface } from '../sim';

// The layout of an airfield beyond its runways: taxiways, ramps, painted lines, hangars and the places aircraft park. One file per airfield in
// content/airfield-layouts/, made by tools/world/build_airfield_layouts.py (today's map, and aerial photos of 1985 and 1986 for the big fields).
// Pure data and geometry: the simulation asks what is paved, the scenery asks what to draw and what to keep clear.

export type PavementKind = 'asphalt' | 'concrete' | 'gravel' | 'old';
export type AirfieldBuildingKind = 'hangar' | 'arch' | 'block' | 'terminal' | 'tower' | 'watertower' | 'radome' | 'tank' | 'shell' | 'shelter';
export type StandSize = 'fighter' | 'heavy' | 'alert' | 'helicopter';

/** All rings and lines are x0, y0, x1, y1, ... in map metres (east, north). Directions are compass degrees. */
export interface Pavement {
  /** 'old' is a closed wartime strip: still hard, no longer kept up. */
  kind: PavementKind;
  ring: number[];
  holes?: number[][];
  /** Which way the concrete slabs lie. */
  axisDeg?: number;
}

export interface AirfieldBuilding {
  kind: AirfieldBuildingKind;
  x: number;
  y: number;
  len: number;
  wid: number;
  h: number;
  /** Direction of the long side. */
  brg: number;
  wall: string;
  roof: string;
  /** The side the hangar doors are on. */
  doors?: number;
  /** Separate halls side by side along the long side, each with its own door. */
  bays?: number;
}

export interface AirfieldStand {
  x: number;
  y: number;
  hdg: number;
  size: StandSize;
}

export interface AirfieldLayout {
  schemaVersion: number;
  id: string;
  source: string;
  pavements: Pavement[];
  /** Taxiway centre lines, painted yellow. */
  centreLines: Array<{ widthM: number; xy: number[] }>;
  /** Holding positions: `hdg` points at the runway. */
  holds: Array<{ x: number; y: number; hdg: number; widthM: number }>;
  buildings: AirfieldBuilding[];
  stands: AirfieldStand[];
  /** x, y of the map's buildings that were not there in 1986 or are drawn from `buildings` instead. */
  hideBuildings: number[];
  /** Posts of the 64 m height map (steps east and south of its north-west corner, metres) without the humps the survey made of large hangars. */
  levels: number[];
  /** Closed runways, marked with a cross at each end. */
  closedStrips?: Array<{ widthM: number; xy: number[] }>;
  /** Areas where today's roads did not exist in 1986. */
  clearRoads?: number[][];
}

/** Direction (east, north) of a compass bearing. */
export function bearingVector(deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [Math.sin(a), Math.cos(a)];
}

/** The four corners of a building's footprint, `grow` metres larger on every side. */
export function buildingRing(b: Pick<AirfieldBuilding, 'x' | 'y' | 'len' | 'wid' | 'brg'>, grow = 0): number[] {
  const [ux, uy] = bearingVector(b.brg);
  const l = b.len / 2 + grow;
  const w = b.wid / 2 + grow;
  const at = (u: number, v: number): [number, number] => [b.x + ux * u + uy * v, b.y + uy * u - ux * v];
  return [...at(-l, -w), ...at(l, -w), ...at(l, w), ...at(-l, w)];
}

export function insideRing(ring: readonly number[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const yi = ring[i + 1]!;
    const yj = ring[j + 1]!;
    if (yi > y !== yj > y && x < ((ring[j]! - ring[i]!) * (y - yi)) / (yj - yi) + ring[i]!) inside = !inside;
  }
  return inside;
}

interface Shape {
  kind: PavementKind | 'building';
}

interface Cell {
  /** Whether the cell's reference point is inside each shape that comes near the cell. */
  centre: Map<number, boolean>;
  /** x0, y0, x1, y1, shape, ... of the outlines near the cell. */
  edges: number[];
}

const CELL_M = 64;
/** Outlines up to this far outside a cell are kept in it, so distances are exact up to here. */
export const LAYOUT_REACH_M = 48;
/** Up to this far outside paving and buildings the drawn ground is the ground the game rolls on. */
const LEVEL_M = 24;

/**
 * What lies at a point, for many airfields at once and fast enough for the wheels of every aircraft and the placing of grass. The area is cut into
 * squares; each remembers the outlines near it and what its middle stands on, so a point is told apart by counting the outlines on the way there.
 */
export class LayoutIndex {
  private cells = new Map<number, Cell>();
  private shapes: Shape[] = [];

  constructor(layouts: readonly AirfieldLayout[]) {
    for (const l of layouts) {
      for (const p of l.pavements) this.add(p.kind, [p.ring, ...(p.holes ?? [])]);
      for (const b of l.buildings) this.add('building', [buildingRing(b)]);
    }
  }

  private static key(i: number, j: number): number {
    return (i + 16384) * 32768 + (j + 16384);
  }

  /** The reference point is off the middle by an odd amount, so that it does not fall on a drawn line. */
  private static ref(i: number): number {
    return (i + 0.5) * CELL_M + 0.137;
  }

  private add(kind: Shape['kind'], rings: readonly number[][]): void {
    const id = this.shapes.push({ kind }) - 1;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const outer = rings[0]!;
    for (let k = 0; k < outer.length; k += 2) {
      x0 = Math.min(x0, outer[k]!);
      x1 = Math.max(x1, outer[k]!);
      y0 = Math.min(y0, outer[k + 1]!);
      y1 = Math.max(y1, outer[k + 1]!);
    }
    const c = (v: number): number => Math.floor(v / CELL_M);
    const cell = (i: number, j: number): Cell => {
      const k = LayoutIndex.key(i, j);
      let e = this.cells.get(k);
      if (!e) this.cells.set(k, (e = { centre: new Map(), edges: [] }));
      return e;
    };
    for (let i = c(x0 - LAYOUT_REACH_M); i <= c(x1 + LAYOUT_REACH_M); i++) {
      for (let j = c(y0 - LAYOUT_REACH_M); j <= c(y1 + LAYOUT_REACH_M); j++) {
        const rx = LayoutIndex.ref(i);
        const ry = LayoutIndex.ref(j);
        let inside = false;
        for (const r of rings) if (insideRing(r, rx, ry)) inside = !inside;
        const near: number[] = [];
        for (const r of rings) {
          for (let k = 0, p = r.length - 2; k < r.length; p = k, k += 2) {
            if (segmentDistance(rx, ry, r[p]!, r[p + 1]!, r[k]!, r[k + 1]!) < CELL_M * 0.71 + LAYOUT_REACH_M) near.push(r[p]!, r[p + 1]!, r[k]!, r[k + 1]!, id);
          }
        }
        if (!inside && near.length === 0) continue;
        const e = cell(i, j);
        e.centre.set(id, inside);
        for (const v of near) e.edges.push(v);
      }
    }
  }

  /** What is at a point: a building, the best paving there, or null for open ground. */
  at(x: number, y: number): Shape['kind'] | null {
    const i = Math.floor(x / CELL_M);
    const j = Math.floor(y / CELL_M);
    const cell = this.cells.get(LayoutIndex.key(i, j));
    if (!cell) return null;
    const rx = LayoutIndex.ref(i);
    const ry = LayoutIndex.ref(j);
    const flips = new Set<number>();
    const e = cell.edges;
    for (let k = 0; k < e.length; k += 5) {
      if (crosses(rx, ry, x, y, e[k]!, e[k + 1]!, e[k + 2]!, e[k + 3]!)) {
        const id = e[k + 4]!;
        if (!flips.delete(id)) flips.add(id);
      }
    }
    let best: Shape['kind'] | null = null;
    for (const [id, centre] of cell.centre) {
      if (centre === flips.has(id)) continue;
      const kind = this.shapes[id]!.kind;
      if (kind === 'building') return kind;
      if (best === null || best === 'gravel' || best === 'old') best = kind;
    }
    return best;
  }

  /** Distance to the nearest paving or building: 0 or less on it, Infinity when more than LAYOUT_REACH_M away. */
  distance(x: number, y: number): number {
    const cell = this.cells.get(LayoutIndex.key(Math.floor(x / CELL_M), Math.floor(y / CELL_M)));
    if (!cell) return Infinity;
    let d = Infinity;
    const e = cell.edges;
    for (let k = 0; k < e.length; k += 5) d = Math.min(d, segmentDistance(x, y, e[k]!, e[k + 1]!, e[k + 2]!, e[k + 3]!));
    if (this.at(x, y) !== null) return Number.isFinite(d) ? -d : -LAYOUT_REACH_M;
    return d <= LAYOUT_REACH_M ? d : Infinity;
  }

  /**
   * Eases the fine heights of a map tile (rows north first, columns west first) into the ground the game rolls on, `base`, wherever there is paving or
   * a building. Those heights come from a survey that still holds the bumps of what stood there, and they would come up through the paving.
   */
  level(h: Float32Array, posts: number, stepM: number, west: number, north: number, base: (x: number, y: number) => number): void {
    const span = (posts - 1) * stepM;
    const c = (v: number): number => Math.floor(v / CELL_M);
    for (let ci = c(west); ci <= c(west + span); ci++) {
      for (let cj = c(north - span); cj <= c(north); cj++) {
        if (!this.cells.has(LayoutIndex.key(ci, cj))) continue;
        const i1 = Math.min(posts - 1, Math.ceil(((ci + 1) * CELL_M - west) / stepM) - 1);
        const j1 = Math.min(posts - 1, Math.floor((north - cj * CELL_M) / stepM));
        for (let j = Math.max(0, Math.floor((north - (cj + 1) * CELL_M) / stepM) + 1); j <= j1; j++) {
          for (let i = Math.max(0, Math.ceil((ci * CELL_M - west) / stepM)); i <= i1; i++) {
            const x = west + i * stepM;
            const y = north - j * stepM;
            const t = Math.min(1, Math.max(0, (LAYOUT_REACH_M - this.distance(x, y)) / (LAYOUT_REACH_M - LEVEL_M)));
            if (t === 0) continue;
            const k = j * posts + i;
            h[k] = h[k]! + (base(x, y) - h[k]!) * t * t * (3 - 2 * t);
          }
        }
      }
    }
  }

  /** The surface the wheels roll on, or null off the paving. */
  pavingAt(x: number, y: number): RunwaySurface | null {
    const k = this.at(x, y);
    return k === null || k === 'building' ? null : k === 'gravel' ? 'gravel' : 'asphalt';
  }
}

export function segmentDistance(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
}

function crosses(px: number, py: number, qx: number, qy: number, ax: number, ay: number, bx: number, by: number): boolean {
  const side = (ox: number, oy: number, dx: number, dy: number, x: number, y: number): boolean => (dx - ox) * (y - oy) - (dy - oy) * (x - ox) > 0;
  return side(px, py, qx, qy, ax, ay) !== side(px, py, qx, qy, bx, by) && side(ax, ay, bx, by, px, py) !== side(ax, ay, bx, by, qx, qy);
}

/** The buildings of a tile without those the airfield layouts replace. `points`: x, y pairs in map metres. */
export function withoutBuildings<T extends { n: number; x: Uint16Array; y: Uint16Array }>(tile: T, west: number, north: number, points: readonly number[]): T {
  const drop = new Set<number>();
  for (let k = 0; k < points.length; k += 2) {
    const px = (points[k]! - west) * 5;
    const py = (north - points[k + 1]!) * 5;
    if (px < -2 || py < -2 || px > 65537 || py > 65537) continue;
    for (let i = 0; i < tile.n; i++) if (Math.abs(tile.x[i]! - px) < 2 && Math.abs(tile.y[i]! - py) < 2) drop.add(i);
  }
  if (drop.size === 0) return tile;
  const out: Record<string, unknown> = { ...tile, n: tile.n - drop.size };
  for (const [name, v] of Object.entries(tile) as Array<[string, unknown]>) {
    if (v instanceof Uint16Array || v instanceof Uint8Array) out[name] = v.filter((_: number, i: number) => !drop.has(i));
  }
  return out as T;
}

/** The parts of a road line outside the given areas. `west`, `south`: the corner its points are measured from. */
export function roadOutside<T extends { xy: Float32Array }>(line: T, west: number, south: number, areas: readonly number[][]): T[] {
  areas = areas.filter((a) => Math.abs(a[0]! - west) < 26000 && Math.abs(a[1]! - south) < 26000);
  if (areas.length === 0) return [line];
  const n = line.xy.length / 2;
  const x = (k: number): number => line.xy[k * 2]!;
  const y = (k: number): number => line.xy[k * 2 + 1]!;
  const hidden = (px: number, py: number): boolean => areas.some((a) => insideRing(a, px + west, py + south));
  let any = false;
  const parts: number[][] = [];
  let cur: number[] = [];
  const add = (px: number, py: number): void => {
    if (hidden(px, py)) {
      any = true;
      if (cur.length >= 4) parts.push(cur);
      cur = [];
    } else cur.push(px, py);
  };
  add(x(0), y(0));
  for (let k = 1; k < n; k++) {
    // Long stretches are looked at every 20 m, so a road is cut close to the edge of the area.
    const steps = Math.max(1, Math.ceil(Math.hypot(x(k) - x(k - 1), y(k) - y(k - 1)) / 20));
    for (let s = 1; s <= steps; s++) add(x(k - 1) + ((x(k) - x(k - 1)) * s) / steps, y(k - 1) + ((y(k) - y(k - 1)) * s) / steps);
  }
  if (!any) return [line];
  if (cur.length >= 4) parts.push(cur);
  return parts.map((p) => ({ ...line, xy: new Float32Array(p) }));
}

/** Metres an aircraft on a stand needs from its middle to the next one's. */
const HALF_SPAN_M: Record<string, number> = {
  'an-22': 32, 'il-76md': 26, 'e-3a': 23, 'c-141b': 25, 'vc10-c1': 23, 'c-130h': 21, 'an-12': 20, 'p-3c': 16, 'mi-8': 11, 'mi-24v': 9, 'hh-3e': 10, tsr2: 8,
};
export const halfSpanM = (aircraftId: string): number => HALF_SPAN_M[aircraftId] ?? 7;
const SIZE_ORDER: Record<StandSize, readonly StandSize[]> = {
  fighter: ['fighter', 'helicopter', 'heavy'],
  alert: ['alert', 'fighter'],
  heavy: ['heavy', 'fighter'],
  helicopter: ['helicopter', 'fighter', 'heavy'],
};

/** Where the alert pair stands: the first alert stands, or at a field without any the last two of a ramp that has room for more. */
export function alertStands(stands: readonly AirfieldStand[]): readonly AirfieldStand[] {
  const alert = stands.filter((s) => s.size === 'alert');
  return alert.length > 0 ? alert.slice(0, 2) : stands.length >= 4 ? stands.slice(-2) : [];
}

/** Where a second pair waits that is not quite as ready: two other fighter stands, or none where the field has no such stands. */
export function secondAlertStands(stands: readonly AirfieldStand[]): readonly AirfieldStand[] {
  const first = alertStands(stands);
  const free = stands.filter((s) => s.size === 'fighter' && !first.includes(s));
  return free.length >= 2 ? free.slice(-2) : [];
}

/** Hands out an airfield's stands one by one, so that two aircraft never stand on or in each other. */
export class StandPlan {
  private taken: Array<{ x: number; y: number; half: number }> = [];

  private readonly stands: readonly AirfieldStand[];

  /** The alert pair's own stands are kept free for it. */
  constructor(stands: readonly AirfieldStand[]) {
    const alert = alertStands(stands);
    this.stands = stands.filter((s) => !alert.includes(s));
  }

  /** Something already stands here. */
  occupy(x: number, y: number, half: number): void {
    this.taken.push({ x, y, half });
  }

  isFree(x: number, y: number, half: number): boolean {
    return !this.taken.some((t) => Math.hypot(t.x - x, t.y - y) < t.half + half + 3);
  }

  take(aircraftId: string, size: StandSize): AirfieldStand | null {
    const half = halfSpanM(aircraftId);
    for (const want of SIZE_ORDER[size]) {
      for (const s of this.stands) {
        if (s.size !== want || !this.isFree(s.x, s.y, half)) continue;
        this.taken.push({ x: s.x, y: s.y, half });
        return s;
      }
    }
    return null;
  }
}

export function standSizeFor(aircraftId: string): StandSize {
  const half = halfSpanM(aircraftId);
  return half >= 15 ? 'heavy' : /^(mi-|hh-)/.test(aircraftId) ? 'helicopter' : 'fighter';
}
