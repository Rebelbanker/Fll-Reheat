import { describe, expect, it } from 'vitest';
import { TIME_OF_DAY_PRESETS, clockText, hourAfter, parseHour, skyLight, sunPosition, timeOfDayPreset, wrapHour } from '../src/sim/timeOfDay';

describe('sun position at Keflavik in early September', () => {
  it('is due south and highest at solar noon, about 30° up', () => {
    const s = sunPosition(12);
    expect(s.azimuthDeg).toBeCloseTo(180, 3);
    expect(s.elevationDeg).toBeCloseTo(90 - 64 + 4, 2);
  });
  it('is east in the morning and west in the afternoon', () => {
    expect(sunPosition(8).east).toBeGreaterThan(0.3);
    expect(sunPosition(16).east).toBeLessThan(-0.3);
    expect(sunPosition(8).azimuthDeg).toBeLessThan(180);
    expect(sunPosition(16).azimuthDeg).toBeGreaterThan(180);
  });
  it('the unit vector is a unit vector, and morning and afternoon mirror each other', () => {
    for (const h of [0, 3, 6, 9, 12, 15, 18, 21]) {
      const s = sunPosition(h);
      expect(Math.hypot(s.east, s.north, s.up)).toBeCloseTo(1, 9);
    }
    const a = sunPosition(9);
    const b = sunPosition(15);
    expect(a.elevationDeg).toBeCloseTo(b.elevationDeg, 9);
    expect(a.east).toBeCloseTo(-b.east, 9);
    expect(a.north).toBeCloseTo(b.north, 9);
  });
  it('the afternoon preset is the low south-west sun the game always had', () => {
    const s = sunPosition(timeOfDayPreset('afternoon')!.hour);
    expect(s.elevationDeg).toBeGreaterThan(22);
    expect(s.elevationDeg).toBeLessThan(27);
    expect(s.azimuthDeg).toBeGreaterThan(212);
    expect(s.azimuthDeg).toBeLessThan(230);
  });
  it('rises about half past five and sets about half past six, and is well below the horizon at night', () => {
    expect(sunPosition(5.2).elevationDeg).toBeLessThan(0);
    expect(sunPosition(5.9).elevationDeg).toBeGreaterThan(1);
    expect(sunPosition(18.9).elevationDeg).toBeLessThan(0);
    expect(sunPosition(0).elevationDeg).toBeLessThan(-15);
  });
});

describe('the clock', () => {
  it('wraps round midnight and adds flight time', () => {
    expect(wrapHour(25.5)).toBeCloseTo(1.5);
    expect(wrapHour(-1)).toBeCloseTo(23);
    expect(hourAfter(14.5, 1800)).toBeCloseTo(15);
    expect(hourAfter(23.5, 3600)).toBeCloseTo(0.5);
    expect(hourAfter(10, 60, 60)).toBeCloseTo(11);
  });
  it('prints as hours and minutes', () => {
    expect(clockText(14.5)).toBe('14:30');
    expect(clockText(5.9)).toBe('05:54');
    expect(clockText(24)).toBe('00:00');
  });
  it('reads names, numbers and clock times, and refuses anything else', () => {
    expect(parseHour('dusk')).toBe(timeOfDayPreset('dusk')!.hour);
    expect(parseHour('DAWN')).toBe(timeOfDayPreset('dawn')!.hour);
    expect(parseHour('14.5')).toBe(14.5);
    expect(parseHour('7:15')).toBeCloseTo(7.25);
    expect(parseHour('26:00')).toBeNull();
    expect(parseHour('teatime')).toBeNull();
    expect(parseHour('')).toBeNull();
    expect(parseHour(null)).toBeNull();
  });
  it('every preset is distinct and in daylight or twilight (the screen offers no night)', () => {
    expect(new Set(TIME_OF_DAY_PRESETS.map((p) => p.id)).size).toBe(TIME_OF_DAY_PRESETS.length);
    for (const p of TIME_OF_DAY_PRESETS) expect(sunPosition(p.hour).elevationDeg).toBeGreaterThan(0);
  });
});

describe('light from the sun height', () => {
  it('is full day and no twilight high in the sky', () => {
    const l = skyLight(30);
    expect(l).toMatchObject({ beam: 1, day: 1, night: 0 });
    expect(l.twilight).toBeLessThan(0.05);
    expect(l.warmth).toBe(0);
  });
  it('has no direct light and a dark sky well below the horizon', () => {
    const l = skyLight(-20);
    expect(l.beam).toBe(0);
    expect(l.day).toBe(0);
    expect(l.night).toBe(1);
  });
  it('glows red at the horizon, and the sunlight itself reddens as the sun lowers', () => {
    expect(skyLight(1).twilight).toBeGreaterThan(0.9);
    expect(skyLight(5).warmth).toBeGreaterThan(skyLight(15).warmth);
    expect(skyLight(15).warmth).toBeGreaterThan(skyLight(28).warmth);
  });
  it('changes smoothly (each value only grows with the sun height, apart from the twilight glow)', () => {
    let prev = skyLight(-30);
    for (let e = -29; e <= 40; e++) {
      const l = skyLight(e);
      expect(l.beam).toBeGreaterThanOrEqual(prev.beam);
      expect(l.day).toBeGreaterThanOrEqual(prev.day);
      expect(l.night).toBeLessThanOrEqual(prev.night);
      prev = l;
    }
  });
});
