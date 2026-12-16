// Season & March 1986 timeframe lock: single March 1986 season, air temperature profile, and coercion of legacy choices/URLs.
import { describe, expect, it } from 'vitest';
import { DEFAULT_SEASON_ID, MARCH_1986_SEASON, SEASON_PRESETS, isSeasonId, marchAirTemperatureC, seasonPreset } from '../src/sim/season';
import { applyChoice, choiceFromParams, defaultChoice, describeChoice, sanitizeChoice } from '../src/mission/mission';

const q = (s: string) => new URLSearchParams(s);

describe('March 1986 season anchor', () => {
  it('locks SEASON_PRESETS to the single March 1986 Iceland preset', () => {
    expect(SEASON_PRESETS).toHaveLength(1);
    expect(DEFAULT_SEASON_ID).toBe('march');
    expect(SEASON_PRESETS[0]).toEqual(MARCH_1986_SEASON);
    expect(MARCH_1986_SEASON).toMatchObject({
      id: 'march',
      snowlineM: 220,
      drab: 0.55,
      steam: 1.45,
      seaLevelTempC: 1.0,
      freezingLevelM: 155,
      declinationDeg: -2.5,
      startDayOfMonth: 14,
      monthLabel: 'MAR',
      year: 1986,
    });
  });

  it('computes realistic sub-zero March air temperatures aloft', () => {
    expect(marchAirTemperatureC(0)).toBeCloseTo(1.0, 4);
    expect(marchAirTemperatureC(MARCH_1986_SEASON.freezingLevelM)).toBeCloseTo(0, 1);
    expect(marchAirTemperatureC(3000)).toBeCloseTo(1.0 - 0.0065 * 3000, 3);
    expect(marchAirTemperatureC(12000)).toBeCloseTo(marchAirTemperatureC(11000), 6);
  });

  it('accepts only march and rejects legacy/invalid season ids', () => {
    expect(seasonPreset('march')).toEqual(MARCH_1986_SEASON);
    expect(isSeasonId('march')).toBe(true);
    for (const bad of ['winter', 'spring', 'summer', 'autumn', 'monsoon', 3, undefined]) {
      expect(seasonPreset(bad)).toBeUndefined();
      expect(isSeasonId(bad)).toBe(false);
    }
  });
});

describe('March 1986 season choice handling', () => {
  it('defaults to march and coerces any legacy season or URL param to march', () => {
    expect(defaultChoice().season).toBe('march');
    expect(sanitizeChoice({ season: 'winter' }).season).toBe('march');
    expect(sanitizeChoice({ season: 'summer' }).season).toBe('march');
    expect(sanitizeChoice({ season: 4 }).season).toBe('march');
    expect(choiceFromParams(q('season=spring')).season).toBe('march');
    expect(choiceFromParams(q('season=nonsense')).season).toBe('march');
  });

  it('does not write a season parameter or append season to the description', () => {
    const out = applyChoice(q('season=winter'), defaultChoice());
    expect(out.has('season')).toBe(false);
    expect(describeChoice(defaultChoice())).not.toContain('march');
    expect(describeChoice({ ...defaultChoice(), season: 'winter' })).not.toContain('winter');
  });
});
