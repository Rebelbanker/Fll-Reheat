import { describe, expect, it } from 'vitest';
import { SHADOW_HALF_M, SHADOW_STANDOFF_M, shadowDepthRange, sunCastsShadow } from '../src/render/sunShadow';

describe('sun shadow box', () => {
  it('reaches past the ground point the shadow lands on when the aircraft is low', () => {
    const r = shadowDepthRange(30, 0.4); // 30 m up, sun 23.6 degrees high: the shadow lands 75 m along the light
    expect(r.near).toBeLessThan(SHADOW_STANDOFF_M);
    expect(r.far).toBeGreaterThan(SHADOW_STANDOFF_M + 75);
  });

  it('keeps the depth range bounded high up, where only the aircraft itself needs to be covered', () => {
    const r = shadowDepthRange(20000, 0.5);
    expect(r.far).toBeLessThan(SHADOW_STANDOFF_M + 400);
    expect(r.far).toBeGreaterThan(r.near);
  });

  it('copes with a sun on the horizon and an aircraft on the ground', () => {
    for (const [agl, y] of [[0, 0.5], [0, 0.0], [-5, 0.1], [100, 0.01]] as const) {
      const r = shadowDepthRange(agl, y);
      expect(Number.isFinite(r.near) && Number.isFinite(r.far)).toBe(true);
      expect(r.far).toBeGreaterThan(r.near);
    }
  });

  it('casts no shadow with the sun on or below the horizon', () => {
    expect(sunCastsShadow(0.4)).toBe(true);
    expect(sunCastsShadow(0.01)).toBe(false);
    expect(sunCastsShadow(-0.3)).toBe(false);
  });

  it('is wide enough for the 27 m TSR-2 in any direction', () => {
    expect(SHADOW_HALF_M * Math.SQRT2).toBeGreaterThan(27);
  });
});
