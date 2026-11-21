import { describe, expect, it } from 'vitest';
import { LAKE_MAX_POSTS, levelInlandVoids } from '../src/world/lakes';

// Inland no-data holes (filled with 0 m by the world builder) are lifted to the lake's shore level; the sea, coastal lagoons and bays are left alone.

const N = 40;
/** A flat N x N array at `base` metres. */
const flat = (base: number): Float32Array => new Float32Array(N * N).fill(base);
const put = (h: Float32Array, r0: number, c0: number, rows: number, cols: number, v: number) => {
  for (let r = r0; r < r0 + rows; r++) for (let c = c0; c < c0 + cols; c++) h[r * N + c] = v;
};

describe('levelInlandVoids', () => {
  it('lifts a pit in a plateau to the height of its shore', () => {
    const h = flat(400);
    put(h, 15, 12, 8, 10, 0);
    const fix = levelInlandVoids(h, N, N);
    expect(fix.patches).toBe(1);
    expect(fix.posts).toBe(80);
    for (let r = 15; r < 23; r++) for (let c = 12; c < 22; c++) expect(h[r * N + c]).toBe(400);
  });

  it('uses a low part of the shore, so a lake in a valley sits at its lowest bank', () => {
    const h = new Float32Array(N * N);
    // A valley sloping up to the east and west: shore posts are 100 m at the lake, rising to 300 m.
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) h[r * N + c] = 100 + 10 * Math.abs(c - 20);
    put(h, 16, 18, 6, 4, 0);
    levelInlandVoids(h, N, N);
    const level = h[17 * N + 19]!;
    expect(level).toBeGreaterThan(95);
    expect(level).toBeLessThan(140);
  });

  it('leaves the sea alone: a patch that runs off the edge of the array, even under tall cliffs', () => {
    const h = flat(120);
    put(h, 0, 0, N, 8, 0);
    const before = Array.from(h);
    const fix = levelInlandVoids(h, N, N);
    expect(fix.patches).toBe(0);
    expect(Array.from(h)).toEqual(before);
  });

  it('leaves a coastal lagoon alone: its shore is only a few metres above the water', () => {
    const h = flat(3);
    put(h, 10, 10, 6, 6, 0);
    const fix = levelInlandVoids(h, N, N);
    expect(fix.patches).toBe(0);
    expect(h[12 * N + 12]).toBe(0);
  });

  it('fills a void that sits inside a lake which has real surface data around it', () => {
    const h = flat(136.5);
    put(h, 10, 10, 20, 20, 0);
    put(h, 18, 18, 6, 6, 136.7); // an island of real surface data inside the hole... which is shore of the inner hole too
    const fix = levelInlandVoids(h, N, N);
    expect(fix.patches).toBeGreaterThanOrEqual(1);
    expect(h[12 * N + 12]).toBeCloseTo(136.5, 1);
  });

  it('leaves a patch bigger than the limit alone', () => {
    const h = flat(300);
    put(h, 5, 5, 30, 30, 0); // 900 posts
    expect(levelInlandVoids(h, N, N, 12, 800).patches).toBe(0);
    expect(levelInlandVoids(h, N, N, 12, 1000).patches).toBe(1);
    expect(LAKE_MAX_POSTS).toBeGreaterThan(1000);
  });

  it('does nothing twice', () => {
    const h = flat(250);
    put(h, 20, 20, 5, 5, 0);
    expect(levelInlandVoids(h, N, N).patches).toBe(1);
    expect(levelInlandVoids(h, N, N).patches).toBe(0);
  });

  it('does not touch land or lakes that already have a surface', () => {
    const h = flat(250);
    put(h, 20, 20, 5, 5, 251.2);
    const before = Array.from(h);
    expect(levelInlandVoids(h, N, N).patches).toBe(0);
    expect(Array.from(h)).toEqual(before);
  });

  it('checks the size of the array', () => {
    expect(() => levelInlandVoids(new Float32Array(10), 4, 4)).toThrow(/heights for a 4 x 4/);
  });
});
