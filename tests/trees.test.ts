import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { GROUND, LC_CELLS, LC_CELL_M, LandCoverField, decodeLandCover, lcClass, lcConifer, lcCover } from '../src/world/landcover';
import { CROWN_SCALE, TREES_PER_CELL, TREE_STRIDE, plantTrees, treeGround } from '../src/world/trees';

/** A ground-cover byte: class in the low 4 bits, canopy cover 0-7 above it, the top bit set for conifers. */
const cell = (cls: number, cover: number, conifer: boolean) => cls | (cover << 4) | (conifer ? 128 : 0);

function field(fill: (c: number, r: number) => number): LandCoverField {
  const bytes = new Uint8Array(LC_CELLS * LC_CELLS);
  for (let r = 0; r < LC_CELLS; r++) for (let c = 0; c < LC_CELLS; c++) bytes[r * LC_CELLS + c] = fill(c, r);
  return new LandCoverField(bytes);
}

/** The packed form build_landcover.py writes: each byte is the step from its left neighbour (wrapping), then zlib. */
function pack(f: LandCoverField): Uint8Array {
  const delta = new Uint8Array(f.bytes.length);
  for (let r = 0; r < LC_CELLS; r++) {
    for (let c = 0; c < LC_CELLS; c++) {
      const i = r * LC_CELLS + c;
      delta[i] = c === 0 ? f.bytes[i]! : (f.bytes[i]! - f.bytes[i - 1]!) & 255;
    }
  }
  return new Uint8Array(deflateSync(Buffer.from(delta)));
}

describe('ground-cover map', () => {
  it('splits a byte into class, canopy cover and conifer flag', () => {
    const b = cell(GROUND.forest, 5, true);
    expect(lcClass(b)).toBe(GROUND.forest);
    expect(lcCover(b)).toBe(5);
    expect(lcConifer(b)).toBe(true);
    expect(lcConifer(cell(GROUND.shrub, 2, false))).toBe(false);
    expect(lcCover(cell(GROUND.water, 0, false))).toBe(0);
  });

  it('survives packing and unpacking exactly', async () => {
    const original = field((c, r) => cell((c * 3 + r) % 11, (c + r * 5) % 8, (c ^ r) % 3 === 0));
    const back = await decodeLandCover(pack(original));
    expect(Array.from(back.bytes.subarray(0, 5000))).toEqual(Array.from(original.bytes.subarray(0, 5000)));
    expect(Array.from(back.bytes.subarray(LC_CELLS * 300, LC_CELLS * 300 + 5000))).toEqual(Array.from(original.bytes.subarray(LC_CELLS * 300, LC_CELLS * 300 + 5000)));
    expect(back.bytes.length).toBe(LC_CELLS * LC_CELLS);
  });

  it('refuses a tile of the wrong size', async () => {
    await expect(decodeLandCover(new Uint8Array(deflateSync(Buffer.alloc(100))))).rejects.toThrow(/expected/);
  });

  it('reads the cell that holds a point, clamping at the tile edge', () => {
    const f = field((c, r) => (c === 3 && r === 2 ? 99 : 0));
    expect(f.at(3 * LC_CELL_M + 5, 2 * LC_CELL_M + 5)).toBe(99);
    expect(f.at(3 * LC_CELL_M - 0.1, 2 * LC_CELL_M + 5)).toBe(0);
    expect(f.at(-50, -50)).toBe(f.bytes[0]);
    expect(f.at(1e6, 1e6)).toBe(f.bytes[LC_CELLS * LC_CELLS - 1]);
  });
});

describe('where trees stand', () => {
  const forest = cell(GROUND.forest, 7, true);

  it('plants the same trees every time', () => {
    const f = field(() => forest);
    const a = plantTrees(f, 7, 12, 0, 0, 40, 0);
    const b = plantTrees(f, 7, 12, 0, 0, 40, 0);
    expect(a.nConifer).toBe(b.nConifer);
    expect(Array.from(a.conifer)).toEqual(Array.from(b.conifer));
  });

  it('plants different trees on different tiles and in different batches', () => {
    const f = field(() => forest);
    const a = plantTrees(f, 7, 12, 0, 0, 20, 0);
    const b = plantTrees(f, 8, 12, 0, 0, 20, 0);
    const c = plantTrees(f, 7, 12, 20, 0, 20, 0);
    expect(Array.from(a.conifer.subarray(0, 12))).not.toEqual(Array.from(b.conifer.subarray(0, 12)));
    expect(a.conifer[0]).toBeLessThan(20 * LC_CELL_M);
    expect(c.conifer[0]).toBeGreaterThanOrEqual(20 * LC_CELL_M);
  });

  it('puts about the tabulated number of trees in a fully covered cell, and fewer in the sparse level', () => {
    const f = field(() => forest);
    const n = 40;
    const near = plantTrees(f, 3, 4, 100, 100, n, 0);
    const far = plantTrees(f, 3, 4, 100, 100, n, 1);
    expect(near.nConifer / (n * n)).toBeGreaterThan(TREES_PER_CELL[0]! * 0.9);
    expect(near.nConifer / (n * n)).toBeLessThan(TREES_PER_CELL[0]! * 1.1);
    expect(far.nConifer / (n * n)).toBeGreaterThan(TREES_PER_CELL[1]! * 0.8);
    expect(far.nConifer / (n * n)).toBeLessThan(TREES_PER_CELL[1]! * 1.2);
    expect(far.nConifer).toBeLessThan(near.nConifer / 3);
    // The sparse level has wider crowns, to cover about as much ground.
    const mean = (a: Float32Array, k: number) => {
      let s = 0;
      for (let i = k; i < a.length; i += TREE_STRIDE) s += a[i]!;
      return s / (a.length / TREE_STRIDE);
    };
    expect(mean(far.conifer, 3) / mean(near.conifer, 3)).toBeCloseTo(CROWN_SCALE[1]! / CROWN_SCALE[0]!, 1);
  });

  it('plants no trees where the canopy is 0, or on water, snow or nothing', () => {
    for (const b of [cell(GROUND.forest, 0, true), cell(GROUND.water, 7, true), cell(GROUND.snow, 7, false), cell(GROUND.none, 7, false)]) {
      const p = plantTrees(field(() => b), 1, 1, 0, 0, 30, 0);
      expect(p.nConifer + p.nBroad, `byte ${b}`).toBe(0);
    }
    expect(treeGround(GROUND.forest)).toBe(true);
    expect(treeGround(GROUND.shrub)).toBe(true);
    expect(treeGround(GROUND.water)).toBe(false);
  });

  it('sorts conifers and broadleaved trees by the conifer flag', () => {
    const p = plantTrees(field((c) => (c < 20 ? cell(GROUND.forest, 6, true) : cell(GROUND.forest, 6, false))), 2, 2, 0, 0, 40, 0);
    expect(p.nConifer).toBeGreaterThan(0);
    expect(p.nBroad).toBeGreaterThan(0);
    for (let i = 0; i < p.nConifer; i++) expect(p.conifer[i * TREE_STRIDE]!).toBeLessThan(20 * LC_CELL_M);
    for (let i = 0; i < p.nBroad; i++) expect(p.broad[i * TREE_STRIDE]!).toBeGreaterThanOrEqual(20 * LC_CELL_M);
  });

  it('keeps every tree inside its block, with sensible sizes, and thin cover makes smaller trees', () => {
    const f = field(() => forest);
    const p = plantTrees(f, 9, 9, 160, 240, 80, 0);
    for (let i = 0; i < p.nConifer; i++) {
      const o = i * TREE_STRIDE;
      expect(p.conifer[o]!).toBeGreaterThanOrEqual(160 * LC_CELL_M);
      expect(p.conifer[o]!).toBeLessThan(240 * LC_CELL_M);
      expect(p.conifer[o + 1]!).toBeGreaterThanOrEqual(240 * LC_CELL_M);
      expect(p.conifer[o + 1]!).toBeLessThan(320 * LC_CELL_M);
      expect(p.conifer[o + 2]!).toBeGreaterThan(4);
      expect(p.conifer[o + 2]!).toBeLessThan(20);
      expect(p.conifer[o + 5]!).toBeGreaterThanOrEqual(0);
      expect(p.conifer[o + 5]!).toBeLessThanOrEqual(1);
    }
    const sparse = plantTrees(field(() => cell(GROUND.forest, 2, true)), 9, 9, 160, 240, 80, 0);
    const meanHeight = (t: { conifer: Float32Array; nConifer: number }) => {
      let s = 0;
      for (let i = 0; i < t.nConifer; i++) s += t.conifer[i * TREE_STRIDE + 2]!;
      return s / t.nConifer;
    };
    expect(sparse.nConifer).toBeLessThan(p.nConifer / 2);
    expect(meanHeight(sparse)).toBeLessThan(meanHeight(p));
  });

  it('stops at the edge of the map when a block runs past it', () => {
    const f = field(() => forest);
    const p = plantTrees(f, 0, 0, LC_CELLS - 10, LC_CELLS - 10, 80, 0);
    expect(p.nConifer).toBeGreaterThan(0);
    for (let i = 0; i < p.nConifer; i++) {
      expect(p.conifer[i * TREE_STRIDE]!).toBeLessThan(LC_CELLS * LC_CELL_M);
      expect(p.conifer[i * TREE_STRIDE + 1]!).toBeLessThan(LC_CELLS * LC_CELL_M);
    }
  });
});
