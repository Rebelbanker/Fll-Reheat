import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { WorldGrid, type WorldIndex } from '../src/world/grid';
import {
  ROAD, ROAD_QUANT, ROAD_STEP_M, ROAD_WIDTH_M, VERGE_M, buildRoadMesh, decodeRoads, isMajorRoad, parseRoadPack, roadLift, type RoadLine,
} from '../src/world/roads';
import { meshHeightAt } from '../src/world/tileMesh';

function makeIndex(): WorldIndex {
  return {
    version: 1, originLat: 64, originLon: -22, tileM: 12800, x0: 0, y1: 25600, nx: 3, ny: 2, postM: 64, posts: 201, coarseM: 256, coarseCells: 50,
    hOffset: 100, hStep: 0.05, imgPx: 1024, imgBorder: 4, ovPx: 256, tiles: { '1_0': [0, 100] }, palette: ['#ffffff'], credits: [],
  };
}

/** The packed form build_roads.py writes: u16 line count, then per line u8 class, u8 flags, u16 point count, u16 x, u16 y in quarter metres. */
function packRoads(lines: Array<{ cls: number; flags: number; xy: number[] }>): Uint8Array {
  const parts: number[] = [lines.length & 255, lines.length >> 8];
  const u16 = (v: number) => parts.push(v & 255, (v >> 8) & 255);
  for (const l of lines) {
    parts.push(l.cls, l.flags);
    u16(l.xy.length / 2);
    for (const v of l.xy) u16(Math.round(v * ROAD_QUANT));
  }
  return new Uint8Array(deflateSync(Buffer.from(parts)));
}

const HALF = 6400; // half a tile: lines are given from the tile's west and south edge, meshes are built around its centre

function line(cls: number, xy: number[], extra: Partial<RoadLine> = {}): RoadLine {
  return { cls, paved: true, bridge: false, xy: new Float32Array(xy), ...extra };
}

describe('road tiles', () => {
  it('unpacks lines, classes, flags and quarter-metre coordinates', async () => {
    const lines = await decodeRoads(
      packRoads([
        { cls: ROAD.trunk, flags: 1, xy: [10, 20.25, 110.5, 20.75] },
        { cls: ROAD.track, flags: 2, xy: [0, 0, 5, 5, 12800, 12800] },
      ]),
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]!.cls).toBe(ROAD.trunk);
    expect(lines[0]!.paved).toBe(true);
    expect(lines[0]!.bridge).toBe(false);
    expect(Array.from(lines[0]!.xy)).toEqual([10, 20.25, 110.5, 20.75]);
    expect(lines[1]!.paved).toBe(false);
    expect(lines[1]!.bridge).toBe(true);
    expect(Array.from(lines[1]!.xy)).toEqual([0, 0, 5, 5, 12800, 12800]);
  });

  it('unpacks an empty tile', async () => {
    expect(await decodeRoads(packRoads([]))).toEqual([]);
  });

  it('parses the pack format into tile blobs by grid key', () => {
    const grid = new WorldGrid(makeIndex());
    const blob = new Uint8Array([9, 8, 7]);
    const header = new TextEncoder().encode(JSON.stringify({ tiles: { '1_0': [0, 3] } }));
    const bytes = new Uint8Array(4 + header.length + blob.length);
    new DataView(bytes.buffer).setUint32(0, header.length, true);
    bytes.set(header, 4);
    bytes.set(blob, 4 + header.length);
    expect(Array.from(parseRoadPack(bytes, grid).get(grid.key(1, 0))!)).toEqual([9, 8, 7]);
  });

  it('draws main roads far out and streets and tracks only close in', () => {
    for (const c of [ROAD.trunk, ROAD.primary, ROAD.secondary, ROAD.tertiary]) expect(isMajorRoad(c)).toBe(true);
    for (const c of [ROAD.residential, ROAD.unclassified, ROAD.service, ROAD.track]) expect(isMajorRoad(c)).toBe(false);
  });
});

describe('road ribbon mesh', () => {
  const flat = (h: number) => () => h;

  it('lays a ribbon of four points across and a point every ROAD_STEP_M or sooner along', () => {
    const m = buildRoadMesh([line(ROAD.secondary, [HALF - 50, HALF, HALF + 50, HALF])], 12800, flat(10));
    const points = 1 + Math.ceil(100 / ROAD_STEP_M);
    expect(m.positions.length / 3).toBe(points * 4);
    expect(m.indices.length).toBe((points - 1) * 6 * 3);
    expect(m.uvs.length).toBe(points * 4 * 2);
    expect(m.alpha.length).toBe(points * 4);
  });

  it('has the right width, lifts it off the ground, and fades only the verge', () => {
    const m = buildRoadMesh([line(ROAD.secondary, [HALF - 50, HALF, HALF + 50, HALF])], 12800, flat(10));
    const w = ROAD_WIDTH_M[ROAD.secondary]! / 2;
    // Across the first cross-section: z = -y, so the four points are at -y = -(outer), -w, +w, +outer in some order of travel.
    const zs = [0, 1, 2, 3].map((k) => m.positions[k * 3 + 2]!).sort((a, b) => a - b);
    expect(zs[0]).toBeCloseTo(-(w + VERGE_M), 5);
    expect(zs[1]).toBeCloseTo(-w, 5);
    expect(zs[2]).toBeCloseTo(w, 5);
    expect(zs[3]).toBeCloseTo(w + VERGE_M, 5);
    for (let i = 0; i < m.positions.length / 3; i++) expect(m.positions[i * 3 + 1]).toBeCloseTo(10 + roadLift(ROAD.secondary), 5);
    expect(Array.from(m.alpha.subarray(0, 4))).toEqual([0, 1, 1, 0]);
    expect(Array.from(m.uvs.subarray(0, 8)).filter((_, i) => i % 2 === 0)).toEqual([0, 0.25, 0.75, 1]);
  });

  it('centres on the tile: a point at the tile centre has x = 0 and z = 0', () => {
    const m = buildRoadMesh([line(ROAD.trunk, [HALF, HALF - 20, HALF, HALF + 20])], 12800, flat(0));
    const xs = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3]!);
    expect(Math.min(...xs)).toBeLessThan(0);
    expect(Math.max(...xs)).toBeGreaterThan(0);
    const zs = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3 + 2]!);
    expect(Math.min(...zs)).toBeCloseTo(-20, 5);
    expect(Math.max(...zs)).toBeCloseTo(20, 5);
  });

  it('winds every triangle so it faces up, whichever way the road runs', () => {
    const roads = [
      line(ROAD.primary, [HALF - 80, HALF, HALF + 80, HALF + 30]),
      line(ROAD.residential, [HALF + 60, HALF + 60, HALF, HALF, HALF - 60, HALF - 90]), // runs the other way, with a bend
      line(ROAD.track, [HALF, HALF - 40, HALF, HALF + 40]),
    ];
    for (const l of roads) {
      const m = buildRoadMesh([l], 12800, (x, y) => 3 + 0.05 * x + 0.02 * y);
      for (let t = 0; t < m.indices.length; t += 3) {
        const p = [0, 1, 2].map((k) => {
          const v = m.indices[t + k]!;
          return [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!];
        });
        const ux = p[1]![0]! - p[0]![0]!, uy = p[1]![1]! - p[0]![1]!, uz = p[1]![2]! - p[0]![2]!;
        const vx = p[2]![0]! - p[0]![0]!, vy = p[2]![1]! - p[0]![1]!, vz = p[2]![2]! - p[0]![2]!;
        const ny = uz * vx - ux * vz;
        expect(ny, `triangle ${t / 3} of class ${l.cls}`).toBeGreaterThan(0);
        void uy; void vy;
      }
    }
  });

  it('follows the ground along the road', () => {
    const slope = (x: number) => 20 + 0.1 * x;
    const m = buildRoadMesh([line(ROAD.tertiary, [HALF - 100, HALF, HALF + 100, HALF])], 12800, slope);
    // Pairs of points across the road at the same distance along share a height; it rises 0.1 m per metre.
    const first = m.positions[1]!;
    const last = m.positions[m.positions.length - 2]!;
    expect(last - first).toBeCloseTo(0.1 * 200, 4);
  });

  it('carries a bridge straight between its ends instead of sagging into the gully', () => {
    const gully = (x: number) => 30 * Math.min(1, Math.abs(x) / 40); // 30 m high at the ends, 0 m in the middle
    const m = buildRoadMesh([line(ROAD.secondary, [HALF - 40, HALF, HALF + 40, HALF], { bridge: true })], 12800, gully);
    for (let i = 0; i < m.positions.length / 3; i++) expect(m.positions[i * 3 + 1]).toBeCloseTo(30 + 0.6 + roadLift(ROAD.secondary), 5);
    const sag = buildRoadMesh([line(ROAD.secondary, [HALF - 40, HALF, HALF + 40, HALF])], 12800, gully);
    const lowest = Math.min(...Array.from({ length: sag.positions.length / 3 }, (_, i) => sag.positions[i * 3 + 1]!));
    expect(lowest).toBeLessThan(11); // it follows the gully down to about 10 m
  });

  it('drops corner points a few metres apart, which cost triangles and cannot be seen', () => {
    const xy: number[] = [];
    for (let i = 0; i <= 40; i++) xy.push(HALF - 20 + i, HALF); // a point every metre
    const m = buildRoadMesh([line(ROAD.secondary, xy)], 12800, flat(0));
    expect(m.positions.length / 3 / 4).toBeLessThanOrEqual(10);
    const zs = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3]!);
    expect(Math.min(...zs)).toBeLessThanOrEqual(-19.9); // but the whole length is still covered
    expect(Math.max(...zs)).toBeGreaterThanOrEqual(19.9);
  });

  it('keeps a short final segment, and skips lines with fewer than two points', () => {
    const m = buildRoadMesh([line(ROAD.secondary, [HALF, HALF]), line(ROAD.secondary, [HALF, HALF, HALF + 2, HALF])], 12800, flat(0));
    expect(m.positions.length / 3).toBe(2 * 4);
  });

  it('puts the major road on top where two roads cross', () => {
    expect(roadLift(ROAD.trunk)).toBeGreaterThan(roadLift(ROAD.secondary));
    expect(roadLift(ROAD.secondary)).toBeGreaterThan(roadLift(ROAD.track));
    expect(roadLift(ROAD.track)).toBeGreaterThan(0);
  });
});

describe('height of the drawn terrain mesh', () => {
  const grid = new WorldGrid(makeIndex());
  const plane = (x: number, y: number) => 5 + 0.01 * x + 0.02 * y;

  it('is exact on a sloping plane, since flat triangles can represent one', () => {
    for (const [x, y] of [[100, 100], [333.3, 4000.7], [6400, 12000], [64, 25600 - 64], [10.5, 25590.2]] as const) {
      expect(meshHeightAt(grid, plane, x, y)).toBeCloseTo(plane(x, y), 6);
    }
  });

  it('equals the height at a post, and stays between the four corners inside a cell', () => {
    const bump = (x: number, y: number) => 50 + 30 * Math.sin(x / 90) * Math.cos(y / 70);
    expect(meshHeightAt(grid, bump, 640, 25600 - 1280)).toBeCloseTo(bump(640, 25600 - 1280), 6);
    for (const [x, y] of [[650, 25600 - 1290], [655.5, 25600 - 1303], [700, 25600 - 1330]] as const) {
      const west = Math.floor(x / 64) * 64;
      const north = 25600 - Math.floor((25600 - y) / 64) * 64;
      const corners = [bump(west, north), bump(west + 64, north), bump(west, north - 64), bump(west + 64, north - 64)];
      const h = meshHeightAt(grid, bump, x, y);
      expect(h).toBeGreaterThanOrEqual(Math.min(...corners) - 1e-9);
      expect(h).toBeLessThanOrEqual(Math.max(...corners) + 1e-9);
    }
  });

  it('cuts each cell along the north-east to south-west diagonal, as the mesh does', () => {
    // Every post is 0 m except the north-east post of the cell whose north-west post is (0, 25600), which is 64 m.
    const ne = (x: number, y: number) => (x === 64 && y === 25600 ? 64 : 0);
    const north = 25600;
    // On the diagonal (fx + fy = 1) the height is the north-east post's share: 64 * fx. Here fx = 0.75.
    expect(meshHeightAt(grid, ne, 48, north - 16)).toBeCloseTo(48, 6);
    // In the south-east triangle the north-east post still counts, but fades with distance south: 64 * (1 - fy). Here fy = 0.75.
    expect(meshHeightAt(grid, ne, 48, north - 48)).toBeCloseTo(16, 6);
    // Right next to the north-west post it is nearly 0, and it never exceeds the post it leans towards.
    expect(meshHeightAt(grid, ne, 0, north)).toBeCloseTo(0, 6);
    expect(meshHeightAt(grid, ne, 64, north)).toBeCloseTo(64, 6);
  });

  it('counts water (below zero) as 0, as the mesh draws it', () => {
    expect(meshHeightAt(grid, () => -40, 500, 500)).toBe(0);
  });
});
