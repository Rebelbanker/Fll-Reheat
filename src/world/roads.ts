import { inflate } from './blobs';
import type { WorldGrid } from './grid';

// The road network, cut into tiles (tools/world/build_roads.py). Lines are clipped exactly on tile edges, simplified to a metre, and
// stored in quarter-metre steps from the tile's west and south edge.

export const ROAD_QUANT = 4;

export const ROAD = {
  trunk: 1,
  primary: 2,
  secondary: 3,
  tertiary: 4,
  residential: 5,
  unclassified: 6,
  service: 7,
  track: 8,
} as const;

export interface RoadLine {
  cls: number;
  paved: boolean;
  bridge: boolean;
  /** Points as east, north metres from the tile's west and south edge: x0, y0, x1, y1, ... */
  xy: Float32Array;
}

/** Road widths in metres (the paved or graded part, not counting verges). */
export const ROAD_WIDTH_M = [0, 8.5, 7.5, 7, 6, 5.5, 5, 4, 3.5];

/** Roads of this class and above (trunk to tertiary) are drawn out to the full road range; streets and tracks only close up. */
export function isMajorRoad(cls: number): boolean {
  return cls <= ROAD.tertiary;
}

/** The road pack: u32 header length, JSON header {"tiles": {"tx_ty": [offset, length]}}, then the zlib blobs back to back. */
export function parseRoadPack(bytes: Uint8Array, grid: WorldGrid): Map<number, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLen))) as { tiles: Record<string, [number, number]> };
  const base = 4 + headerLen;
  const out = new Map<number, Uint8Array>();
  for (const [name, [offset, length]] of Object.entries(header.tiles)) {
    const [tx, ty] = name.split('_').map(Number) as [number, number];
    out.set(grid.key(tx, ty), bytes.subarray(base + offset, base + offset + length));
  }
  return out;
}

/** Unpacks one tile's road lines. */
export async function decodeRoads(packed: Uint8Array): Promise<RoadLine[]> {
  const raw = await inflate(packed);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let at = 0;
  const lines = view.getUint16(at, true);
  at += 2;
  const out: RoadLine[] = [];
  for (let i = 0; i < lines; i++) {
    const cls = view.getUint8(at);
    const flags = view.getUint8(at + 1);
    const n = view.getUint16(at + 2, true);
    at += 4;
    const xy = new Float32Array(n * 2);
    for (let k = 0; k < n * 2; k++) {
      xy[k] = view.getUint16(at, true) / ROAD_QUANT;
      at += 2;
    }
    out.push({ cls, paved: (flags & 1) !== 0, bridge: (flags & 2) !== 0, xy });
  }
  return out;
}

export interface RoadMeshData {
  /** Three.js axes (x east, y up, z south) relative to the tile centre. */
  positions: Float32Array;
  /** Texture coordinates: across the ribbon 0 / 0.25 / 0.75 / 1 (verge edge, road edge, road edge, verge edge), along in repeats. */
  uvs: Float32Array;
  /** 0 at the outer edge of the verge, 1 on the road: the verge fades into the photo. */
  alpha: Float32Array;
  indices: Uint32Array;
}

export const VERGE_M = 1.6;
const ACROSS_U = [0, 0.25, 0.75, 1];
/** One texture tile along the road is this long (it holds one centre-line dash and its gap). */
export const ROAD_TEXTURE_LENGTH_M = 12;
/** Longest stretch of road between two ribbon points: the ribbon follows the ground at least this finely. */
export const ROAD_STEP_M = 28;
const MIN_POINT_M = 5;
/** Metres a road is lifted above the ground. Higher classes sit a little higher, so where two roads overlap the major one wins. */
export function roadLift(cls: number): number {
  return 0.34 - 0.025 * cls;
}

/**
 * Turns road lines into ribbon meshes lying on the ground. Each ribbon has four points across (verge, road edge, road edge, verge)
 * and a point every ROAD_STEP_M or sooner along. `ground(x, y)` gives the ground height in metres at a point given as metres east
 * and north of the TILE CENTRE. A bridge keeps a straight line between its two ends, so it spans a gully instead of sagging into it.
 */
export function buildRoadMesh(lines: RoadLine[], tileM: number, ground: (x: number, y: number) => number): RoadMeshData {
  const half = tileM / 2;
  // Count first so the arrays can be allocated once.
  type Pt = { x: number; y: number; h: number; s: number };
  const strips: Array<{ pts: Pt[]; line: RoadLine }> = [];
  let vertices = 0;
  let triangles = 0;
  for (const line of lines) {
    const n = line.xy.length / 2;
    if (n < 2) continue;
    const pts: Pt[] = [];
    let s = 0;
    let px = line.xy[0]! - half;
    let py = line.xy[1]! - half;
    pts.push({ x: px, y: py, h: ground(px, py), s: 0 });
    for (let i = 1; i < n; i++) {
      const x1 = line.xy[i * 2]! - half;
      const y1 = line.xy[i * 2 + 1]! - half;
      const seg = Math.hypot(x1 - px, y1 - py);
      if (seg < 0.01) continue;
      // Corners closer than this to the last kept point are dropped: a bend a few metres long is invisible from an aircraft and costs triangles.
      if (seg < MIN_POINT_M && i < n - 1) continue;
      const parts = Math.max(1, Math.ceil(seg / ROAD_STEP_M));
      for (let k = 1; k <= parts; k++) {
        const f = k / parts;
        const x = px + (x1 - px) * f;
        const y = py + (y1 - py) * f;
        pts.push({ x, y, h: ground(x, y), s: s + seg * f });
      }
      s += seg;
      px = x1;
      py = y1;
    }
    if (pts.length < 2) continue;
    if (line.bridge) {
      const aH = pts[0]!.h;
      const bH = pts[pts.length - 1]!.h;
      const length = Math.max(pts[pts.length - 1]!.s, 1e-6);
      for (const p of pts) p.h = aH + ((bH - aH) * p.s) / length + 0.6;
    }
    strips.push({ pts, line });
    vertices += pts.length * 4;
    triangles += (pts.length - 1) * 6;
  }
  const positions = new Float32Array(vertices * 3);
  const uvs = new Float32Array(vertices * 2);
  const alpha = new Float32Array(vertices);
  const indices = new Uint32Array(triangles * 3);
  let v = 0;
  let t = 0;
  for (const { pts, line } of strips) {
    const w = (ROAD_WIDTH_M[line.cls] ?? 4) / 2;
    const lift = roadLift(line.cls);
    const outer = w + VERGE_M;
    const base = v;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      const a = pts[Math.max(i - 1, 0)]!;
      const b = pts[Math.min(i + 1, pts.length - 1)]!;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      // Left of the direction of travel: (-dy, dx).
      const lx = -dy;
      const ly = dx;
      const across = [-outer, -w, w, outer];
      for (let k = 0; k < 4; k++) {
        const o = across[k]!;
        const x = p.x + lx * o;
        const y = p.y + ly * o;
        positions[v * 3] = x;
        positions[v * 3 + 1] = p.h + lift;
        positions[v * 3 + 2] = -y;
        uvs[v * 2] = ACROSS_U[k]!;
        uvs[v * 2 + 1] = p.s / ROAD_TEXTURE_LENGTH_M;
        alpha[v] = k === 0 || k === 3 ? 0 : 1;
        v++;
      }
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = base + i * 4;
      const b = a + 4;
      for (let k = 0; k < 3; k++) {
        // Counter-clockwise seen from above: x east, z south, so "left then forward" is the winding below.
        indices[t++] = a + k;
        indices[t++] = b + k;
        indices[t++] = a + k + 1;
        indices[t++] = a + k + 1;
        indices[t++] = b + k;
        indices[t++] = b + k + 1;
      }
    }
  }
  return { positions, uvs, alpha, indices };
}
