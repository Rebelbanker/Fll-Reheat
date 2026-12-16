import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { resolveGraphicsProfile, graphicsProfileToParams } from '../src/mission/graphics';
import type { BlobSource } from '../src/world/blobs';
import { DETAIL_POSTS, decodeDetailHeights, detailNormalMap } from '../src/world/detail';
import { WorldGrid, type WorldIndex } from '../src/world/grid';
import { TiledHeights } from '../src/world/heights';
import { WorldStreamer } from '../src/world/streamer';

// Build C2: the 20 m terrain detail layer (src/world/detail.ts, the streamer's 'd' tiles, the Fine Terrain Relief switch).

const index: WorldIndex = {
  version: 1, originLat: 64, originLon: -22.6, tileM: 12800, x0: 0, y1: 12800, nx: 2, ny: 1, postM: 64, posts: 201, coarseM: 256,
  coarseCells: 50, hOffset: 100, hStep: 0.05, imgPx: 1536, imgBorder: 6, ovPx: 256,
  tiles: { '0_0': [0, 100], '1_0': [0, 100] }, palette: [], credits: [],
};

/** Same packing as tools/world/common.py pack_heights. */
function packHeights(h: Float64Array | number[], rows: number, cols: number): Uint8Array {
  const q = new Uint16Array(rows * cols);
  for (let k = 0; k < q.length; k++) q[k] = Math.round((h[k]! + index.hOffset) / index.hStep);
  const d = new Uint16Array(q.length);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const k = r * cols + c;
      d[k] = c === 0 ? q[k]! : (q[k]! - q[k - 1]!) & 0xffff;
    }
  }
  return new Uint8Array(deflateSync(Buffer.from(d.buffer)));
}

function plane(fn: (x: number, z: number) => number, posts = DETAIL_POSTS, step = 20): number[] {
  const out: number[] = [];
  for (let j = 0; j < posts; j++) for (let i = 0; i < posts; i++) out.push(fn(i * step, j * step));
  return out;
}

describe('20 m detail normal map', () => {
  it('decodes the tool format and leans the normal away from rising ground', async () => {
    // Height rises 0.5 m per metre eastwards (x); rows run north to south (z).
    const h = await decodeDetailHeights(packHeights(plane((x) => 10 + 0.5 * x * 0.01), DETAIL_POSTS, DETAIL_POSTS), index);
    expect(h[1]! - h[0]!).toBeCloseTo(0.1, 1);
    const map = detailNormalMap(h);
    const o = (300 * DETAIL_POSTS + 300) * 4;
    const nx = map[o]! / 255 * 2 - 1;
    expect(nx).toBeLessThan(-0.003); // leans west, away from the eastward rise
    expect(Math.abs(map[o + 1]! - 128)).toBeLessThanOrEqual(1); // no north-south lean
    expect(Math.abs(map[o + 2]! - 128)).toBeLessThanOrEqual(1); // an even slope is neither hollow nor ridge
    expect(map[o + 3]).toBe(255);
  });

  it('gives the exact normal of a steep slope and marks gullies and ridges', () => {
    const steep = Float32Array.from(plane((_x, z) => -0.75 * z)); // falls 0.75 m per metre southwards
    const m = detailNormalMap(steep);
    const o = (200 * DETAIL_POSTS + 200) * 4;
    expect(m[o + 1]! / 255 * 2 - 1).toBeCloseTo(0.75 / Math.hypot(0.75, 1), 1); // leans south (z+), downhill
    const bowl = Float32Array.from(plane((x, z) => ((x - 6400) ** 2 + (z - 6400) ** 2) * 0.002));
    const dome = Float32Array.from(plane((x, z) => -((x - 6400) ** 2 + (z - 6400) ** 2) * 0.002));
    const c = (320 * DETAIL_POSTS + 320) * 4 + 2;
    expect(detailNormalMap(bowl)[c]).toBeGreaterThan(130);
    expect(detailNormalMap(dome)[c]).toBeLessThan(126);
  });

  it('refuses a tile of the wrong size', () => {
    expect(() => detailNormalMap(new Float32Array(10))).toThrow(/wrong size/);
  });
});

describe('streaming the detail tiles', () => {
  const coarse = new Float32Array((1 * 50 + 1) * (2 * 50 + 1));
  const flatH = packHeights(new Array(201 * 201).fill(5), 201, 201);
  const flatD = packHeights(new Array(DETAIL_POSTS * DETAIL_POSTS).fill(5), DETAIL_POSTS, DETAIL_POSTS);

  function source(withDetail: boolean, asked: string[]): BlobSource {
    return {
      async fetchBlob(path: string) {
        asked.push(path);
        if (path.startsWith('h/')) return flatH;
        if (path.startsWith('d/')) return withDetail ? flatD : null;
        return null;
      },
    };
  }

  it('loads detail tiles near the aircraft when the world folder has them', async () => {
    const grid = new WorldGrid(index);
    const asked: string[] = [];
    const s = new WorldStreamer(grid, new TiledHeights(grid, coarse), source(true, asked), {
      heightRadiusM: 30000, imageryRadiusM: 0, landcoverRadiusM: 0, detailRadiusM: 30000, maxInFlight: 4, lookAheadS: 0,
    });
    await s.preload(6400, 6400, 30000, 0, 0, 30000);
    expect(s.detail.size).toBe(2);
    expect(s.problems).toEqual([]);
  });

  it('stops asking, without complaint, when the folder predates the detail layer', async () => {
    const grid = new WorldGrid(index);
    const asked: string[] = [];
    const s = new WorldStreamer(grid, new TiledHeights(grid, coarse), source(false, asked), {
      heightRadiusM: 30000, imageryRadiusM: 0, landcoverRadiusM: 0, detailRadiusM: 30000, maxInFlight: 1, lookAheadS: 0,
    });
    await s.preload(6400, 6400, 30000, 0, 0, 0);
    for (let k = 0; k < 20; k++) {
      s.update(6400 + k * 400, 6400);
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(s.detail.size).toBe(0);
    expect(asked.filter((p) => p.startsWith('d/')).length).toBe(1);
    expect(s.problems).toEqual([]);
  });

  it('never loads them when the radius is 0', async () => {
    const grid = new WorldGrid(index);
    const asked: string[] = [];
    const s = new WorldStreamer(grid, new TiledHeights(grid, coarse), source(true, asked), {
      heightRadiusM: 30000, imageryRadiusM: 0, landcoverRadiusM: 0, detailRadiusM: 0, maxInFlight: 4, lookAheadS: 0,
    });
    await s.preload(6400, 6400, 30000, 0, 0, 30000);
    expect(asked.some((p) => p.startsWith('d/'))).toBe(false);
  });
});

describe('Fine Terrain Relief switch', () => {
  it('is off on Low, on from Medium up, and survives the address round trip', () => {
    expect(resolveGraphicsProfile('low').fineTerrain).toBe(false);
    expect(resolveGraphicsProfile('medium').fineTerrain).toBe(true);
    expect(resolveGraphicsProfile('ultra').fineTerrain).toBe(true);
    expect(resolveGraphicsProfile('high', { fineTerrain: false }).fineTerrain).toBe(false);
    expect(graphicsProfileToParams('high', { fineTerrain: false }).fineterrain).toBe('0');
    expect(graphicsProfileToParams('low').fineterrain).toBe('0');
  });
});
