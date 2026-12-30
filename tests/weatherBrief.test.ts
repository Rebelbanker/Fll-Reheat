import { describe, expect, it } from 'vitest';
import { campaignWeatherAt, campaignWeatherSetup, campaignWeatherWords, refreshCampaignWeather } from '../src/campaign/campaignWeather';
import { newCampaign } from '../src/campaign/state';
import { buildWeatherBrief, nextFront } from '../src/mission/weatherBrief';
import { classifySynoptic, makeSynopticModel, sampleSynoptic, sampleWeatherMap, synopticScene, trailAirAt, trailOutlook, WeatherSystem } from '../src/sim';

const ORIGIN = { lat: 63.985, lon: -22.6056 };
const model = (seed: number) => makeSynopticModel({ seed, origin: ORIGIN });

describe('moving weather', () => {
  it('never goes from storm to clear sky, or back, within an hour', () => {
    let worstPressure = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const m = model(seed);
      let before = sampleSynoptic(synopticScene(m, 0), 0, 0);
      for (let h = 1; h <= 120; h++) {
        const now = sampleSynoptic(synopticScene(m, h), 0, 0);
        const pair = [classifySynoptic(before), classifySynoptic(now)];
        expect(pair.includes('storm') && pair.includes('clear'), `seed ${seed} hour ${h}`).toBe(false);
        worstPressure = Math.max(worstPressure, Math.abs(now.pressureHpa - before.pressureHpa));
        expect(Math.hypot(now.windE - before.windE, now.windN - before.windN)).toBeLessThan(13);
        before = now;
      }
    }
    // Fast deepening Atlantic lows drop the barometer by a few millibars an hour, not more.
    expect(worstPressure).toBeGreaterThan(1);
    expect(worstPressure).toBeLessThan(6);
  });
});

describe('campaign weather', () => {
  it('gives the flight the same weather as the briefing', () => {
    const c = newCampaign('normal', 21);
    c.elapsedHours = 40;
    refreshCampaignWeather(c);
    const { state, map } = campaignWeatherSetup(c);
    const home = c.airfields.find((a) => a.id === 'BIKF')!;
    const brief = buildWeatherBrief({ state, map, home: { name: 'Keflavik', x: home.x, y: home.y }, route: [{ name: 'DEP', x: home.x, y: home.y }, { name: 'TGT', x: 400_000, y: 60_000 }], zulu: (h) => `+${h}` });
    const s = sampleWeatherMap(map, home.x, home.y);
    expect(brief.home.words).toBe(campaignWeatherWords(c));
    expect(brief.home.windKt).toBeCloseTo(state.windMs * s.windFactor * 1.943844, 3);
    expect(brief.home.qnhMb).toBe(Math.round(campaignWeatherAt(c, home.x, home.y).pressureHpa));
    expect(brief.route[1]!.minutes).toBe(Math.round(Math.hypot(400_000 - home.x, 60_000 - home.y) / 235 / 60));
    expect(brief.outlook.map((o) => o.hoursAhead)).toEqual([3, 6, 12, 24]);
    expect(brief.synopsis.length).toBe(2);
    expect(brief.hazards.length).toBeGreaterThan(0);
    // The trail heights are those of the air the flight will have.
    const air = new WeatherSystem(state, undefined, map);
    const trailAt = (ft: number) => trailOutlook(trailAirAt(air, home.x, home.y, ft / 3.28084), 0.8).strength;
    expect(trailAt(brief.trails!.fromFt - 1000)).toBeLessThan(0.3);
    expect(trailAt((brief.trails!.fromFt + brief.trails!.toFt) / 2)).toBeGreaterThan(0.3);
    const front = nextFront(map, home.x, home.y);
    if (front) expect(front.hoursAhead).toBeLessThanOrEqual(24);
  });
});
