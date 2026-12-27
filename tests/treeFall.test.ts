import { describe, expect, it } from 'vitest';
import { felledMatrix, treeFall, treeFallReach } from '../src/world/treeFall';

describe('trees and bombs', () => {
  it('clears the crater, fells trees away from the burst and leaves the rest standing', () => {
    const b = { x: 1000, y: 2000, r: 7 };
    expect(treeFall(b, 1005, 2000)).toBe('gone');
    expect(treeFall(b, 1000 + treeFallReach(b) + 0.1, 2000)).toBeNull();
    const north = treeFall(b, 1000, 2016) as number;
    expect(Math.sin(north)).toBeGreaterThan(0.9);
    const m = new Float32Array(16);
    felledMatrix(m, 0, 1000, 2016, 50, 10, 4, Math.PI / 2, 2);
    // The tip lies 10 m along the ground to the north (-z) and follows the slope up.
    expect(m[6]!).toBeLessThan(-9.7);
    expect(m[5]!).toBeGreaterThan(1);
    expect(Math.hypot(m[4]!, m[5]!, m[6]!)).toBeCloseTo(10, 4);
  });
});
