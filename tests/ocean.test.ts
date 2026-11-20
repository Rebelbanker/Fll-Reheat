import { describe, expect, it } from 'vitest';
import { BEAUFORT_MS, buildWaveTable, foamAt, foamCoverage, seaStateFromBeaufort, travelDirection, waveField, GRAVITY } from '../src/render/oceanSpectrum';

describe('ocean wave table', () => {
  it('is the same every time (no randomness between runs)', () => {
    const a = buildWaveTable(seaStateFromBeaufort(6));
    const b = buildWaveTable(seaStateFromBeaufort(6));
    expect(Array.from(a.k)).toEqual(Array.from(b.k));
    expect(a.foamThreshold).toBe(b.foamThreshold);
  });

  it('sorts waves longest first, so the shader can stop at the first one a pixel cannot resolve', () => {
    const t = buildWaveTable(seaStateFromBeaufort(6));
    for (let i = 1; i < t.count; i++) expect(t.k[i]!).toBeGreaterThanOrEqual(t.k[i - 1]!);
  });

  it('obeys deep-water dispersion: omega = sqrt(g k)', () => {
    const t = buildWaveTable(seaStateFromBeaufort(5));
    for (let i = 0; i < t.count; i++) expect(t.omega[i]!).toBeCloseTo(Math.sqrt(GRAVITY * t.k[i]!), 9);
  });

  it('keeps every direction a unit vector', () => {
    const t = buildWaveTable(seaStateFromBeaufort(6));
    for (let i = 0; i < t.count; i++) expect(Math.hypot(t.dirX[i]!, t.dirZ[i]!)).toBeCloseTo(1, 9);
  });

  it('gives a significant wave height in the range seen at that wind force', () => {
    // Observed: Bf 4 about 1-2 m, Bf 6 about 3-4 m, Bf 8 about 5-7 m (fully developed, plus swell).
    const hs = (bf: number) => buildWaveTable(seaStateFromBeaufort(bf)).hs;
    expect(hs(4)).toBeGreaterThan(1);
    expect(hs(4)).toBeLessThan(3);
    expect(hs(6)).toBeGreaterThan(2.5);
    expect(hs(6)).toBeLessThan(5.5);
    expect(hs(8)).toBeGreaterThan(4.5);
    expect(hs(8)).toBeLessThan(9);
    expect(hs(8)).toBeGreaterThan(hs(6));
    expect(hs(6)).toBeGreaterThan(hs(4));
  });

  it('puts the wind sea around the wind direction and the swell on its own heading', () => {
    const state = seaStateFromBeaufort(6, 250);
    const t = buildWaveTable(state);
    const [wx, wz] = travelDirection(state.windFromDeg);
    const [sx, sz] = travelDirection(state.swellFromDeg);
    // The energy-weighted mean direction of the waves lies between the two headings, not opposite either.
    let ex = 0;
    let ez = 0;
    let e = 0;
    for (let i = 0; i < t.count; i++) {
      const w = t.amp[i]! ** 2;
      ex += w * t.dirX[i]!;
      ez += w * t.dirZ[i]!;
      e += w;
    }
    ex /= e;
    ez /= e;
    expect(ex * wx + ez * wz).toBeGreaterThan(0.6);
    expect(ex * sx + ez * sz).toBeGreaterThan(0.6);
  });

  it('waves travel the way the wind blows: a wind FROM the west moves the sea toward the east', () => {
    const [dx] = travelDirection(270);
    expect(dx).toBeGreaterThan(0.99);
    const [, dz] = travelDirection(180); // from the south: travels north = three -z
    expect(dz).toBeLessThan(-0.99);
  });

  it('moves the pattern with time at the speed deep-water physics gives', () => {
    const t = buildWaveTable(seaStateFromBeaufort(6));
    // Pick the longest wave and check its crest moves at omega / k.
    const i = 0;
    const speed = t.omega[i]! / t.k[i]!;
    expect(speed).toBeGreaterThan(8);
    const th = (x: number, z: number, time: number) => t.k[i]! * (t.dirX[i]! * x + t.dirZ[i]! * z) + t.phase[i]! - t.omega[i]! * time;
    // A point travelling with the wave keeps the same phase.
    expect(th(speed * 3 * t.dirX[i]!, speed * 3 * t.dirZ[i]!, 3)).toBeCloseTo(th(0, 0, 0), 6);
  });

  it('is calm at Beaufort 0 and has no foam there', () => {
    const t = buildWaveTable(seaStateFromBeaufort(0));
    expect(t.hs).toBeLessThan(1.5);
    expect(foamCoverage(BEAUFORT_MS[0]!)).toBeLessThan(1e-4);
    expect(t.foamThreshold).toBe(-1);
  });
});

describe('whitecaps', () => {
  /** Mean foam strength over a patch of sea, using the same sums as the shader. */
  const coverage = (bf: number) => {
    const t = buildWaveTable(seaStateFromBeaufort(bf));
    let sum = 0;
    const n = 4000;
    let seed = 99;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < n; i++) sum += foamAt(t, rnd() * 5000, rnd() * 5000, rnd() * 600);
    return sum / n;
  };

  it('grows steeply with wind force, matching the observed law (a few per cent at Bf 6, much more at Bf 9)', () => {
    const c4 = coverage(4);
    const c6 = coverage(6);
    const c9 = coverage(9);
    expect(c4).toBeLessThan(c6);
    expect(c6).toBeLessThan(c9);
    expect(c6).toBeGreaterThan(0.015);
    expect(c6).toBeLessThan(0.07);
    expect(c9).toBeGreaterThan(0.1);
  });

  it('matches the target coverage for the wind it was calibrated for', () => {
    const bf = 7;
    const target = foamCoverage(seaStateFromBeaufort(bf).windMs);
    expect(coverage(bf)).toBeGreaterThan(target * 0.6);
    expect(coverage(bf)).toBeLessThan(target * 1.5);
  });

  it('puts foam on the crests: foam is more likely where the surface is high than in the troughs', () => {
    const t = buildWaveTable(seaStateFromBeaufort(7));
    let high = 0;
    let low = 0;
    let nHigh = 0;
    let nLow = 0;
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 6000; i++) {
      const x = rnd() * 5000;
      const z = rnd() * 5000;
      const s = waveField(t, x, z, 0);
      const f = foamAt(t, x, z, 0);
      if (s.h > t.hs * 0.2) {
        high += f;
        nHigh++;
      } else if (s.h < -t.hs * 0.2) {
        low += f;
        nLow++;
      }
    }
    expect(high / nHigh).toBeGreaterThan(low / nLow);
  });
});
