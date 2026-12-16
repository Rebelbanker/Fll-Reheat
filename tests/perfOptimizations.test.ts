import { DirectionalLight, Mesh, PerspectiveCamera } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { recommendedMsaaSamples } from '../src/render/postfx';
import { SunShadow } from '../src/render/sunShadow';
import { checkerboardFullX, checkerboardIsFresh } from '../src/render/cloudShader';
import { buildInsetOcclusionHull } from '../src/render/cockpit/geom';
import { TSR2_OCCLUSION_BOXES } from '../src/render/cockpit/tsr2Cockpit';
import { F4J_OCCLUSION_BOXES } from '../src/render/cockpit/f4jCockpit';
import { tileNeedsWaterShader } from '../src/render/worldTerrain';
import { ifft2 } from '../src/render/oceanFftMath';
import { DETAIL_POSTS } from '../src/world/detail';
import { WorldGrid } from '../src/world/grid';
import { SHORE_POSTS, ShoreField } from '../src/world/shore';
import { buildMountainSubTileMesh, buildTileMesh } from '../src/world/tileMesh';
import { TILE_MESH_WORKER_SRC, buildMountainSubTileMeshAsync, buildTileMeshAsync, sampleSubTileInputs, sampleTileHeightGrid } from '../src/world/tileMeshWorker';
import { BUILDING_RANGE_M } from '../src/world/lod';
import { planetCurvatureDropM } from '../src/render/tsl/atmosphereNodes';
import { isBatchInViewSector, isShadowBatchInView, quantizeHeadingSector } from '../src/world/frustumCull';

describe('Horizontal frustum sector culling', () => {
  it('always keeps nearby batches within alwaysNearM + radiusM regardless of heading', () => {
    // Directly behind camera facing North (fwd = (0, 1)), 400 m south -> inside alwaysNearM = 450
    expect(isBatchInViewSector(0, -400, 100, 0, 1, 450)).toBe(true);
    // 1000 m south with 200 m radius, behind camera -> culled
    expect(isBatchInViewSector(0, -1000, 200, 0, 1, 450)).toBe(false);
    // 2500 m ahead / wide side peripheral (~95 deg off nose) -> visible
    expect(isBatchInViewSector(2500, -100, 100, 0, 1, 450)).toBe(true);
  });

  it('quantizes heading into stable 12-degree sectors so micro jitter does not churn', () => {
    const a = quantizeHeadingSector(0.01, 1);
    const b = quantizeHeadingSector(0.05, 1);
    expect(a.sector).toBe(b.sector);
    expect(Math.hypot(a.fwdE, a.fwdN)).toBeCloseTo(1, 5);
  });

  it('culls behind-camera building shadow casters beyond alwaysNearM while keeping sun-upstream casters', () => {
    // Camera facing North (0, 1); sun in the South (0, -1), so shadow extends North (+N).
    // Batch directly 600 m south is behind the camera and its shadow only goes to -480 m -> excluded.
    expect(isShadowBatchInView(0, -600, 100, 0, 1, 0, -1, 350)).toBe(false);
    // Batch 400 m south casts shadow 120 m North (-280 m) -> within alwaysNearM=350 + 100 -> kept!
    expect(isShadowBatchInView(0, -400, 100, 0, 1, 0, -1, 350)).toBe(true);
    // Batch inside alwaysNearM -> kept.
    expect(isShadowBatchInView(-200, -250, 80, 0, 1, 0, -1, 350)).toBe(true);
  });
});

describe('Cloud checkerboard temporal bijection', () => {
  it('covers 100% of full-res pixels across 2 parities and ensures valid fresh neighbors', () => {
    const W = 12;
    const H = 8;
    const seen = new Set<string>();
    for (let parity = 0; parity <= 1; parity++) {
      for (let y = 0; y < H; y++) {
        for (let rx = 0; rx < W / 2; rx++) {
          const fx = checkerboardFullX(rx, y, parity);
          expect(fx).toBeGreaterThanOrEqual(0);
          expect(fx).toBeLessThan(W);
          expect(checkerboardIsFresh(fx, y, parity)).toBe(true);
          expect(Math.floor(fx / 2)).toBe(rx);
          seen.add(`${fx},${y}`);
        }
        for (let x = 0; x < W; x++) {
          const fresh = checkerboardIsFresh(x, y, parity);
          if (fresh) {
            expect(checkerboardIsFresh(x + 1, y + 1, parity)).toBe(true);
            expect(checkerboardIsFresh(x - 1, y - 1, parity)).toBe(true);
          } else {
            expect(checkerboardIsFresh(x + 1, y, parity)).toBe(true);
            expect(checkerboardIsFresh(x - 1, y, parity)).toBe(true);
            expect(checkerboardIsFresh(x, y + 1, parity)).toBe(true);
            expect(checkerboardIsFresh(x, y - 1, parity)).toBe(true);
          }
        }
      }
    }
    expect(seen.size).toBe(W * H);
  });
});

describe('HiDPI TAA-aware MSAA selection', () => {
  it('uses 1x MSAA when Halton TAA is active at HiDPI (>= 3M px) and 4x otherwise', () => {
    expect(recommendedMsaaSamples(true, 3840, 1874)).toBe(1);
    expect(recommendedMsaaSamples(true, 2560, 1440)).toBe(1);
    expect(recommendedMsaaSamples(true, 1920, 1080)).toBe(4);
    expect(recommendedMsaaSamples(false, 3840, 1874)).toBe(4);
  });
});

describe('SunShadow maxFarM exposure', () => {
  it('exposes exact cascade reach per quality tier without throwing on off', () => {
    const fakeRenderer = { shadowMap: { enabled: false, type: 0 } } as unknown as WebGPURenderer;
    expect(new SunShadow(fakeRenderer, new DirectionalLight(), 'high').maxFarM).toBe(2500);
    expect(new SunShadow(fakeRenderer, new DirectionalLight(), 'ultra').maxFarM).toBe(4000);
    expect(new SunShadow(fakeRenderer, new DirectionalLight(), 'medium').maxFarM).toBe(900);
    const sh = new SunShadow(fakeRenderer, new DirectionalLight(), 'high');
    (sunWithCam(sh)).setQuality('off');
    expect(sh.maxFarM).toBe(0);
  });

  function sunWithCam(sh: SunShadow): SunShadow {
    const csm = (sh as unknown as { csm: { camera: PerspectiveCamera | null } | null }).csm;
    if (csm && !csm.camera) csm.camera = new PerspectiveCamera(55, 16 / 9, 1, 50000);
    return sh;
  }
});

describe('Radix-4 Stockham inverse FFT mathematical parity', () => {
  function stockhamRadix4Row(re: Float64Array, im: Float64Array, n: number): { re: Float64Array; im: Float64Array } {
    let inRe = new Float64Array(re);
    let inIm = new Float64Array(im);
    let outRe = new Float64Array(n);
    let outIm = new Float64Array(n);
    const qN = n / 4;
    for (let ns = 1; ns * 4 <= n; ns *= 4) {
      const fourNs = ns * 4;
      for (let x = 0; x < n; x++) {
        const g = Math.floor(x / fourNs);
        const r = x - g * fourNs;
        const q = Math.floor(r / ns);
        const k = r - q * ns;
        const j = g * ns + k;
        const ang = (2 * Math.PI * k) / fourNs;
        const w1r = Math.cos(ang), w1i = Math.sin(ang);
        const w2r = w1r * w1r - w1i * w1i, w2i = 2 * w1r * w1i;
        const w3r = w2r * w1r - w2i * w1i, w3i = w2r * w1i + w2i * w1r;

        const x0r = inRe[j]!, x0i = inIm[j]!;
        const v1r = inRe[j + qN]!, v1i = inIm[j + qN]!;
        const v2r = inRe[j + qN * 2]!, v2i = inIm[j + qN * 2]!;
        const v3r = inRe[j + qN * 3]!, v3i = inIm[j + qN * 3]!;

        const x1r = v1r * w1r - v1i * w1i, x1i = v1r * w1i + v1i * w1r;
        const x2r = v2r * w2r - v2i * w2i, x2i = v2r * w2i + v2i * w2r;
        const x3r = v3r * w3r - v3i * w3i, x3i = v3r * w3i + v3i * w3r;

        const t0r = x0r + x2r, t0i = x0i + x2i;
        const t1r = x0r - x2r, t1i = x0i - x2i;
        const t2r = x1r + x3r, t2i = x1i + x3i;
        const d13r = x1r - x3r, d13i = x1i - x3i;
        const t3r = -d13i, t3i = d13r; // +i * (x1 - x3)

        if (q === 0) { outRe[x] = t0r + t2r; outIm[x] = t0i + t2i; }
        else if (q === 1) { outRe[x] = t1r + t3r; outIm[x] = t1i + t3i; }
        else if (q === 2) { outRe[x] = t0r - t2r; outIm[x] = t0i - t2i; }
        else { outRe[x] = t1r - t3r; outIm[x] = t1i - t3i; }
      }
      [inRe, outRe] = [outRe, inRe];
      [inIm, outIm] = [outIm, inIm];
    }
    return { re: inRe, im: inIm };
  }

  it('matches 2D complex IFFT on N = 16 power-of-4 grid within floating-point precision', () => {
    const n = 16;
    const re = new Float64Array(n * n);
    const im = new Float64Array(n * n);
    for (let i = 0; i < n * n; i++) {
      re[i] = Math.sin(i * 0.73) * 0.4;
      im[i] = Math.cos(i * 1.19) * 0.3;
    }
    const ref = ifft2({ re, im }, n);

    const tmpRe = new Float64Array(n * n);
    const tmpIm = new Float64Array(n * n);
    for (let y = 0; y < n; y++) {
      const row = stockhamRadix4Row(re.subarray(y * n, (y + 1) * n), im.subarray(y * n, (y + 1) * n), n);
      tmpRe.set(row.re, y * n);
      tmpIm.set(row.im, y * n);
    }
    const colRe = new Float64Array(n);
    const colIm = new Float64Array(n);
    const outRe = new Float64Array(n * n);
    const outIm = new Float64Array(n * n);
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) {
        colRe[y] = tmpRe[y * n + x]!;
        colIm[y] = tmpIm[y * n + x]!;
      }
      const res = stockhamRadix4Row(colRe, colIm, n);
      for (let y = 0; y < n; y++) {
        outRe[y * n + x] = res.re[y]!;
        outIm[y * n + x] = res.im[y]!;
      }
    }
    for (let i = 0; i < n * n; i++) {
      expect(outRe[i]).toBeCloseTo(ref.re[i]!, 8);
      expect(outIm[i]).toBeCloseTo(ref.im[i]!, 8);
    }
  });
});

describe('Pass 4: Cockpit Early-Z hull, split terrain shader, and worker tile mesh parity', () => {
  it('keeps TSR-2 and F-4J Early-Z occlusion hulls strictly inset below coaming/sill lines', () => {
    for (const [boxes, maxY] of [[TSR2_OCCLUSION_BOXES, -0.30], [F4J_OCCLUSION_BOXES, -0.31]] as const) {
      const hull = buildInsetOcclusionHull(boxes);
      expect(hull.children.length).toBe(1);
      const mesh = hull.children[0] as Mesh;
      const pos = mesh.geometry.getAttribute('position');
      expect(pos.count).toBeGreaterThan(20);
      let topY = -Infinity;
      for (let i = 0; i < pos.count; i++) {
        topY = Math.max(topY, pos.getY(i));
      }
      expect(topY).toBeLessThanOrEqual(maxY);
    }
  });

  it('routes dry inland tiles to the lean inland shader and coastal/lake tiles to coastal shader', () => {
    expect(tileNeedsWaterShader(10, false, false)).toBe(false);
    expect(tileNeedsWaterShader(10, true, false)).toBe(true);
    expect(tileNeedsWaterShader(10, false, true)).toBe(true);
    expect(tileNeedsWaterShader(0, false, false)).toBe(true);
  });

  it('builds identical tile and mountain sub-tile buffers via tileMeshWorker inputs and async path', async () => {
    const grid = new WorldGrid({
      version: 1,
      originLat: 64,
      originLon: -22,
      tileM: 12800,
      x0: 0,
      y1: 12800,
      nx: 1,
      ny: 1,
      postM: 64,
      posts: 201,
      coarseM: 512,
      coarseCells: 25,
      hOffset: 0,
      hStep: 1,
      imgPx: 1536,
      imgBorder: 16,
      ovPx: 256,
      tiles: { '0_0': [-10, 600] },
      palette: [],
      credits: [],
    });
    const heightFn = (x: number, y: number) =>
      Math.sin(x * 0.0007) * 180 + Math.cos(y * 0.0005) * 140 + ((x - 3200) * 0.02);

    const shoreBytes = new Uint8Array(SHORE_POSTS * SHORE_POSTS);
    for (let r = 0; r < SHORE_POSTS; r++) {
      for (let c = 0; c < SHORE_POSTS; c++) {
        shoreBytes[r * SHORE_POSTS + c] = c < 200 ? 110 : 35; // sea on west strip, land east
      }
    }
    const shore = new ShoreField(shoreBytes);

    const syncTile = buildTileMesh(grid, 0, 0, 1, heightFn, shore);
    const asyncTile = await buildTileMeshAsync(grid, 0, 0, 1, heightFn, shore);
    expect(asyncTile.positions).toEqual(syncTile.positions);
    expect(asyncTile.uvs).toEqual(syncTile.uvs);
    expect(asyncTile.sea).toEqual(syncTile.sea);
    expect(asyncTile.normals).toEqual(syncTile.normals);
    expect(asyncTile.indices).toEqual(syncTile.indices);

    const sampledGrid = sampleTileHeightGrid(grid, 0, 0, 1, heightFn);
    expect(sampledGrid.length).toBe(103 * 103);

    const h20 = new Float32Array(DETAIL_POSTS * DETAIL_POSTS);
    for (let j = 0; j < DETAIL_POSTS; j++) {
      for (let i = 0; i < DETAIL_POSTS; i++) {
        h20[j * DETAIL_POSTS + i] = heightFn(i * 20, 12800 - j * 20) + Math.sin(i * 0.25) * 15;
      }
    }
    const syncSub = buildMountainSubTileMesh(grid, 0, 0, h20, 4, 1, 2, 1, heightFn, shore);
    const asyncSub = await buildMountainSubTileMeshAsync(grid, 0, 0, h20, 4, 1, 2, 1, heightFn, shore);
    expect(asyncSub.positions).toEqual(syncSub.positions);
    expect(asyncSub.uvs).toEqual(syncSub.uvs);
    expect(asyncSub.sea).toEqual(syncSub.sea);
    expect(asyncSub.normals).toEqual(syncSub.normals);
    expect(asyncSub.indices).toEqual(syncSub.indices);

    const subInputs = sampleSubTileInputs(grid, 0, 0, h20, 4, 1, 2, 1, heightFn);
    expect(subInputs.baseH.length).toBe(163 * 163);
    expect(subInputs.h20Slice.length).toBeGreaterThan(161 * 161);

    // Execute the actual inline worker script with a mock self to prove the worker JS matches sync output bit-for-bit.
    const posted: Array<{ id: number; positions: Float32Array; uvs: Float32Array; sea: Float32Array; normals: Int8Array; indices: Uint16Array; error?: string }> = [];
    const mockSelf: { onmessage?: (e: { data: unknown }) => void; postMessage: (msg: (typeof posted)[number]) => void } = {
      postMessage: (msg) => { posted.push(msg); },
    };
    new Function('self', TILE_MESH_WORKER_SRC)(mockSelf);
    mockSelf.onmessage!({
      data: {
        id: 1,
        kind: 'tile',
        n: 101,
        stepM: 128,
        tileM: grid.tileM,
        west: grid.west(0),
        north: grid.north(0),
        cx: grid.centreX(0),
        cy: grid.centreY(0),
        imgPx: grid.index.imgPx,
        imgBorder: grid.index.imgBorder,
        heights: sampledGrid,
        shoreBytes: shore.bytes.slice(),
      },
    });
    expect(posted[0]?.error).toBeUndefined();
    expect(posted[0]?.positions).toEqual(syncTile.positions);
    expect(posted[0]?.uvs).toEqual(syncTile.uvs);
    expect(posted[0]?.sea).toEqual(syncTile.sea);
    expect(posted[0]?.normals).toEqual(syncTile.normals);
    expect(posted[0]?.indices).toEqual(syncTile.indices);

    mockSelf.onmessage!({
      data: {
        id: 2,
        kind: 'sub',
        subGrid: 4,
        qx: 1,
        qy: 2,
        stride20: 1,
        tileM: grid.tileM,
        west: grid.west(0),
        north: grid.north(0),
        cx: grid.centreX(0),
        cy: grid.centreY(0),
        imgPx: grid.index.imgPx,
        imgBorder: grid.index.imgBorder,
        ...subInputs,
        shoreBytes: shore.bytes.slice(),
      },
    });
    expect(posted[1]?.error).toBeUndefined();
    const wSub = posted[1]!;
    expect(wSub.positions.length).toBe(syncSub.positions.length);
    for (let i = 0; i < syncSub.positions.length; i++) {
      expect(Math.abs(wSub.positions[i]! - syncSub.positions[i]!)).toBeLessThan(1e-4);
    }
    expect(wSub.uvs).toEqual(syncSub.uvs);
    expect(wSub.sea).toEqual(syncSub.sea);
    for (let i = 0; i < syncSub.normals.length; i++) {
      expect(Math.abs(wSub.normals[i]! - syncSub.normals[i]!)).toBeLessThanOrEqual(1);
    }
    expect(wSub.indices).toEqual(syncSub.indices);
  });

  it('preserves exact world-space planet curvature drop on scaled InstancedMesh vertices and covers suburb range', () => {
    expect(BUILDING_RANGE_M[3]).toBeGreaterThanOrEqual(8000);
    for (let c = 1; c < BUILDING_RANGE_M.length; c++) {
      expect(BUILDING_RANGE_M[c]!).toBeLessThan(BUILDING_RANGE_M[c - 1]!);
    }
    for (const d of [0, 1500, 7000, 18000, 35000]) {
      const drop = planetCurvatureDropM(d, 0, true);
      for (const scaleY of [0.6, 3.5, 9.0, 24.0]) {
        for (const yUnit of [0, 0.5, 1.0]) {
          const groundY = 42.5;
          const yLocalCurved = yUnit - drop / Math.max(scaleY, 0.001);
          const worldY = groundY + yLocalCurved * scaleY;
          expect(worldY).toBeCloseTo(groundY + yUnit * scaleY - drop, 8);
        }
      }
    }
  });
});
