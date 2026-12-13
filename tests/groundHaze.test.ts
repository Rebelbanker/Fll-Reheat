import { afterEach, describe, expect, it } from 'vitest';
import { createGroundHazeFogNode, HAZE_SCALE_M, HAZE_STRENGTH, hazeFactor, hazeMean, hazyFog, installGroundHaze } from '../src/render/groundHaze';
import { atmoUniforms } from '../src/render/tsl/atmosphereNodes';

describe('ground haze maths', () => {
  it('is 1 at sea level, falls to about 0.37 one scale height up, and to nothing high up', () => {
    expect(hazeMean(0, 0)).toBeCloseTo(1, 6);
    expect(hazeMean(HAZE_SCALE_M, HAZE_SCALE_M)).toBeCloseTo(Math.exp(-1), 6);
    expect(hazeMean(8000, 8000)).toBeLessThan(1e-9);
    expect(hazeMean(-50, -50)).toBeCloseTo(1, 6); // below the sea counts as at it
  });

  it('averages along a sloping ray, and matches a brute-force sum of the same ray', () => {
    for (const [a, b] of [[0, 800], [1200, 0], [300, 900], [60, 40], [2500, 30]] as const) {
      let sum = 0;
      const n = 20000;
      for (let i = 0; i < n; i++) sum += Math.exp(-(a + ((b - a) * (i + 0.5)) / n) / HAZE_SCALE_M);
      expect(hazeMean(a, b)).toBeCloseTo(sum / n, 4);
      expect(hazeMean(a, b)).toBeCloseTo(hazeMean(b, a), 10);
    }
  });

  it('has no jump where the closed form switches to the flat-ray form', () => {
    const a = 100;
    const step = 0.01 * HAZE_SCALE_M;
    const below = hazeMean(a, a + step * 0.999);
    const above = hazeMean(a, a + step * 1.001);
    expect(Math.abs(below - above)).toBeLessThan(1e-4);
  });

  it('thickens the fog low down and leaves the fog alone high up', () => {
    expect(hazeFactor(0, 0)).toBeCloseTo(1 + HAZE_STRENGTH, 6);
    expect(hazeFactor(6000, 6000)).toBeCloseTo(1, 6);
    expect(hazeFactor(200, 200)).toBeGreaterThan(hazeFactor(1500, 1500));
  });

  it('makes a distant sea clearly hazier along the surface than the same distance looking straight down', () => {
    const d = 0.000048;
    const along = hazyFog(d, 15000, 150, 0);
    const plain = 1 - Math.exp(-d * d * 15000 * 15000);
    expect(along).toBeGreaterThan(plain + 0.1);
    // Looking down from 3000 m the path through the layer is short, so it barely changes.
    const down = hazyFog(d, 3000, 3000, 0);
    const downPlain = 1 - Math.exp(-d * d * 3000 * 3000);
    expect(down - downPlain).toBeLessThan(0.03);
    // A ridge above the layer, seen from the layer, is clearer than a low hill the same distance away.
    expect(hazyFog(d, 10000, 150, 900)).toBeLessThan(hazyFog(d, 10000, 150, 40));
  });

  it('never goes past 1 and rises with distance', () => {
    let last = 0;
    for (let r = 0; r <= 60000; r += 1000) {
      const f = hazyFog(0.00005, r, 100, 20);
      expect(f).toBeGreaterThanOrEqual(last);
      expect(f).toBeLessThanOrEqual(1);
      last = f;
    }
  });
});

describe('installing the haze into three', () => {
  afterEach(() => {
    installGroundHaze(HAZE_STRENGTH, HAZE_SCALE_M);
  });

  it('syncs shared atmosphere uniforms and builds TSL Scene.fogNode cleanly', () => {
    expect(installGroundHaze(2.2, 320)).toBe(true);
    expect(atmoUniforms.hazeStrength.value).toBeCloseTo(2.2, 6);
    expect(atmoUniforms.hazeScaleM.value).toBe(320);
    expect(createGroundHazeFogNode()).toBeDefined();

    expect(installGroundHaze(0)).toBe(false);
    expect(atmoUniforms.hazeStrength.value).toBe(0);
  });

  it('refuses nonsense strengths instead of writing them into uniforms', () => {
    expect(installGroundHaze(Number.NaN)).toBe(false);
    expect(Number.isFinite(atmoUniforms.hazeStrength.value)).toBe(true);
    expect(atmoUniforms.hazeStrength.value).toBe(0);
    expect(installGroundHaze(-3)).toBe(false);
    expect(atmoUniforms.hazeStrength.value).toBe(0);
  });

  it('updates height scale safely when installed with custom values', () => {
    installGroundHaze(1.5, 400);
    expect(atmoUniforms.hazeStrength.value).toBeCloseTo(1.5, 6);
    expect(atmoUniforms.hazeScaleM.value).toBe(400);
  });
});
