import { describe, expect, it } from 'vitest';
import {
  CONTRAIL_TEMP_K, condensationCone, contrailLifetimeS, contrailStrength, heatShimmerStrength, humidityFromWeather, tyreSmokeAmount, tyreSmokeSeconds, vortexStrength,
} from '../src/sim/airEffects';
import { atmosphere } from '../src/sim/atmosphere';

describe('contrails', () => {
  it('form only in the cold air high up, not near the ground, and not in the warm air under 8 km', () => {
    expect(contrailStrength(288, 1, 0.5)).toBe(0);
    expect(contrailStrength(atmosphere(5000).temperature, 1, 0.5)).toBe(0);
    expect(contrailStrength(atmosphere(11000).temperature, 1, 0.5)).toBeGreaterThan(0.5);
  });
  it('are faint at the threshold and thicker the colder it is', () => {
    const a = contrailStrength(CONTRAIL_TEMP_K + 1, 1, 0.5);
    const b = contrailStrength(CONTRAIL_TEMP_K - 3, 1, 0.5);
    const c = contrailStrength(CONTRAIL_TEMP_K - 8, 1, 0.5);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
  });
  it('need the engine working, and reheat thickens them', () => {
    const cold = atmosphere(11000).temperature;
    expect(contrailStrength(cold, 0, 0.5)).toBe(0);
    expect(contrailStrength(cold, 0.6, 0.5)).toBeGreaterThan(0);
    expect(contrailStrength(cold, 0.6, 0.4, 1)).toBeGreaterThan(contrailStrength(cold, 0.6, 0.4, 0));
  });
  it('hang about much longer in damp air', () => {
    expect(contrailLifetimeS(1)).toBeGreaterThan(3 * contrailLifetimeS(0));
    expect(contrailLifetimeS(0)).toBeGreaterThan(10);
  });
  it('stay within 0 to 1', () => {
    for (const t of [180, 220, 232, 250, 300]) for (const th of [0, 0.5, 1]) for (const h of [0, 0.5, 1]) for (const r of [0, 1]) {
      const v = contrailStrength(t, th, h, r);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('wingtip vortices', () => {
  it('need a hard pull in damp air: nothing in level flight or in dry air', () => {
    expect(vortexStrength(1, 1000, 0.9)).toBe(0);
    expect(vortexStrength(5, 1000, 0.1)).toBe(0);
    expect(vortexStrength(5, 1000, 0.9)).toBeGreaterThan(0.9);
  });
  it('grow with the load and fade out high up', () => {
    expect(vortexStrength(3, 1000, 0.9)).toBeLessThan(vortexStrength(4, 1000, 0.9));
    expect(vortexStrength(5, 12000, 0.9)).toBe(0);
  });
});

describe('transonic vapour cone', () => {
  it('appears round Mach 1 and only there', () => {
    expect(condensationCone(0.5, 500, 0.9)).toBe(0);
    expect(condensationCone(0.98, 500, 0.9)).toBeGreaterThan(0.9);
    expect(condensationCone(1.05, 500, 0.9)).toBeGreaterThan(0.5);
    expect(condensationCone(1.5, 500, 0.9)).toBe(0);
  });
  it('needs damp air and low altitude', () => {
    expect(condensationCone(0.98, 500, 0.1)).toBe(0);
    expect(condensationCone(0.98, 9000, 0.9)).toBe(0);
  });
});

describe('tyre smoke', () => {
  it('comes from a fast touchdown, more for a harder arrival, and none from slow taxiing or a wet runway', () => {
    expect(tyreSmokeAmount(10, 1)).toBe(0);
    expect(tyreSmokeAmount(80, 0.3)).toBeGreaterThan(0.3);
    expect(tyreSmokeAmount(80, 2)).toBeGreaterThan(tyreSmokeAmount(80, 0.3));
    expect(tyreSmokeAmount(80, 1, 1)).toBeLessThan(tyreSmokeAmount(80, 1, 0));
  });
  it('lasts longer at higher speed', () => {
    expect(tyreSmokeSeconds(90)).toBeGreaterThan(tyreSmokeSeconds(35));
  });
});

describe('heat shimmer and humidity', () => {
  it('is strongest in reheat at low speed and nearly gone at idle in fast flight', () => {
    expect(heatShimmerStrength(1, 1, 0)).toBeGreaterThan(0.9);
    expect(heatShimmerStrength(0.3, 0, 0)).toBeLessThan(0.1);
    expect(heatShimmerStrength(1, 1, 1.2)).toBeLessThan(heatShimmerStrength(1, 1, 0));
  });
  it('humidity follows overcast and rain, within 0 to 1', () => {
    expect(humidityFromWeather(0, 0)).toBeLessThan(humidityFromWeather(1, 0));
    expect(humidityFromWeather(1, 1)).toBe(1);
    expect(humidityFromWeather(-1, -1)).toBeGreaterThanOrEqual(0);
  });
});
