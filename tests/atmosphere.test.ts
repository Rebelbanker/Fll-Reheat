import { describe, expect, it } from 'vitest';
import { atmosphere, calibratedAirspeed, SEA_LEVEL_DENSITY, SEA_LEVEL_SOUND_SPEED } from '../src/sim';

describe('standard atmosphere', () => {
  it('matches the published sea-level values', () => {
    const a = atmosphere(0);
    expect(a.temperature).toBeCloseTo(288.15, 2);
    expect(a.pressure).toBeCloseTo(101325, 0);
    expect(a.density).toBeCloseTo(1.225, 3);
    expect(a.soundSpeed).toBeCloseTo(340.29, 1);
    expect(SEA_LEVEL_DENSITY).toBeCloseTo(1.225, 3);
    expect(SEA_LEVEL_SOUND_SPEED).toBeCloseTo(340.29, 1);
  });

  it('matches the published values at the tropopause (11 km) and 20 km', () => {
    const t = atmosphere(11000);
    expect(t.temperature).toBeCloseTo(216.65, 1);
    expect(t.pressure).toBeCloseTo(22632, -1);
    expect(t.density).toBeCloseTo(0.3639, 3);
    const h = atmosphere(20000);
    expect(h.pressure).toBeCloseTo(5474.9, -1);
    expect(h.density).toBeCloseTo(0.0880, 3);
  });

  it('shifts temperature but not pressure for a hot or cold day', () => {
    const hot = atmosphere(0, 15);
    expect(hot.temperature).toBeCloseTo(303.15, 2);
    expect(hot.pressure).toBeCloseTo(101325, 0);
    expect(hot.density).toBeLessThan(1.225);
  });

  it('gets steadily thinner with height', () => {
    let last = Infinity;
    for (let h = 0; h <= 30000; h += 500) {
      const d = atmosphere(h).density;
      expect(d).toBeLessThan(last);
      last = d;
    }
  });

  it('gives calibrated airspeed equal to true airspeed at sea level', () => {
    for (const mach of [0.2, 0.5, 0.8, 1.2, 1.8]) {
      const a = atmosphere(0);
      expect(calibratedAirspeed(mach, a.pressure)).toBeCloseTo(mach * a.soundSpeed, 0);
    }
  });

  it('reads lower than true airspeed at altitude', () => {
    const a = atmosphere(11000);
    const cas = calibratedAirspeed(0.8, a.pressure);
    expect(cas).toBeLessThan(0.8 * a.soundSpeed * 0.6);
    expect(cas).toBeGreaterThan(100);
  });
});
