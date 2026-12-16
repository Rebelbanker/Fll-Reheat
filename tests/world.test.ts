import { existsSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { WorldBuildings } from '../src/render/worldBuildings';
import { runwayFrame, runwayPlaneHeight, runwayPlaneStations, makeTerrainWorld, type RunwaySpec, type World } from '../src/sim';
import { FileBlobSource } from '../src/world/blobs';
import { parseBuildingPack, parseBuildingTile, type BuildingTile } from '../src/world/buildingData';
import { WorldGrid, type WorldIndex } from '../src/world/grid';
import { TiledHeights, decodeHeights } from '../src/world/heights';
import {
  BUILDING_RANGE_M, TERRAIN_LIMIT_M, buildingBatchShouldRelease, buildingBatchVisible, buildingClassOf, buildingIsPitched, terrainLevelFor,
} from '../src/world/lod';
import { loadWorld, parseOverviewPack, type LoadedWorld } from '../src/world/loadWorld';
import { buildTileMesh } from '../src/world/tileMesh';
import airfield from '../content/airfields/bikf.json';

// A small stand-in country: 3 x 2 tiles of 12.8 km, so tests run in milliseconds.
function makeIndex(tiles: Record<string, [number, number]>): WorldIndex {
  return {
    version: 1, originLat: 64, originLon: -22, tileM: 12800, x0: 0, y1: 25600, nx: 3, ny: 2, postM: 64, posts: 201, coarseM: 256, coarseCells: 50,
    hOffset: 100, hStep: 0.05, imgPx: 1024, imgBorder: 4, ovPx: 256, tiles, palette: ['#ffffff', '#c0a080'], credits: [],
  };
}
const ALL_TILES: Record<string, [number, number]> = { '0_0': [0, 100], '1_0': [0, 100], '2_0': [0, 100], '0_1': [0, 100], '1_1': [0, 100], '2_1': [0, 100] };
const plane = (x: number, y: number) => 5 + 0.01 * x + 0.02 * y;

function coarsePlane(grid: WorldGrid): Float32Array {
  const cols = grid.nx * 50 + 1;
  const rows = grid.ny * 50 + 1;
  const out = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out[r * cols + c] = plane(grid.x0 + c * 256, grid.y1 - r * 256);
  return out;
}

function packHeights(values: Float32Array, rows: number, cols: number, index: WorldIndex): Uint8Array {
  const q = new Uint16Array(rows * cols);
  for (let i = 0; i < q.length; i++) q[i] = Math.round((values[i]! + index.hOffset) / index.hStep) & 0xffff;
  const d = new Uint16Array(q.length);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) d[r * cols + c] = c === 0 ? q[r * cols]! : (q[r * cols + c]! - q[r * cols + c - 1]!) & 0xffff;
  return new Uint8Array(deflateSync(Buffer.from(d.buffer)));
}

describe('tile grid', () => {
  const grid = new WorldGrid(makeIndex(ALL_TILES));
  it('counts tiles east from the west edge and south from the north edge', () => {
    expect(grid.tileX(100)).toBe(0);
    expect(grid.tileX(12900)).toBe(1);
    expect(grid.tileY(25500)).toBe(0);
    expect(grid.tileY(12000)).toBe(1);
    expect(grid.west(2)).toBe(25600);
    expect(grid.north(1)).toBe(12800);
    expect(grid.centreX(1)).toBe(19200);
    expect(grid.centreY(1)).toBe(6400);
  });
  it('measures the distance to the nearest point of a tile', () => {
    expect(grid.distanceToTile(1, 0, 19000, 19000)).toBe(0);
    expect(grid.distanceToTile(1, 0, 12800 - 300, 19000)).toBe(300);
    expect(grid.distanceToTile(1, 0, 12800 - 300, 12800 - 400)).toBeCloseTo(500, 6);
  });
  it('treats tiles missing from the index as open sea', () => {
    const g = new WorldGrid(makeIndex({ '1_0': [0, 10] }));
    expect(g.hasLand(1, 0)).toBe(true);
    expect(g.hasLand(0, 0)).toBe(false);
  });
});

describe('heights', () => {
  const index = makeIndex(ALL_TILES);
  const grid = new WorldGrid(index);

  it('unpacks what the packer wrote, to within the 5 cm step', async () => {
    const rows = 7;
    const cols = 9;
    const src = new Float32Array(rows * cols);
    for (let i = 0; i < src.length; i++) src[i] = -1.5 + ((i * 37) % 400) * 0.37; // jumps up and down, includes negatives
    const out = await decodeHeights(packHeights(src, rows, cols, index), rows, cols, index);
    for (let i = 0; i < src.length; i++) expect(Math.abs(out[i]! - src[i]!)).toBeLessThanOrEqual(0.0251);
  });

  it('rejects a file of the wrong size instead of showing garbage', async () => {
    const bad = packHeights(new Float32Array(4), 2, 2, index);
    await expect(decodeHeights(bad, 3, 3, index)).rejects.toThrow(/wrong size/);
  });

  it('reads the coarse grid everywhere and hands over to a fine tile without a jump', () => {
    const h = new TiledHeights(grid, coarsePlane(grid));
    expect(h.heightAt(5000, 20000)).toBeCloseTo(plane(5000, 20000), 3);
    expect(h.heightAt(30000, 3000)).toBeCloseTo(plane(30000, 3000), 3);
    // Fine tile (1,0) from the same plane, with a 3 m bump on one post.
    const n = grid.posts;
    const fine = new Float32Array(n * n);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) fine[r * n + c] = plane(12800 + c * 64, 25600 - r * 64);
    expect(h.has(1, 0)).toBe(false);
    h.set(1, 0, fine);
    expect(h.has(1, 0)).toBe(true);
    for (const [x, y] of [[13000, 25000], [19200, 19200], [25500, 12900]] as const) expect(h.heightAt(x, y)).toBeCloseTo(plane(x, y), 3);
    fine[100 * n + 100] = fine[100 * n + 100]! + 3;
    expect(h.heightAt(12800 + 100 * 64, 25600 - 100 * 64)).toBeCloseTo(plane(12800 + 6400, 25600 - 6400) + 3, 3);
    h.drop(1, 0);
    expect(h.heightAt(12800 + 100 * 64, 25600 - 100 * 64)).toBeCloseTo(plane(12800 + 6400, 25600 - 6400), 3);
  });

  it('is zero outside the grid and says an open-sea tile needs no loading', () => {
    const g = new WorldGrid(makeIndex({ '1_0': [0, 10] }));
    const h = new TiledHeights(g, coarsePlane(g));
    expect(h.heightAt(-5000, 1000)).toBe(0);
    expect(h.has(0, 1)).toBe(true);
    expect(h.has(1, 0)).toBe(false);
  });

  it('refuses a coarse grid of the wrong size', () => {
    expect(() => new TiledHeights(grid, new Float32Array(10))).toThrow(/wrong size/);
  });
});

describe('level of detail rules', () => {
  it('picks a level by distance and stays put inside the 10 % dead band', () => {
    expect(terrainLevelFor(5000, -1)).toBe(0);
    expect(terrainLevelFor(7000, -1)).toBe(1);
    expect(terrainLevelFor(30000, -1)).toBe(2);
    expect(terrainLevelFor(60000, -1)).toBe(3);
    expect(terrainLevelFor(80000, -1)).toBe(-1);
    // Just past a threshold, an already shown tile does not switch yet; well past it, it does.
    expect(terrainLevelFor(TERRAIN_LIMIT_M[0]! * 1.05, 0)).toBe(0);
    expect(terrainLevelFor(TERRAIN_LIMIT_M[0]! * 1.15, 0)).toBe(1);
    expect(terrainLevelFor(TERRAIN_LIMIT_M[0]! * 0.95, 1)).toBe(1);
    expect(terrainLevelFor(TERRAIN_LIMIT_M[0]! * 0.85, 1)).toBe(0);
    // The far edge also has hysteresis.
    expect(terrainLevelFor(TERRAIN_LIMIT_M[3]! * 1.05, 3)).toBe(3);
    expect(terrainLevelFor(TERRAIN_LIMIT_M[3]! * 1.2, 3)).toBe(-1);
  });

  it('never flickers when the distance wobbles around a threshold', () => {
    let level = terrainLevelFor(15000, -1);
    let switches = 0;
    for (let i = 0; i < 200; i++) {
      const d = TERRAIN_LIMIT_M[1]! + Math.sin(i) * 300; // +/- 300 m around the 16 km boundary
      const next = terrainLevelFor(d, level);
      if (next !== level) switches++;
      level = next;
    }
    expect(switches).toBeLessThanOrEqual(1);
  });

  it('draws big buildings far away and small ones only close, with hysteresis and release', () => {
    for (let c = 1; c < 4; c++) expect(BUILDING_RANGE_M[c]!).toBeLessThan(BUILDING_RANGE_M[c - 1]!);
    expect(buildingClassOf(0b101)).toBe(1);
    expect(buildingIsPitched(0b101)).toBe(true);
    expect(buildingIsPitched(0b011)).toBe(false);
    expect(buildingBatchVisible(3, BUILDING_RANGE_M[3]! * 1.05, false)).toBe(false);
    expect(buildingBatchVisible(3, BUILDING_RANGE_M[3]! * 1.05, true)).toBe(true);
    expect(buildingBatchVisible(3, BUILDING_RANGE_M[3]! * 1.2, true)).toBe(false);
    expect(buildingBatchShouldRelease(3, BUILDING_RANGE_M[3]! * 1.3)).toBe(false);
    expect(buildingBatchShouldRelease(3, BUILDING_RANGE_M[3]! * 1.7)).toBe(true);
  });
});

describe('terrain tile mesh', () => {
  const grid = new WorldGrid(makeIndex(ALL_TILES));
  const land = (x: number) => 100 + 0.001 * x;

  for (const level of [0, 1, 2, 3]) {
    it(`level ${level}: right size, uvs inside the photo, faces point up, skirt points out`, () => {
      const m = buildTileMesh(grid, 1, 0, level, land);
      const stride = 2 ** level;
      const cells = 200 / stride;
      const n = cells + 1;
      const total = n * n + 4 * cells;
      expect(m.positions.length).toBe(total * 3);
      expect(m.uvs.length).toBe(total * 2);
      expect(m.sea.length).toBe(total);
      expect(m.indices.length).toBe(cells * cells * 6 + 4 * cells * 6);
      expect(total).toBeLessThan(65536);
      expect(m.indices.reduce((a, b) => Math.max(a, b), 0)).toBeLessThan(total);

      // The photo has 4 border pixels each side: the tile edge must sit exactly 4 px in.
      const u = Array.from({ length: n * n }, (_, i) => m.uvs[i * 2]!);
      const v = Array.from({ length: n * n }, (_, i) => m.uvs[i * 2 + 1]!);
      const lo = (a: number[]) => a.reduce((p, q) => Math.min(p, q), Infinity);
      const hi = (a: number[]) => a.reduce((p, q) => Math.max(p, q), -Infinity);
      expect(lo(u)).toBeCloseTo(4 / 1032, 6);
      expect(hi(u)).toBeCloseTo(1028 / 1032, 6);
      expect(hi(v)).toBeCloseTo(1 - 4 / 1032, 6); // north edge is the top of the picture
      expect(lo(v)).toBeCloseTo(1 - 1028 / 1032, 6);

      const main = cells * cells * 6;
      const tri = (k: number) => {
        const [a, b, c] = [m.indices[k]!, m.indices[k + 1]!, m.indices[k + 2]!];
        const p = (i: number) => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!] as const;
        const [pa, pb, pc] = [p(a), p(b), p(c)];
        const e1 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]] as const;
        const e2 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]] as const;
        const normal = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]] as const;
        const centre = [(pa[0] + pb[0] + pc[0]) / 3, (pa[2] + pb[2] + pc[2]) / 3] as const;
        return { normal, centre };
      };
      for (let k = 0; k < main; k += 3) expect(tri(k).normal[1]).toBeGreaterThan(0);
      for (let k = main; k < m.indices.length; k += 3) {
        const { normal, centre } = tri(k);
        // Outward = same side as the triangle's position relative to the tile centre (the tile is centred on its own origin).
        expect(normal[0] * centre[0] + normal[2] * centre[1]).toBeGreaterThan(0);
      }
      // The skirt hangs below the edge it belongs to.
      const edge = m.positions[1]!; // first perimeter source vertex: north-west corner height
      const skirt = m.positions[(n * n) * 3 + 1]!;
      expect(skirt).toBeLessThan(edge - 10);
    });
  }

  it('is centred on its own tile so numbers stay small', () => {
    const m = buildTileMesh(grid, 1, 0, 3, land);
    const xs = Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions[i * 3]!);
    expect(xs.reduce((p, q) => Math.min(p, q), Infinity)).toBeCloseTo(-6400, 3);
    expect(xs.reduce((p, q) => Math.max(p, q), -Infinity)).toBeCloseTo(6400, 3);
  });

  it('leaves open water to the sea sheet: no triangles over water, wet vertices flat and marked', () => {
    const coast = (x: number) => (x < 19200 ? -3 : 40); // west half of tile (1,0) is sea
    const m = buildTileMesh(grid, 1, 0, 3, coast);
    const n = 26;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const i = r * n + c;
        const wet = c < 13; // x = 12800 + c*512 < 19200  <=>  c < 12.5
        expect(m.sea[i]).toBe(wet ? 1 : 0);
        if (wet) expect(m.positions[i * 3 + 1]).toBe(0);
      }
    }
    const fullTriangles = 25 * 25 * 2;
    const main = (m.indices.length - 4 * 25 * 6) / 3;
    expect(main).toBeLessThan(fullTriangles);
    for (let k = 0; k < main * 3; k += 3) {
      const wetCount = [0, 1, 2].filter((j) => m.sea[m.indices[k + j]!] === 1).length;
      expect(wetCount).toBeLessThan(3);
    }
  });

  it('produces nothing visible for a tile that is entirely sea', () => {
    const m = buildTileMesh(grid, 1, 0, 2, () => -5);
    expect(m.indices.length).toBe(0);
  });
});

function makeBuildingTile(tx: number, ty: number, rows: Array<{ x: number; y: number; z: number; w: number; l: number; h: number; a: number; c: number; f: number }>): BuildingTile {
  return {
    tx, ty, n: rows.length,
    x: Uint16Array.from(rows.map((r) => r.x)), y: Uint16Array.from(rows.map((r) => r.y)), z: Uint16Array.from(rows.map((r) => r.z)),
    w: Uint16Array.from(rows.map((r) => r.w)), l: Uint16Array.from(rows.map((r) => r.l)),
    h: Uint8Array.from(rows.map((r) => r.h)), a: Uint8Array.from(rows.map((r) => r.a)), c: Uint8Array.from(rows.map((r) => r.c)), f: Uint8Array.from(rows.map((r) => r.f)),
  };
}

function serialise(t: BuildingTile): Uint8Array {
  const n = t.n;
  const out = Buffer.alloc(4 + n * (5 * 2 + 4));
  out.writeUInt32LE(n, 0);
  let at = 4;
  for (const col of [t.x, t.y, t.z, t.w, t.l]) for (let i = 0; i < n; i++, at += 2) out.writeUInt16LE(col[i]!, at);
  for (const col of [t.h, t.a, t.c, t.f]) for (let i = 0; i < n; i++, at += 1) out.writeUInt8(col[i]!, at);
  return new Uint8Array(deflateSync(out));
}

describe('building data', () => {
  const rows = [
    { x: 100, y: 200, z: 2400, w: 40, l: 80, h: 12, a: 64, c: 3, f: 0b101 },
    { x: 65000, y: 5, z: 2600, w: 400, l: 900, h: 60, a: 255, c: 22, f: 0b000 },
  ];
  it('reads back every column of a tile and of a packed country file', async () => {
    const tile = makeBuildingTile(7, 24, rows);
    const parsed = await parseBuildingTile(7, 24, serialise(tile));
    expect(parsed).toEqual(tile);

    const z = serialise(tile);
    const head = Buffer.alloc(4 + 6);
    head.writeUInt32LE(1, 0);
    head.writeUInt8(7, 4);
    head.writeUInt8(24, 5);
    head.writeUInt32LE(z.length, 6);
    const pack = await parseBuildingPack(new Uint8Array(Buffer.concat([head, z])));
    expect(pack).toHaveLength(1);
    expect(pack[0]!.n).toBe(2);
    expect(pack[0]!.tx).toBe(7);
  });
  it('notices a truncated or padded file', async () => {
    const good = Buffer.from(await (async () => { const t = makeBuildingTile(0, 0, rows); return serialise(t); })());
    const raw = Buffer.from(require('node:zlib').inflateSync(good));
    const padded = new Uint8Array(deflateSync(Buffer.concat([raw, Buffer.from([1, 2, 3])])));
    await expect(parseBuildingTile(0, 0, padded)).rejects.toThrow(/wrong length/);
  });
});

describe('building batches', () => {
  const index = makeIndex(ALL_TILES);
  const grid = new WorldGrid(index);
  const flat = { groundHeight: () => 12 } as unknown as World;

  function oneBuilding(f: number, a = 64) {
    // Tile (1,0): west edge x = 12800, north edge y = 25600. Place the building 1000 m east and 1000 m south of the NW corner.
    const tile = makeBuildingTile(1, 0, [{ x: 5000, y: 5000, z: (12 + 100) / 0.05, w: 40, l: 80, h: 12, a, c: 1, f }]);
    const world = { grid, buildings: [tile] } as unknown as LoadedWorld;
    return { tile, world, x: 12800 + 1000, y: 25600 - 1000 };
  }

  it('stands a building at its place, long side along its direction, on the ground, with the right height', () => {
    const { world, x, y } = oneBuilding(0b010); // class C, flat roof; 45 degrees (a = 64 of 256 -> 45)
    const b = new WorldBuildings(world, flat);
    b.prime(x, y);
    const mesh = b.group.children[0] as import('three').InstancedMesh;
    expect(mesh).toBeDefined();
    expect(mesh.count).toBe(1);
    const m = mesh.instanceMatrix.array;
    const apply = (px: number, py: number, pz: number) => [
      m[0]! * px + m[4]! * py + m[8]! * pz + m[12]!, m[1]! * px + m[5]! * py + m[9]! * pz + m[13]!, m[2]! * px + m[6]! * py + m[10]! * pz + m[14]!,
    ] as const;
    const world3 = (p: readonly [number, number, number]) => [p[0] + mesh.position.x, p[1], p[2] + mesh.position.z] as const;

    const centre = world3(apply(0, 0, 0));
    expect(centre[0]).toBeCloseTo(x, 1);
    expect(-centre[2]).toBeCloseTo(y, 1);
    expect(centre[1]).toBeCloseTo(12 - 1, 3); // foundation 1 m below the ground
    expect(world3(apply(0, 1, 0))[1]).toBeCloseTo(12 + 6, 3); // roof at ground + height (stored 12 half-metres = 6 m)

    // Long side: the stored length is 80 quarter-metres = 20 m, so half of it is 10 m, along 45 degrees north of east.
    const end = world3(apply(0.5, 0, 0));
    expect(end[0] - x).toBeCloseTo(10 * Math.SQRT1_2, 3);
    expect(-end[2] - y).toBeCloseTo(10 * Math.SQRT1_2, 3);
    // Short side: the stored width is 40 quarter-metres = 10 m, so half of it is 5 m, at right angles.
    const side = world3(apply(0, 0, 0.5));
    expect(Math.hypot(side[0] - x, side[2] + y)).toBeCloseTo(5, 3);
    expect((end[0] - x) * (side[0] - x) + (end[2] + y) * (side[2] + y)).toBeCloseTo(0, 3);

    // A mirror-image matrix would turn every face inside out.
    const det = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
    expect(det).toBeGreaterThan(0);
  });

  it('draws a big building from far away and a small one only close up', () => {
    const big = oneBuilding(0b000); // class A, 36 km
    const small = oneBuilding(0b011); // class D, 8 km
    const farFromBig = { x: big.x + 30000, y: big.y };
    const b1 = new WorldBuildings(big.world, flat);
    b1.update({ x: farFromBig.x, z: -farFromBig.y }, 100);
    expect(b1.stats().instancesVisible).toBe(1);
    const b2 = new WorldBuildings(small.world, flat);
    b2.update({ x: small.x + 3000, z: -small.y }, 100);
    expect(b2.stats().instancesVisible).toBe(1);
    b2.update({ x: small.x + 11000, z: -small.y }, 100);
    expect(b2.stats().instancesVisible).toBe(0);
  });

  it('gives a pitched house the gabled shape and a box the plain one', () => {
    const box = new WorldBuildings(oneBuilding(0b010).world, flat);
    const house = new WorldBuildings(oneBuilding(0b110).world, flat);
    const o = oneBuilding(0b010);
    box.prime(o.x, o.y);
    house.prime(o.x, o.y);
    const tris = (b: WorldBuildings) => (b.group.children[0] as import('three').InstancedMesh).geometry.getAttribute('position').count / 3;
    expect(tris(box)).toBe(26);
    expect(tris(house)).toBe(20);
  });

  it('takes building height from the sim near the airfield, so it stands on the levelled ground', () => {
    const o = oneBuilding(0b010);
    const sim = { groundHeight: () => 77 } as unknown as World;
    const b = new WorldBuildings(o.world, sim, { x: o.x, y: o.y, radiusM: 500 });
    b.prime(o.x, o.y);
    const mesh = b.group.children[0] as import('three').InstancedMesh;
    expect(mesh.instanceMatrix.array[13]).toBeCloseTo(76, 3);
  });

  it('releases a batch once the camera is far away, and builds it again on return', () => {
    const o = oneBuilding(0b011);
    const b = new WorldBuildings(o.world, flat);
    b.prime(o.x, o.y);
    expect(b.group.children).toHaveLength(1);
    b.update({ x: o.x + 40000, z: -o.y }, 10);
    expect(b.group.children).toHaveLength(0);
    b.update({ x: o.x + 100, z: -o.y }, 10);
    expect(b.group.children).toHaveLength(1);
  });
});

describe('overview pack', () => {
  it('finds each tile photo by its offset', () => {
    const grid = new WorldGrid(makeIndex(ALL_TILES));
    const header = Buffer.from(JSON.stringify({ tiles: { '1_0': [0, 3], '2_1': [3, 2] } }));
    const lenBytes = Buffer.alloc(4);
    lenBytes.writeUInt32LE(header.length, 0);
    const pack = new Uint8Array(Buffer.concat([lenBytes, header, Buffer.from([9, 8, 7, 6, 5])]));
    const ov = parseOverviewPack(pack, grid);
    expect(Array.from(ov.get(grid.key(1, 0))!)).toEqual([9, 8, 7]);
    expect(Array.from(ov.get(grid.key(2, 1))!)).toEqual([6, 5]);
  });
});

// ---- The runway paving must lie on the same plane the terrain is levelled to ----
describe('the runway surface profile', () => {
  const runway: RunwaySpec = {
    id: airfield.runways[0]!.id,
    widthM: airfield.runways[0]!.widthM,
    ends: [airfield.runways[0]!.ends[0]!, airfield.runways[0]!.ends[1]!],
  };
  const rw = runwayFrame(runway);
  const over = 60;

  it('joins straight lines between its stations to exactly the levelled ground height, everywhere along the paving', () => {
    // A single four-corner quad failed this: it clamped its end heights but kept a straight slope over 3,185 m, so it ran up to 0.34 m
    // under the terrain near the high end and the runway disappeared close to the camera on the take-off run.
    const st = runwayPlaneStations(rw, over);
    expect(st.map((s) => s.along)).toEqual([-over, 0, rw.length, rw.length + over]);
    for (let along = -over; along <= rw.length + over; along += 7.3) {
      let i = 0;
      while (i < st.length - 2 && along > st[i + 1]!.along) i++;
      const a = st[i]!;
      const b = st[i + 1]!;
      const f = (along - a.along) / (b.along - a.along);
      expect(a.z + (b.z - a.z) * f).toBeCloseTo(runwayPlaneHeight(rw, along), 9);
    }
  });

  it('would have been wrong as one sheet: the old shape is more than 0.3 m off at the high end', () => {
    const z0 = runwayPlaneHeight(rw, -over);
    const z1 = runwayPlaneHeight(rw, rw.length + over);
    const oneSheet = (along: number) => z0 + (z1 - z0) * ((along + over) / (rw.length + 2 * over));
    const worst = Math.max(...[0, rw.length / 2, rw.length].map((a) => Math.abs(oneSheet(a) - runwayPlaneHeight(rw, a))));
    expect(worst).toBeGreaterThan(0.3);
  });

  it('is flat in both overruns, like the ground the sim levels there', () => {
    const st = runwayPlaneStations(rw, over);
    expect(st[0]!.z).toBeCloseTo(rw.z0, 9);
    expect(st[1]!.z).toBeCloseTo(rw.z0, 9);
    expect(st[2]!.z).toBeCloseTo(rw.z1, 9);
    expect(st[3]!.z).toBeCloseTo(rw.z1, 9);
  });
});

// ---- With the real data (skipped when the world folder is not there) ----
const WORLD_DIR = process.env.SF2_WORLD ?? 'world';
const haveWorld = existsSync(`${WORLD_DIR}/index.js`) && existsSync(`${WORLD_DIR}/buildings.js`) && existsSync(`${WORLD_DIR}/ov.js`);

describe.skipIf(!haveWorld)('the real world folder', () => {
  const runway: RunwaySpec = {
    id: airfield.runways[0]!.id,
    widthM: airfield.runways[0]!.widthM,
    ends: [airfield.runways[0]!.ends[0]!, airfield.runways[0]!.ends[1]!],
  };
  const rw = runwayFrame(runway);

  it('loads the always-resident parts and finds every building', async () => {
    const w = await loadWorld(new FileBlobSource(WORLD_DIR));
    expect(w).not.toBeNull();
    const total = w!.buildings.reduce((s, t) => s + t.n, 0);
    expect(total).toBeGreaterThan(150000);
    expect(w!.grid.land.size).toBeGreaterThan(500);
    expect(w!.overview.size).toBeGreaterThan(0);
  }, 60000);

  it('puts the Keflavik runway ends where the national survey says they are (about 33 m and 51 m)', async () => {
    const source = new FileBlobSource(WORLD_DIR);
    const w = (await loadWorld(source))!;
    const g = w.grid;
    for (const [x, y] of [[rw.x0, rw.y0], [rw.x0 + rw.ux * rw.length, rw.y0 + rw.uy * rw.length]] as const) {
      const tx = g.tileX(x);
      const ty = g.tileY(y);
      const bytes = (await source.fetchBlob(`h/h_${tx}_${ty}.js`))!;
      w.heights.set(tx, ty, await decodeHeights(bytes, g.posts, g.posts, g.index));
    }
    const first = w.heights.heightAt(rw.x0, rw.y0);
    const last = w.heights.heightAt(rw.x0 + rw.ux * rw.length, rw.y0 + rw.uy * rw.length);
    expect(Math.abs(first - rw.z0)).toBeLessThan(6);
    expect(Math.abs(last - rw.z1)).toBeLessThan(6);
    // The sim's world over the whole-country heights puts the runway exactly on its published plane.
    const sim = makeTerrainWorld(w.heights, runway);
    expect(sim.groundHeight(rw.x0, rw.y0)).toBeCloseTo(rw.z0, 3);
  }, 60000);

  it('stays continuous between the coarse grid and a fine tile (the sim must not feel the handover)', async () => {
    const source = new FileBlobSource(WORLD_DIR);
    const w = (await loadWorld(source))!;
    const g = w.grid;
    const tx = g.tileX(rw.x0);
    const ty = g.tileY(rw.y0);
    const coarse = Array.from({ length: 40 }, (_, i) => w.heights.heightAt(g.west(tx) + 1000 + i * 250, g.north(ty) - 6000));
    w.heights.set(tx, ty, await decodeHeights((await source.fetchBlob(`h/h_${tx}_${ty}.js`))!, g.posts, g.posts, g.index));
    const fine = Array.from({ length: 40 }, (_, i) => w.heights.heightAt(g.west(tx) + 1000 + i * 250, g.north(ty) - 6000));
    for (let i = 0; i < 40; i++) expect(Math.abs(fine[i]! - coarse[i]!)).toBeLessThan(25);
  }, 60000);
});
