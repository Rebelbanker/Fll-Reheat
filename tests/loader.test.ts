import { describe, expect, it } from 'vitest';
import { AircraftDataError, parseAircraft } from '../src/data/aircraftLoader';
import { rawAircraft } from './helpers';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('aircraft file loader', () => {
  it('accepts the TSR-2 file', () => {
    const spec = parseAircraft(rawAircraft());
    expect(spec.name).toMatch(/TSR/i);
    expect(spec.mass.emptyKg).toBeGreaterThan(20000);
  });

  it('collects all the problems in one go', () => {
    const raw = clone(rawAircraft()) as Record<string, any>;
    raw.geometry.wingAreaM2 = 'big';
    delete raw.mass.emptyKg;
    try {
      parseAircraft(raw);
    } catch (e) {
      expect((e as AircraftDataError).problems.length).toBeGreaterThanOrEqual(2);
    }
  });
});
