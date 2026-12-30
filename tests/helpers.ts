// Shared set-up for the tests: loads the real TSR-2 file, the real airfield and the real terrain.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAircraft } from '../src/data/aircraftLoader';
import { makeTerrainWorld, parseDem, type AircraftSpec, type RunwaySpec, type World } from '../src/sim';

const root = fileURLToPath(new URL('..', import.meta.url));

export const rawAircraft = (): unknown => JSON.parse(readFileSync(root + 'content/aircraft/tsr2/aircraft.json', 'utf8'));
export const loadSpec = (): AircraftSpec => parseAircraft(rawAircraft());

const airfield = JSON.parse(readFileSync(root + 'content/airfields/bikf.json', 'utf8'));
export const runway: RunwaySpec = { id: airfield.runways[0].id, widthM: airfield.runways[0].widthM, ends: airfield.runways[0].ends };

export function loadWorld(): World {
  const meta = JSON.parse(readFileSync(root + 'content/terrain/keflavik/meta.json', 'utf8'));
  const buf = readFileSync(root + 'content/terrain/keflavik/height.f32');
  const dem = parseDem(meta, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  return makeTerrainWorld(dem, runway);
}

/** The aircraft with no assist throttle limiter holding the speed back (for measuring what the engines and airframe can do). */
export const withoutSpeedLimiter = (spec: AircraftSpec): AircraftSpec => ({
  ...spec,
  assist: { ...spec.assist, overspeedBandKt: 0 },
});

export const KT = 0.514444;
export const FT = 0.3048;
