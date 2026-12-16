import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  DETAIL_POSTS,
  DETAIL_STEP_M,
  buildDetailReliefHalf,
  computeErosionField,
  floatToHalf,
} from '../src/world/detail';
import { decodeDetailReliefAsync } from '../src/world/detailWorker';
import { WorldGrid, type WorldIndex } from '../src/world/grid';
import { SHORE_POSTS, ShoreField } from '../src/world/shore';
import { MOUNTAIN_RELIEF_THRESHOLD_M, buildMountainSubTileMesh, buildTileMesh } from '../src/world/tileMesh';

function halfToFloat(h: number): number {
  const s = (h & 0x8000) ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x03ff;
  if (e === 0) return s * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * Math.pow(2, e - 15) * (1 + f / 1024);
}

const testIndex: WorldIndex = {
  version: 1,
  originLat: 64,
  originLon: -22.6,
  tileM: 12800,
  x0: 0,
  y1: 12800,
  nx: 1,
  ny: 1,
  postM: 64,
  posts: 201,
  coarseM: 256,
  coarseCells: 50,
  hOffset: 100,
  hStep: 0.05,
  imgPx: 1536,
  imgBorder: 6,
  ovPx: 256,
  tiles: { '0_0': [0, 1200] },
  palette: [],
  credits: [],
};

function packDetail(h: Float32Array): Uint8Array {
  const q = new Uint16Array(h.length);
  for (let k = 0; k < h.length; k++) q[k] = Math.round((h[k]! + testIndex.hOffset) / testIndex.hStep);
  const d = new Uint16Array(h.length);
  for (let r = 0; r < DETAIL_POSTS; r++) {
    const base = r * DETAIL_POSTS;
    for (let c = 0; c < DETAIL_POSTS; c++) {
      d[base + c] = c === 0 ? q[base + c]! : (q[base + c]! - q[base + c - 1]!) & 0xffff;
    }
  }
  return new Uint8Array(deflateSync(Buffer.from(d.buffer)));
}

describe('floatToHalf & geomorphology erosion field', () => {
  it('rounds and carries cleanly across exponent boundaries', () => {
    const samples = [0, -1, 1, 0.9999, 1023.8, 2110, -0.35, 0.0005];
    for (const v of samples) {
      const dec = halfToFloat(floatToHalf(v));
      const tol = Math.max(2e-4, Math.abs(v) * 0.002);
      expect(Math.abs(dec - v)).toBeLessThanOrEqual(tol);
    }
  });

  it('marks sharp convex crests negative and incised drainage gullies positive', () => {
    const posts = 65;
    const h = new Float32Array(posts * posts);
    for (let j = 0; j < posts; j++) {
      for (let i = 0; i < posts; i++) {
        const dx = Math.abs(i - 32);
        const crest = Math.max(0, 260 - dx * 24);
        // Incise a gully down column i=32 toward south (increasing j) on the east flank i=42
        const gx = Math.abs(i - 44);
        const gully = gx <= 3 && j > 15 ? -(3 - gx) * 18 : 0;
        const slopeDownSouth = (posts - j) * 6;
        h[j * posts + i] = 120 + crest + slopeDownSouth * 0.25 + gully;
      }
    }
    const erosion = computeErosionField(h, posts, DETAIL_STEP_M);
    for (let k = 0; k < erosion.length; k++) {
      expect(erosion[k]!).toBeGreaterThanOrEqual(-1);
      expect(erosion[k]!).toBeLessThanOrEqual(1);
    }
    const ridgeVal = erosion[32 * posts + 32]!;
    const gullyVal = erosion[45 * posts + 44]!;
    expect(ridgeVal).toBeLessThan(-0.1);
    expect(gullyVal).toBeGreaterThan(0.1);
  });

  it('packs RGBA16F relief with signed normal XZ, erosion index, and heightM', () => {
    const posts = 33;
    const h = new Float32Array(posts * posts);
    for (let j = 0; j < posts; j++) {
      for (let i = 0; i < posts; i++) {
        // Rises eastward (dh/dx = +0.5) above 200 m
        h[j * posts + i] = 200 + i * DETAIL_STEP_M * 0.5;
      }
    }
    const midPost = 16 * posts + 16;
    const mid = midPost * 4;
    const expectedEr = computeErosionField(h, posts, DETAIL_STEP_M)[midPost]!;
    const halfRgba = buildDetailReliefHalf(h, posts, DETAIL_STEP_M);
    expect(halfRgba.length).toBe(posts * posts * 4);
    const nx = halfToFloat(halfRgba[mid]!);
    const nz = halfToFloat(halfRgba[mid + 1]!);
    const er = halfToFloat(halfRgba[mid + 2]!);
    const heightM = halfToFloat(halfRgba[mid + 3]!);
    expect(nx).toBeCloseTo(-0.5 / Math.hypot(0.5, 1), 2);
    expect(Math.abs(nz)).toBeLessThan(0.01);
    expect(er).toBeCloseTo(expectedEr, 2);
    expect(heightM).toBeCloseTo(200 + 16 * DETAIL_STEP_M * 0.5, 0);
  });
});

describe('adaptive 20 m / 40 m mountain sub-tile meshes', () => {
  const grid = new WorldGrid(testIndex);
  const h20 = new Float32Array(DETAIL_POSTS * DETAIL_POSTS);
  const flatHeight = (x: number, y: number): number => {
    // Low coastal strip along south edge (y < 900), flat lowland in SW quadrant, steep massif in NE quadrant
    if (y < 400) return -5;
    const dx = x - 9000;
    const dy = y - 8000;
    const dist = Math.hypot(dx, dy);
    // Smooth coarse base hill centered in NE quadrant (x=9000, y=8000)
    return 40 + Math.max(0, 700 - dist * 0.25);
  };

  // Fill h20 matching flatHeight plus a sharp 20 m spire (+140 m narrower ridge) inside the NE massif
  for (let gj = 0; gj < DETAIL_POSTS; gj++) {
    const localY = gj * DETAIL_STEP_M;
    const y = grid.north(0) - localY;
    for (let gi = 0; gi < DETAIL_POSTS; gi++) {
      const x = grid.west(0) + gi * DETAIL_STEP_M;
      const base = Math.max(flatHeight(x, y), 0);
      const ridgeDist = Math.abs(x - 9000) + Math.abs(y - 8000) * 0.4;
      const sharpPeak = Math.max(0, 140 - ridgeDist * 1.4);
      h20[gj * DETAIL_POSTS + gi] = flatHeight(x, y) <= 0 ? 0 : base + sharpPeak;
    }
  }

  it('keeps vertex counts under Uint16 limit, seals tile borders seamlessly, and preserves peaks & flat lowlands', () => {
    expect(MOUNTAIN_RELIEF_THRESHOLD_M).toBe(35);

    const mesh64 = buildTileMesh(grid, 0, 0, 0, flatHeight, null);
    // Test 20 m quadrant (NE quadrant qx=2, qy=1 covers [6400..9600] east, [3200..6400] south-from-north)
    const q20 = buildMountainSubTileMesh(grid, 0, 0, h20, 4, 2, 1, 1, flatHeight, null);
    const vertCount = q20.positions.length / 3;
    expect(vertCount).toBeLessThan(65535);
    for (let i = 0; i < q20.indices.length; i++) {
      expect(q20.indices[i]!).toBeLessThan(vertCount);
    }

    // Check outer north tile border verts in qx=0, qy=0 match baseHeight (zero crack against neighboring 64 m/128 m tile)
    const rimQ = buildMountainSubTileMesh(grid, 0, 0, h20, 4, 0, 0, 1, flatHeight, null);
    for (let c = 0; c <= 160; c++) {
      const px = rimQ.positions[c * 3]! + grid.centreX(0);
      const pz = rimQ.positions[c * 3 + 2]!;
      const wy = -pz + grid.centreY(0);
      expect(rimQ.positions[c * 3 + 1]!).toBeCloseTo(Math.max(flatHeight(px, wy), 0), 3);
    }

    // Check 40 m medium quadrant too
    const q40 = buildMountainSubTileMesh(grid, 0, 0, h20, 2, 1, 0, 2, flatHeight, null);
    expect(q40.positions.length / 3).toBeLessThan(65535);

    // Flat coastal strip along south edge (SW quadrant qx=0, qy=3, with shore mask) stays flat / wet=0
    const shoreBytes = new Uint8Array(SHORE_POSTS * SHORE_POSTS).fill(180); // offshore > 0 except top
    const shore = new ShoreField(shoreBytes);
    const coastQ = buildMountainSubTileMesh(grid, 0, 0, h20, 4, 0, 3, 1, flatHeight, shore);
    expect(coastQ.sea[0]).toBe(1);
    expect(coastQ.positions[1]).toBe(0);

    // Peak preservation in NE quadrant: sample the apex vertex near (x=9000, y=8000) -> tile local (2600, -1600)
    let maxY20 = 0;
    for (let i = 0; i < 161 * 161; i++) {
      if (q20.positions[i * 3 + 1]! > maxY20) maxY20 = q20.positions[i * 3 + 1]!;
    }
    let maxY64 = 0;
    for (let i = 0; i < mesh64.positions.length / 3; i++) {
      if (mesh64.positions[i * 3 + 1]! > maxY64) maxY64 = mesh64.positions[i * 3 + 1]!;
    }
    expect(maxY20).toBeGreaterThan(maxY64 + 80); // retains sharp 20 m spire (+140 m) above 64 m hill!
  });

  it('decodes RGBA16F relief in Node fallback asynchronously', async () => {
    const res = await decodeDetailReliefAsync(packDetail(h20), testIndex);
    expect(res.heights.length).toBe(DETAIL_POSTS * DETAIL_POSTS);
    expect(res.halfRgba.length).toBe(DETAIL_POSTS * DETAIL_POSTS * 4);
    expect(res.heights[0]!).toBeCloseTo(h20[0]!, 1);
  });
});
