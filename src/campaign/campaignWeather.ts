import {
  ICELAND_HIGHLAND, NORWAY_HIGHLAND, SIERRA_HIGHLAND, classifySynoptic, climatePreset, describeLocalWeather, generateWeatherMap, makeSynopticModel, sampleSynoptic, synopticScene,
  weatherPreset, weatherStateFromSynoptic, type SynopticModel, type SynopticSample, type WeatherMap, type WeatherState,
} from '../sim';
import { theaterPackById } from './theaterPacks';
import type { CampaignState } from './types';

// The campaign's weather. The lows and fronts of sim/synoptic.ts run on the campaign clock (`elapsedHours`), so three hours later the sky is
// what three hours of real weather would make of it, and nothing has to be saved but the seed and the hour. `c.weather` holds the nearest
// preset name for the home airfield, for the places that only need a word.
//
// The combat quick start is different: the player picks its weather. It keeps `weatherPicked`, and gets a map with that weather held around the airfield.

type WeatherClock = Pick<CampaignState, 'seed' | 'elapsedHours' | 'packId' | 'polarLowHours' | 'weatherPicked' | 'weather' | 'airfields'>;

export function campaignSynopticModel(c: Pick<CampaignState, 'seed' | 'packId' | 'polarLowHours'>): SynopticModel {
  const pack = theaterPackById(c.packId);
  return makeSynopticModel({
    seed: c.seed,
    origin: { lat: pack.originLat, lon: pack.originLon },
    meanTempC: climatePreset(pack.climateId)?.seaLevelTempC,
    highland: { iceland: ICELAND_HIGHLAND, oslo: NORWAY_HIGHLAND, nevada: SIERRA_HIGHLAND }[pack.weatherRegion],
    moisture: pack.weatherRegion === 'nevada' ? 0.6 : 1,
    polarLows: (c.polarLowHours ?? []).map((hour) => ({ hour })),
  });
}

function homeOf(c: Pick<CampaignState, 'packId' | 'airfields'>): { x: number; y: number } {
  const base = theaterPackById(c.packId).homeBase;
  return c.airfields.find((a) => a.id === base) ?? { x: 0, y: 0 };
}

/** The weather at a place, `hoursAhead` of the campaign clock. */
export function campaignWeatherAt(c: WeatherClock, x: number, y: number, hoursAhead = 0): SynopticSample {
  return sampleSynoptic(synopticScene(campaignSynopticModel(c), c.elapsedHours + hoursAhead), x, y);
}

/** Brings the weather's name up to date with the campaign clock. Call it whenever the clock, the seed or the story's lows change. */
export function refreshCampaignWeather(c: CampaignState): void {
  if (c.weatherPicked) return;
  const home = homeOf(c);
  c.weather = classifySynoptic(campaignWeatherAt(c, home.x, home.y));
}

/** The home airfield's weather in words, snow and rain told apart. */
export function campaignWeatherWords(c: WeatherClock): string {
  if (c.weatherPicked) return weatherPreset(c.weather)?.label ?? c.weather;
  const home = homeOf(c);
  return describeLocalWeather(campaignWeatherAt(c, home.x, home.y));
}

let lastKey = '';
let last: { state: WeatherState; map: WeatherMap } | null = null;

/** What the flight, the theatre map and the briefing all show: the weather at take-off and the map of it. The last one is kept, since maps redraw often. */
export function campaignWeatherSetup(c: WeatherClock): { state: WeatherState; map: WeatherMap } {
  const key = [c.seed, c.packId, c.elapsedHours, c.weatherPicked ? c.weather : '', (c.polarLowHours ?? []).join()].join('|');
  if (last && key === lastKey) return last;
  const home = homeOf(c);
  const model = campaignSynopticModel(c);
  const picked = c.weatherPicked ? weatherPreset(c.weather) : null;
  const state = picked ?? weatherStateFromSynoptic(model, c.elapsedHours, home.x, home.y);
  const map = generateWeatherMap({
    seed: c.seed, model, anchorEastM: home.x, anchorNorthM: home.y, anchorPreset: picked?.id ?? null,
    ...(picked ? { windFromDeg: picked.windFromDeg, windMs: picked.windMs } : { hour: c.elapsedHours }),
  });
  lastKey = key;
  last = { state, map };
  return last;
}
