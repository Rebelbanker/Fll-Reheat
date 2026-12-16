import { describe, expect, it } from 'vitest';
import { graphicsProfileToParams, resolveGraphicsProfile } from '../src/mission/graphics';
import {
  ANCHOR_SUN_ELEVATION_DEG, SKY_LUT_H, SKY_LUT_W, decodeSkyLutV, encodeSkyLutV, fillSkyViewLut, makeSkyPaletteCache, skyPalette,
  skyPaletteRatio, skyRadiance, sunTintAt,
} from '../src/render/skyModel';
import { setPhysicalSky, setPlanetCurvature, updateSkyViewLut } from '../src/render/sky';
import { atmoUniforms, planetCurvatureDropM } from '../src/render/tsl/atmosphereNodes';
import { sunPosition } from '../src/sim/timeOfDay';

const lum = (c: readonly number[]): number => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

describe('the physical sky model (Build C5a)', () => {
  it('has a blue zenith in daylight: more blue than green, more green than red', () => {
    const z = skyRadiance(30, 90, 0, 0, 1);
    expect(z[2]).toBeGreaterThan(z[1]);
    expect(z[1]).toBeGreaterThan(z[0]);
    expect(z[0]).toBeGreaterThan(0);
  });

  it('keeps the anchor sun height near March solar noon while March afternoon sits lower', () => {
    expect(Math.abs(sunPosition(12).elevationDeg - ANCHOR_SUN_ELEVATION_DEG)).toBeLessThan(1);
    expect(sunPosition(14.5).elevationDeg).toBeLessThan(ANCHOR_SUN_ELEVATION_DEG);
  });

  it('turns the sun redder as it lowers, and dark red at the horizon', () => {
    const high = sunTintAt(60, 0, 1);
    const mid = sunTintAt(15, 0, 1);
    const low = sunTintAt(3, 0, 1);
    expect(high[0]).toBe(1);
    // Blue falls faster than green, and both fall as the sun lowers.
    expect(mid[2] / mid[0]).toBeLessThan(high[2] / high[0]);
    expect(low[2] / low[0]).toBeLessThan(mid[2] / mid[0]);
    expect(low[1]).toBeLessThan(mid[1]);
    expect(low[2]).toBeLessThan(0.2);
  });

  it('is exactly the old palette at the anchor sun height (every ratio is 1)', () => {
    const r = skyPaletteRatio(ANCHOR_SUN_ELEVATION_DEG);
    for (const c of [r.zenith, r.horizon, r.ambient, r.sunTintRatio]) for (const v of c) expect(v).toBeCloseTo(1, 9);
  });

  it('warms the horizon and darkens the sky as the sun sets, and goes dark in the night', () => {
    const noon = skyPaletteRatio(40);
    const evening = skyPaletteRatio(3);
    const night = skyPaletteRatio(-12);
    // The horizon reddens (blue falls more than red) and everything dims.
    expect(evening.horizon[2] / evening.horizon[0]).toBeLessThan(noon.horizon[2] / noon.horizon[0]);
    expect(lum(evening.zenith)).toBeLessThan(lum(skyPaletteRatio(ANCHOR_SUN_ELEVATION_DEG).zenith));
    expect(lum(night.zenith)).toBeLessThan(1e-3);
    expect(lum(night.horizon)).toBeLessThan(1e-3);
  });

  it('dims steadily from sunset into twilight', () => {
    let last = Infinity;
    for (const el of [6, 3, 0, -2, -4, -8]) {
      const p = skyPalette(el);
      const l = lum(p.zenith);
      expect(l).toBeLessThanOrEqual(last);
      last = l;
    }
  });

  it('shows more haze scattering near the sun with more aerosol', () => {
    const clean = skyRadiance(24, 10, 15, 0, 0.5);
    const hazy = skyRadiance(24, 10, 15, 0, 3);
    expect(lum(hazy)).toBeGreaterThan(lum(clean));
  });

  it('caps the ratios so a near-zero anchor channel cannot blow a colour up', () => {
    for (const el of [90, 70, 24, 3, -2, -10]) {
      const r = skyPaletteRatio(el);
      for (const c of [r.zenith, r.horizon, r.ambient]) for (const v of c) expect(v).toBeLessThanOrEqual(4.0001);
    }
  });

  it('recomputes only after the sun has moved a quarter of a degree', () => {
    const get = makeSkyPaletteCache();
    const a = get(10);
    expect(get(10.1)).toBe(a);
    expect(get(10.3)).not.toBe(a);
    expect(get(10.3, 1.5)).not.toBe(get(10.3, 1));
  });
});

describe('the physical sky switch', () => {
  it('is on in every tier, can be turned off, and shows in the address as ?atmo=', () => {
    for (const t of ['low', 'medium', 'high', 'ultra'] as const) expect(resolveGraphicsProfile(t).physicalSky).toBe(true);
    expect(resolveGraphicsProfile('high', { physicalSky: false }).physicalSky).toBe(false);
    expect(graphicsProfileToParams('high').atmo).toBe('physical');
    expect(graphicsProfileToParams('high', { physicalSky: false }).atmo).toBe('painted');
  });

  it('also drives the far-haze match to the sky horizon band (the old look has no match)', () => {
    setPhysicalSky(false);
    expect(atmoUniforms.skyMatch.value).toBe(0);
    setPhysicalSky(true);
    expect(atmoUniforms.skyMatch.value).toBe(1);
  });
});

describe('Sky-View LUT and planet curvature (Build C5b)', () => {
  it('round-trips non-linear horizon latitude packing with dense sampling at the horizon', () => {
    for (const deg of [-85, -15, -2, 0, 2, 15, 85]) {
      const rad = (deg * Math.PI) / 180;
      const v = encodeSkyLutV(rad);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      expect(decodeSkyLutV(v)).toBeCloseTo(rad, 6);
    }
    const horizonSpan = encodeSkyLutV((5 * Math.PI) / 180) - encodeSkyLutV(0);
    const zenithSpan = encodeSkyLutV((85 * Math.PI) / 180) - encodeSkyLutV((80 * Math.PI) / 180);
    expect(horizonSpan).toBeGreaterThan(zenithSpan * 5);
  });

  it('fills a 128x64 Sky-View LUT with finite values, darker stratosphere at altitude, and warm sunset glow toward sun', () => {
    const seaLevel = new Float32Array(SKY_LUT_W * SKY_LUT_H * 4);
    const highAlt = new Float32Array(SKY_LUT_W * SKY_LUT_H * 4);
    fillSkyViewLut(seaLevel, 24.2, 0, 1);
    fillSkyViewLut(highAlt, 24.2, 14000, 1);
    for (let i = 0; i < seaLevel.length; i++) {
      expect(Number.isFinite(seaLevel[i]!)).toBe(true);
      expect(seaLevel[i]!).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(highAlt[i]!)).toBe(true);
    }
    const zenithIdx = ((SKY_LUT_H - 1) * SKY_LUT_W + 0) * 4;
    expect(lum(Array.from(highAlt.subarray(zenithIdx, zenithIdx + 3)))).toBeLessThan(
      lum(Array.from(seaLevel.subarray(zenithIdx, zenithIdx + 3))) * 0.4,
    );

    const dusk = new Float32Array(SKY_LUT_W * SKY_LUT_H * 4);
    fillSkyViewLut(dusk, 1.0, 0, 1);
    const rowHorizon = Math.floor(encodeSkyLutV((3 * Math.PI) / 180) * SKY_LUT_H);
    const rowHigh = Math.floor(encodeSkyLutV((45 * Math.PI) / 180) * SKY_LUT_H);
    const sunSideIdx = (rowHorizon * SKY_LUT_W + 1) * 4;
    const antiSideIdx = (rowHorizon * SKY_LUT_W + SKY_LUT_W - 2) * 4;
    const highSideIdx = (rowHigh * SKY_LUT_W + SKY_LUT_W / 2) * 4;
    // Toward setting sun: brighter forward Mie glow than anti-solar sky, and warmer than higher sky
    expect(lum(Array.from(dusk.subarray(sunSideIdx, sunSideIdx + 3)))).toBeGreaterThan(
      lum(Array.from(dusk.subarray(antiSideIdx, antiSideIdx + 3))),
    );
    expect(dusk[sunSideIdx]! / Math.max(dusk[sunSideIdx + 2]!, 1e-6)).toBeGreaterThan(
      dusk[highSideIdx]! / Math.max(dusk[highSideIdx + 2]!, 1e-6),
    );
  });

  it('skips redundant Sky-View LUT recomputes until sun/altitude moves enough', () => {
    setPhysicalSky(true);
    expect(updateSkyViewLut(0, 1, true)).toBe(true);
    expect(updateSkyViewLut(100, 1)).toBe(false);
    expect(updateSkyViewLut(500, 1)).toBe(true);
  });

  it('computes authentic Earth curvature drop (~78 m at 32 km, ~0 m overhead) with curvature toggle', () => {
    expect(planetCurvatureDropM(0, 0, true)).toBe(0);
    expect(planetCurvatureDropM(32000, 0, true)).toBeCloseTo(80.36, 1);
    expect(planetCurvatureDropM(32000, 0, false)).toBe(0);
    setPlanetCurvature(false);
    expect(atmoUniforms.curvature.value).toBe(0);
    setPlanetCurvature(true);
    expect(atmoUniforms.curvature.value).toBe(1);
  });
});
