// The glue between the weather and the picture: which weather the options pick, and that the sea always agrees with the wind.
import { describe, expect, it } from 'vitest';
import { WEATHER_PRESETS } from '../src/sim';
import { resolveWeather, seaStateFromWeather } from '../src/render/weatherRig';

const angleBetween = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('weather and sea', () => {
  it('gives every weather a sea whose wind is the weather wind, with a swell that comes from roughly the same side', () => {
    for (const p of WEATHER_PRESETS) {
      const sea = seaStateFromWeather(resolveWeather({ preset: p.id, clouds: 'medium' }));
      expect(sea.windMs).toBe(p.windMs);
      expect(sea.windFromDeg).toBe(p.windFromDeg);
      expect(sea.swellHsM).toBe(p.swellHsM);
      expect(angleBetween(sea.swellFromDeg, sea.windFromDeg)).toBeLessThanOrEqual(65);
    }
  });

  it('makes a rougher sea in stronger wind (wave height follows the wind across the presets)', () => {
    const byWind = [...WEATHER_PRESETS].sort((a, b) => a.windMs - b.windMs);
    for (let i = 1; i < byWind.length; i++) expect(byWind[i]!.swellHsM).toBeGreaterThanOrEqual(byWind[i - 1]!.swellHsM);
  });

  it('starts in showers (the weather the sea and wind used to be fixed at) when nothing is asked for, or the name is unknown', () => {
    expect(resolveWeather({ preset: 'showers', clouds: 'medium' }).windFromDeg).toBe(250);
    expect(resolveWeather({ preset: 'no-such-weather', clouds: 'medium' }).id).toBe('showers');
  });

  it('lets the older sea options override the wind and swell, and moves the sea and the air together', () => {
    const w = resolveWeather({ preset: 'clear', windMs: 17, windFromDeg: 100, swellHsM: 5, swellPeriodS: 14, swellFromDeg: 70, clouds: 'medium' });
    expect(w.windMs).toBe(17);
    expect(w.windFromDeg).toBe(100);
    const sea = seaStateFromWeather(w);
    expect(sea).toMatchObject({ windMs: 17, windFromDeg: 100, swellHsM: 5, swellPeriodS: 14, swellFromDeg: 70 });
  });

  it('ignores nonsense in the options and leaves the preset alone', () => {
    const w = resolveWeather({ preset: 'fair', windMs: Number.NaN, windFromDeg: Number.NaN, clouds: 'medium' });
    expect(w.windMs).toBe(WEATHER_PRESETS.find((p) => p.id === 'fair')!.windMs);
  });

  it('removes every cloud when clouds are switched off, so nothing shades the ground that is not there to see', () => {
    const w = resolveWeather({ preset: 'rain', clouds: 'off' });
    expect(w.layers.every((l) => l.cover === 0)).toBe(true);
  });
});
