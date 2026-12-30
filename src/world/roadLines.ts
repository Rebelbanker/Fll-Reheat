import { ROAD, ROAD_WIDTH_M, type RoadLine } from './roads';

// Turns the packed road lines into the centre lines the ground shader paints (src/render/roadMap.ts). Pure geometry, no graphics.

/** What a road looks like. The number is stored in the road map, so keep it below 8. */
export const ROAD_KIND = { main: 0, street: 1, gravel: 2, track: 3 } as const;

export function roadKind(l: Pick<RoadLine, 'cls' | 'paved'>): number {
  if (l.cls === ROAD.track) return ROAD_KIND.track;
  if (!l.paved) return ROAD_KIND.gravel;
  return l.cls <= ROAD.tertiary ? ROAD_KIND.main : ROAD_KIND.street;
}

/** Joins lines of the same class and surface that meet end to end with no third such line there, so a bend across the join is drawn as one curve. */
export function chainLines(lines: readonly RoadLine[]): RoadLine[] {
  const id = (l: RoadLine, end: 0 | 1): string => {
    const i = end === 0 ? 0 : l.xy.length - 2;
    return `${l.cls}:${l.paved ? 1 : 0}:${Math.round(l.xy[i]! * 2)}:${Math.round(l.xy[i + 1]! * 2)}`;
  };
  const ends = new Map<string, Array<{ line: number; end: 0 | 1 }>>();
  lines.forEach((l, line) => {
    for (const end of [0, 1] as const) {
      const k = id(l, end);
      const at = ends.get(k);
      if (at) at.push({ line, end });
      else ends.set(k, [{ line, end }]);
    }
  });
  const used = new Uint8Array(lines.length);
  const out: RoadLine[] = [];
  /** The points of the lines that carry on from one end of a line, in walking order, without the shared points. */
  const walk = (line: number, end: 0 | 1): number[] => {
    const pts: number[] = [];
    for (;;) {
      const at = ends.get(id(lines[line]!, end))!;
      if (at.length !== 2) return pts;
      const next = at[0]!.line === line && at[0]!.end === end ? at[1]! : at[0]!;
      if (used[next.line]) return pts;
      used[next.line] = 1;
      const xy = lines[next.line]!.xy;
      const n = xy.length / 2;
      for (let i = 1; i < n; i++) {
        const j = next.end === 0 ? i : n - 1 - i;
        pts.push(xy[j * 2]!, xy[j * 2 + 1]!);
      }
      line = next.line;
      end = next.end === 0 ? 1 : 0;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const l = lines[i]!;
    const after = walk(i, 1);
    const before = walk(i, 0);
    const xy = new Float32Array(before.length + l.xy.length + after.length);
    for (let k = 0; k < before.length; k += 2) {
      xy[before.length - 2 - k] = before[k]!;
      xy[before.length - 1 - k] = before[k + 1]!;
    }
    xy.set(l.xy, before.length);
    xy.set(after, before.length + l.xy.length);
    out.push({ ...l, xy });
  }
  return out;
}

/** A bend sharper than this (radians) is a real corner, such as a street corner, and stays one. */
const CORNER_RAD = 1.15;
/** A bend gentler than this is drawn straight. */
const STRAIGHT_RAD = 0.025;

/** Rounds the bends of a road: a curve through every map point (centripetal Catmull-Rom, which never loops), with extra points only where it turns. */
export function smoothRoad(xy: Float32Array): Float32Array {
  const px: number[] = [];
  const py: number[] = [];
  for (let i = 0; i < xy.length; i += 2) {
    const n = px.length;
    if (n > 0 && Math.hypot(xy[i]! - px[n - 1]!, xy[i + 1]! - py[n - 1]!) < 0.5) continue;
    px.push(xy[i]!);
    py.push(xy[i + 1]!);
  }
  const n = px.length;
  if (n < 3) return new Float32Array(px.flatMap((x, i) => [x, py[i]!]));
  const turn = (i: number): number => {
    if (i <= 0 || i >= n - 1) return 0;
    const a = Math.atan2(py[i]! - py[i - 1]!, px[i]! - px[i - 1]!);
    const b = Math.atan2(py[i + 1]! - py[i]!, px[i + 1]! - px[i]!);
    return Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
  };
  const out: number[] = [px[0]!, py[0]!];
  for (let i = 0; i < n - 1; i++) {
    const t1 = turn(i);
    const t2 = turn(i + 1);
    const x1 = px[i]!;
    const y1 = py[i]!;
    const x2 = px[i + 1]!;
    const y2 = py[i + 1]!;
    if (Math.max(t1 < CORNER_RAD ? t1 : 0, t2 < CORNER_RAD ? t2 : 0) > STRAIGHT_RAD) {
      // At a line's end or a real corner the curve leaves straight along this stretch.
      const free1 = i === 0 || t1 >= CORNER_RAD;
      const free2 = i === n - 2 || t2 >= CORNER_RAD;
      const x0 = free1 ? 2 * x1 - x2 : px[i - 1]!;
      const y0 = free1 ? 2 * y1 - y2 : py[i - 1]!;
      const x3 = free2 ? 2 * x2 - x1 : px[i + 2]!;
      const y3 = free2 ? 2 * y2 - y1 : py[i + 2]!;
      const d1 = Math.sqrt(Math.hypot(x1 - x0, y1 - y0));
      const d2 = Math.sqrt(Math.hypot(x2 - x1, y2 - y1));
      const d3 = Math.sqrt(Math.hypot(x3 - x2, y3 - y2));
      const m = (a: number, b: number, c: number, da: number, db: number): number => db * ((b - a) / da - (c - a) / (da + db) + (c - b) / db);
      const m1x = m(x0, x1, x2, d1, d2);
      const m1y = m(y0, y1, y2, d1, d2);
      const m2x = d2 * ((x2 - x1) / d2 - (x3 - x1) / (d2 + d3) + (x3 - x2) / d3);
      const m2y = d2 * ((y2 - y1) / d2 - (y3 - y1) / (d2 + d3) + (y3 - y2) / d3);
      const steps = Math.min(10, Math.max(2, Math.ceil(Math.max(t1, t2) / 0.1), Math.ceil((d2 * d2) / 40)));
      for (let k = 1; k < steps; k++) {
        const t = k / steps;
        const a = 2 * t * t * t - 3 * t * t + 1;
        const b = t * t * t - 2 * t * t + t;
        const c = -2 * t * t * t + 3 * t * t;
        const d = t * t * t - t * t;
        out.push(a * x1 + b * m1x + c * x2 + d * m2x, a * y1 + b * m1y + c * y2 + d * m2y);
      }
    }
    out.push(x2, y2);
  }
  return new Float32Array(out);
}

/** How far either side of a road's middle the map knows about it (m). */
export const ROAD_REACH_M = 20;
/** Where two roads overlap the bigger one is on top: each step in ROAD_KIND counts as this many metres of distance. The ground shader uses the same rule. */
export const ROAD_KIND_STEP_M = 0.7;
/** Within a road's own edges the distance counts this little, so of two roads of one kind the nearer middle wins. */
export const ROAD_INSIDE_SLOPE = 0.02;

export interface RoadStripData {
  /**
   * x east, z south, from the tile centre. y is the road's rank in the depth test from above: highest on the road itself (a main road above a street, a
   * street above a track), then falling with the distance from its edge, so elsewhere the road with the nearest edge wins.
   */
  positions: Float32Array;
  /** Distance to the left of the middle (m), direction of travel (radians, not wrapped), distance along (m), 8 x kind + half width (m). */
  road: Float32Array;
  indices: Uint32Array;
}

/** Flat strips, ROAD_REACH_M either side of each line, for drawing the road map from straight above. */
export function buildRoadStrips(lines: readonly RoadLine[], tileM: number): RoadStripData {
  const half = tileM / 2;
  const curves = lines.map((l) => smoothRoad(l.xy)).map((xy, i) => ({ xy, line: lines[i]! })).filter((c) => c.xy.length >= 4);
  let points = 0;
  for (const c of curves) points += c.xy.length / 2;
  const positions = new Float32Array(points * 15);
  const road = new Float32Array(points * 20);
  const indices = new Uint32Array((points - curves.length) * 24);
  let v = 0;
  let t = 0;
  for (const { xy, line } of curves) {
    const n = xy.length / 2;
    const kind = roadKind(line);
    const halfW = (ROAD_WIDTH_M[line.cls] ?? 4) / 2;
    const code = kind * 8 + halfW;
    const across = [-ROAD_REACH_M, -halfW, 0, halfW, ROAD_REACH_M];
    let s = 0;
    let angle = 0;
    for (let i = 0; i < n; i++) {
      const x = xy[i * 2]!;
      const y = xy[i * 2 + 1]!;
      const inX = i > 0 ? x - xy[i * 2 - 2]! : xy[2]! - x;
      const inY = i > 0 ? y - xy[i * 2 - 1]! : xy[3]! - y;
      const outX = i < n - 1 ? xy[i * 2 + 2]! - x : inX;
      const outY = i < n - 1 ? xy[i * 2 + 3]! - y : inY;
      const li = Math.hypot(inX, inY);
      const lo = Math.hypot(outX, outY);
      if (i > 0) s += li;
      let dx = inX / li + outX / lo;
      let dy = inY / li + outY / lo;
      const len = Math.hypot(dx, dy);
      if (len < 0.1) {
        dx = outX / lo;
        dy = outY / lo;
      } else {
        dx /= len;
        dy /= len;
      }
      const a = Math.atan2(dy, dx);
      angle = i === 0 ? a : angle + Math.atan2(Math.sin(a - angle), Math.cos(a - angle));
      // Lengthen the corner points so the strip keeps its width round a bend.
      const mitre = Math.min(1.6, 1 / Math.max(0.3, (dx * outX + dy * outY) / lo));
      // The ends reach a metre further, so two roads that only meet end to end leave no gap.
      const over = i === 0 ? -1 : i === n - 1 ? 1 : 0;
      for (const u of across) {
        positions[v * 3] = x - half - dy * u * mitre + dx * over;
        positions[v * 3 + 1] = -Math.max(Math.abs(u) - halfW, 0) - Math.abs(u) * ROAD_INSIDE_SLOPE - kind * ROAD_KIND_STEP_M;
        positions[v * 3 + 2] = -(y - half + dx * u * mitre + dy * over);
        road[v * 4] = u;
        road[v * 4 + 1] = angle;
        road[v * 4 + 2] = s;
        road[v * 4 + 3] = code;
        v++;
      }
      if (i < n - 1) {
        const b = v - 5;
        for (let k = 0; k < 4; k++) {
          indices[t++] = b + k;
          indices[t++] = b + 5 + k;
          indices[t++] = b + k + 1;
          indices[t++] = b + k + 1;
          indices[t++] = b + 5 + k;
          indices[t++] = b + 6 + k;
        }
      }
    }
  }
  return { positions, road, indices };
}

/** A gap in the water shorter than this (m) does not end a bridge. */
const BRIDGE_JOIN_M = 40;
/** How far a bridge reaches onto dry land at each end (m). */
const BRIDGE_ABUTMENT_M = 12;

/**
 * The stretches of a road that cross water, as bridge lines of their own. The map's own bridge flag marks the whole road that has a bridge somewhere on it
 * (a third of the length of the main roads), so it cannot say where the bridge is. `wet` takes metres from the tile's west and south edge.
 */
export function waterCrossings(line: RoadLine, wet: (x: number, y: number) => boolean): RoadLine[] {
  const xy = smoothRoad(line.xy);
  const n = xy.length / 2;
  const s = new Float64Array(n);
  for (let i = 1; i < n; i++) s[i] = s[i - 1]! + Math.hypot(xy[i * 2]! - xy[i * 2 - 2]!, xy[i * 2 + 1]! - xy[i * 2 - 1]!);
  const total = s[n - 1]!;
  const at = (d: number): [number, number] => {
    let i = 1;
    while (i < n - 1 && s[i]! < d) i++;
    const f = Math.min(1, Math.max(0, (d - s[i - 1]!) / Math.max(s[i]! - s[i - 1]!, 1e-6)));
    return [xy[i * 2 - 2]! + (xy[i * 2]! - xy[i * 2 - 2]!) * f, xy[i * 2 - 1]! + (xy[i * 2 + 1]! - xy[i * 2 - 1]!) * f];
  };
  const spans: Array<[number, number]> = [];
  for (let d = 0; d <= total; d += 6) {
    if (!wet(...at(d))) continue;
    const last = spans[spans.length - 1];
    if (last && d - last[1] <= BRIDGE_JOIN_M) last[1] = d;
    else spans.push([d, d]);
  }
  return spans.map(([a, b]) => {
    const from = Math.max(0, a - BRIDGE_ABUTMENT_M);
    const to = Math.min(total, b + BRIDGE_ABUTMENT_M);
    const pts: number[] = [...at(from)];
    for (let i = 0; i < n; i++) if (s[i]! > from + 5 && s[i]! < to - 5) pts.push(xy[i * 2]!, xy[i * 2 + 1]!);
    pts.push(...at(to));
    return { ...line, bridge: true, xy: new Float32Array(pts) };
  }).filter((l) => l.xy.length >= 4);
}

const INDEX_CELL_M = 32;

/** Answers "is this spot on a road?" for one tile, so rocks and bushes are not put on the asphalt. Metres from the tile's west and south edge. */
export class RoadIndex {
  private cells = new Map<number, number[]>();
  private segments: Float32Array;

  constructor(lines: readonly RoadLine[], private marginM = 1.5) {
    const seg: number[] = [];
    for (const l of lines) {
      const reach = (ROAD_WIDTH_M[l.cls] ?? 4) / 2 + marginM;
      const xy = smoothRoad(l.xy);
      for (let i = 2; i < xy.length; i += 2) {
        const id = seg.length / 5;
        const [ax, ay, bx, by] = [xy[i - 2]!, xy[i - 1]!, xy[i]!, xy[i + 1]!];
        seg.push(ax, ay, bx, by, reach);
        const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / (INDEX_CELL_M / 2)) + 1;
        const seen = new Set<number>();
        for (let k = 0; k <= steps; k++) {
          const x = ax + ((bx - ax) * k) / steps;
          const y = ay + ((by - ay) * k) / steps;
          for (const [dx, dy] of [[-reach, -reach], [reach, -reach], [-reach, reach], [reach, reach]] as const) seen.add(this.cell(x + dx, y + dy));
        }
        for (const c of seen) {
          const at = this.cells.get(c);
          if (at) at.push(id);
          else this.cells.set(c, [id]);
        }
      }
    }
    this.segments = new Float32Array(seg);
  }

  private cell(x: number, y: number): number {
    return (Math.floor(y / INDEX_CELL_M) + 1) * 4096 + Math.floor(x / INDEX_CELL_M) + 1;
  }

  has(x: number, y: number): boolean {
    const s = this.segments;
    for (const id of this.cells.get(this.cell(x, y)) ?? []) {
      const o = id * 5;
      const dx = s[o + 2]! - s[o]!;
      const dy = s[o + 3]! - s[o + 1]!;
      const t = Math.min(1, Math.max(0, ((x - s[o]!) * dx + (y - s[o + 1]!) * dy) / Math.max(dx * dx + dy * dy, 1e-6)));
      if (Math.hypot(x - s[o]! - dx * t, y - s[o + 1]! - dy * t) < s[o + 4]!) return true;
    }
    return false;
  }
}
