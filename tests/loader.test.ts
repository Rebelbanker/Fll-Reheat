import { describe, expect, it } from 'vitest';
import { AircraftDataError, leafPaths, parseAircraft, unlabelledFields } from '../src/data/aircraftLoader';
import { rawAircraft } from './helpers';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('aircraft file loader', () => {
  it('accepts the TSR-2 file', () => {
    const spec = parseAircraft(rawAircraft());
    expect(spec.name).toMatch(/TSR/i);
    expect(spec.mass.emptyKg).toBeGreaterThan(20000);
  });

  it('labels every number as cited or estimated', () => {
    const raw = rawAircraft();
    expect(unlabelledFields(raw)).toEqual([]);
    expect(leafPaths(raw).length).toBeGreaterThan(100);
  });

  it('explains a wrong type in plain English, naming the field', () => {
    const raw = clone(rawAircraft()) as Record<string, any>;
    raw.geometry.wingAreaM2 = 'big';
    try {
      parseAircraft(raw);
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(AircraftDataError);
      const msg = (e as Error).message;
      expect(msg).toMatch(/wingAreaM2/);
      expect(msg).not.toMatch(/instancePath|must match|\/geometry/);
    }
  });

  it('explains a missing field', () => {
    const raw = clone(rawAircraft()) as Record<string, any>;
    delete raw.mass.emptyKg;
    expect(() => parseAircraft(raw)).toThrow(/emptyKg/);
  });

  it('rejects unknown fields, which are usually typos', () => {
    const raw = clone(rawAircraft()) as Record<string, any>;
    raw.geometry.wingAreaM3 = 65;
    expect(() => parseAircraft(raw)).toThrow(/wingAreaM3/);
  });

  it('checks the gear drawing block: a wrong fold direction or a misspelt field is explained', () => {
    const raw = clone(rawAircraft()) as Record<string, any>;
    raw.gear.units[1].drawing.retract = 'sideways';
    raw.gear.units[2].drawing.wheelRadius = 0.5;
    try {
      parseAircraft(raw);
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(AircraftDataError);
      expect((e as Error).message).toMatch(/aft, aft-inboard, forward/);
      expect((e as Error).message).toMatch(/wheelRadius/);
    }
  });

  it('still accepts a gear unit with no drawing block (the game draws a plain wheel pair)', () => {
    const raw = clone(rawAircraft()) as Record<string, any>;
    delete raw.gear.units[0].drawing;
    expect(() => parseAircraft(raw)).not.toThrow();
  });

  it('catches nonsense that is valid JSON, like more fuel than the tanks hold', () => {
    const raw = clone(rawAircraft()) as Record<string, any>;
    raw.mass.defaultFuelKg = raw.mass.fuelCapacityKg + 5000;
    expect(() => parseAircraft(raw)).toThrow(AircraftDataError);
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
