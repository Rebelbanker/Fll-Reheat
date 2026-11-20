import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { WorldGrid, type WorldIndex } from '../src/world/grid';
import { SHORE_KEEP_M, SHORE_OFFSET, SHORE_POSTS, SHORE_POST_M, ShoreField, decodeShore, parseShorePack } from '../src/world/shore';
import { buildTileMesh } from '../src/world/tileMesh';

function makeIndex(): WorldIndex {
  return {
    version: 1, originLat: 64, originLon: -22, tileM: 12800, x0: 0, y1: 25600, nx: 3, ny: 2, postM: 64, posts: 201, coarseM: 256, coarseCells: 50,
    hOffset: 100, hStep: 0.05, imgPx: 1024, imgBorder: 4, ovPx: 256, tiles: { '1_0': [0, 100] }, palette: ['#ffffff'], credits: [],
  };
}

/** A straight north-south coast: sea west of x = coastX metres, land east of it. Distance is just the horizontal gap. */
function coastBytes(coastX: number): Uint8Array {
  const out = new Uint8Array(SHORE_POSTS * SHORE_POSTS);
  for (let r = 0; r < SHORE_POSTS; r++) {
    for (let c = 0; c < SHORE_POSTS; c++) {
      const d = coastX - c * SHORE_POST_M; // positive on the sea (west) side
      out[r * SHORE_POSTS + c] = Math.min(255, Math.max(0, Math.round(d) + SHORE_OFFSET));
    }
  }
  return out;
}

/** The packed form build_shore.py writes: each byte is the step from its left neighbour (wrapping), then zlib. */
function pack(bytes: Uint8Array): Uint8Array {
  const delta = new Uint8Array(bytes.length);
  for (let r = 0; r < SHORE_POSTS; r++) {
    for (let c = 0; c < SHORE_POSTS; c++) {
      const i = r * SHORE_POSTS + c;
      delta[i] = c === 0 ? bytes[i]! : (bytes[i]! - bytes[i - 1]!) & 255;
    }
  }
  return new Uint8Array(deflateSync(Buffer.from(delta)));
}

describe('shoreline map', () => {
  it('survives packing and unpacking exactly', async () => {
    const original = coastBytes(6400);
    const field = await decodeShore(pack(original));
    expect(Array.from(field.bytes.subarray(0, 2000))).toEqual(Array.from(original.subarray(0, 2000)));
    expect(field.bytes.length).toBe(SHORE_POSTS * SHORE_POSTS);
  });

  it('refuses a tile of the wrong size', async () => {
    await expect(decodeShore(new Uint8Array(deflateSync(Buffer.alloc(100))))).rejects.toThrow(/expected/);
  });

  it('reads signed distance: positive in the sea, negative on land, zero at the edge, smooth between posts', () => {
    const field = new ShoreField(coastBytes(6400));
    expect(field.distanceAt(6400, 3000)).toBeCloseTo(0, 6);
    expect(field.distanceAt(6000, 3000)).toBeCloseTo(400 > 195 ? 195 : 400, 6); // the byte tops out 195 m offshore
    expect(field.distanceAt(6400 - 100, 5000)).toBeCloseTo(100, 6);
    expect(field.distanceAt(6400 + 30, 5000)).toBeCloseTo(-30, 6);
    // Half way between two posts it is half way between their values.
    expect(field.distanceAt(6400 - 8, 100)).toBeCloseTo(8, 6);
  });

  it('clamps a query outside the tile instead of reading past the data', () => {
    const field = new ShoreField(coastBytes(6400));
    expect(Number.isFinite(field.distanceAt(-500, -500))).toBe(true);
    expect(Number.isFinite(field.distanceAt(20000, 20000))).toBe(true);
  });

  it('parses the pack format into tile blobs by grid key', () => {
    const grid = new WorldGrid(makeIndex());
    const blob = new Uint8Array([1, 2, 3, 4, 5]);
    const header = new TextEncoder().encode(JSON.stringify({ tiles: { '1_0': [0, 5] } }));
    const bytes = new Uint8Array(4 + header.length + blob.length);
    new DataView(bytes.buffer).setUint32(0, header.length, true);
    bytes.set(header, 4);
    bytes.set(blob, 4 + header.length);
    const map = parseShorePack(bytes, grid);
    expect(Array.from(map.get(grid.key(1, 0))!)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('terrain mesh with a shoreline map', () => {
  const grid = new WorldGrid(makeIndex());
  const land = () => 30; // the height grid says 30 m everywhere: only the shoreline map knows where the sea is
  const field = new ShoreField(coastBytes(6400)); // the sea is the west half of the tile

  it('takes land and sea from the shoreline map, not from the heights', () => {
    const m = buildTileMesh(grid, 1, 0, 3, land, field);
    const n = 26;
    const step = 512;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const wet = c * step < 6400 - 1;
        expect(m.sea[r * n + c], `post ${r},${c}`).toBe(wet ? 1 : 0);
      }
    }
  });

  it('keeps water triangles near the coast and drops the open water far from it', () => {
    for (const level of [1, 3]) {
      const m = buildTileMesh(grid, 1, 0, level, land, field);
      const cells = 200 / 2 ** level;
      const n = cells + 1;
      const stepM = 12800 / cells;
      let main = 0;
      let keptShallows = 0;
      for (let k = 0; k < m.indices.length; k += 3) {
        const v = [0, 1, 2].map((j) => m.indices[k + j]!);
        if (v.some((i) => i >= n * n)) continue; // skirt
        main++;
        // Distance of a vertex to the coast, which runs north-south through the middle of the (centred) tile.
        const gap = v.map((i) => -m.positions[i * 3]!);
        if (v.every((i) => m.sea[i] === 1)) {
          expect(Math.min(...gap)).toBeLessThanOrEqual(SHORE_KEEP_M + 1.5 * stepM + 1); // nothing far out is kept
          keptShallows++;
        }
      }
      // At a fine spacing the shallows get triangles of their own to draw the surf on; at a coarse one the coastal triangles already span them.
      if (stepM < SHORE_KEEP_M) expect(keptShallows).toBeGreaterThan(0);
      // A full grid is cells x cells x 2 triangles. The land half is all kept; of the sea half only a strip along the coast.
      expect(main).toBeLessThan(cells * cells * 2 * 0.75);
      expect(main).toBeGreaterThan(cells * cells * 2 * 0.45);
    }
  });

  it('without a map behaves as before', () => {
    const m = buildTileMesh(grid, 1, 0, 3, land);
    expect(m.sea.every((v) => v === 0)).toBe(true);
  });
});
