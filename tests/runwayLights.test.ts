import { describe, expect, it } from 'vitest';
import {
  LIGHT_CUTOFF, LIGHT_FULL_M, LIGHT_HAZE_REACH, LIGHT_MIN_PX, approachStrobeMaterial, buildApproachStrobeSprites,
  buildRunwayLightSprites, lightGlow, lightHazeTransmission, lightIntensity, lightRangeM, runwayLightMaterial,
} from '../src/render/runwayLights';
import { hazeVisibilityM } from '../src/sim';

// The runway lights must obey the air: fainter with distance, dimmed by haze, gone in thick fog or cloud (the bug was lights drawn with fog
// switched off, a crisp string of dots 40 km away through haze).

const CLEAR = 0.000048; // the game's normal clear-day fog density

describe('runway light visibility', () => {
  it('is full strength close in and fades with range in clear air', () => {
    expect(lightGlow(500)).toBe(1);
    expect(lightGlow(LIGHT_FULL_M)).toBe(1);
    expect(lightGlow(2 * LIGHT_FULL_M)).toBeCloseTo(0.5, 6);
    expect(lightGlow(40000)).toBeLessThan(lightGlow(20000));
  });

  it('is dimmed by haze and never brightens with range', () => {
    let last = 2;
    for (let d = 100; d <= 80000; d *= 1.3) {
      const v = lightIntensity(d, CLEAR * 3);
      expect(v).toBeLessThanOrEqual(last + 1e-12);
      last = v;
    }
    expect(lightIntensity(15000, CLEAR * 3)).toBeLessThan(lightIntensity(15000, CLEAR));
  });

  it('is gone beyond a few kilometres in poor visibility', () => {
    // Poor visibility: the game's haze x3 (a thick-haze day), then cloud-thick fog.
    const poor = CLEAR * 3;
    const vis = hazeVisibilityM(poor);
    expect(lightRangeM(poor)).toBeLessThan(vis * (LIGHT_HAZE_REACH + 0.5));
    expect(lightIntensity(40000, poor)).toBeLessThan(LIGHT_CUTOFF);
    const cloud = CLEAR + 0.0055; // inside cloud: the fog the weather rig adds
    expect(lightRangeM(cloud)).toBeLessThan(1200);
    expect(lightIntensity(5000, cloud)).toBeLessThan(LIGHT_CUTOFF);
  });

  it('shows further in clear air than in haze, and lights outlast the scene', () => {
    expect(lightRangeM(CLEAR)).toBeGreaterThan(lightRangeM(CLEAR * 3));
    // Lights are seen further than the ground in the same air (a light punches through haze that hides a hillside).
    expect(lightRangeM(CLEAR * 3)).toBeGreaterThan(hazeVisibilityM(CLEAR * 3));
  });

  it('transmission is 1 with no haze and falls as exp-squared', () => {
    expect(lightHazeTransmission(30000, 0)).toBe(1);
    const x = (0.0002 * 3000) / LIGHT_HAZE_REACH;
    expect(lightHazeTransmission(3000, 0.0002)).toBeCloseTo(Math.exp(-x * x), 9);
  });

  it('range limit is consistent with the cutoff', () => {
    const r = lightRangeM(CLEAR * 2);
    expect(lightIntensity(r * 0.98, CLEAR * 2)).toBeGreaterThanOrEqual(LIGHT_CUTOFF);
    expect(lightIntensity(r * 1.05, CLEAR * 2)).toBeLessThan(LIGHT_CUTOFF);
  });
});

describe('runway light shader', () => {
  it('builds instanced TSL PointNode sprites obeying depth and physical haze constants', () => {
    expect(LIGHT_MIN_PX).toBeGreaterThan(0);
    const m = runwayLightMaterial();
    expect(m.fog).toBe(false);
    expect(m.depthWrite).toBe(false);
    expect(m.transparent).toBe(true);
    expect(m.fragmentNode).toBeDefined();

    const s = approachStrobeMaterial();
    expect(s.depthWrite).toBe(false);
    expect(s.fragmentNode).toBeDefined();

    const lights = buildRunwayLightSprites(new Float32Array([0, 10, 0, 10, 10, 0]), new Float32Array([1, 1, 1, 1, 0, 0]));
    expect(lights.count).toBe(2);
    const strobes = buildApproachStrobeSprites(new Float32Array([0, 10, -100]), new Float32Array([0.25]));
    expect(strobes.count).toBe(1);
  });
});
