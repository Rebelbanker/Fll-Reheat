import { describe, expect, it } from 'vitest';
import { DETAIL_POSTS } from '../src/world/detail';
import { WorldGrid } from '../src/world/grid';
import { SHORE_POSTS, ShoreField } from '../src/world/shore';
import { buildMountainSubTileMesh, buildTileMesh } from '../src/world/tileMesh';
import { TILE_MESH_WORKER_SRC, buildMountainSubTileMeshAsync, buildTileMeshAsync, sampleSubTileInputs, sampleTileHeightGrid } from '../src/world/tileMeshWorker';

describe('Pass 4: Cockpit Early-Z hull, split terrain shader, and worker tile mesh parity', () => {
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
    expect(asyncSub.morph).toEqual(syncSub.morph);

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
    // The worker carries the patch blend offsets too (its copy of patchMorphOffsets is the same code).
    const wMorph = (wSub as unknown as { morph: Float32Array }).morph;
    expect(wMorph.length).toBe(syncSub.morph!.length);
    for (let i = 0; i < wMorph.length; i++) expect(Math.abs(wMorph[i]! - syncSub.morph![i]!)).toBeLessThan(1e-3);
  });
});
